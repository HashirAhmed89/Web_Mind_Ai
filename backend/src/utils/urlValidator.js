const dns = require('node:dns').promises;
const net = require('node:net');

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata',
]);

const isLocalTestBypassEnabled = () =>
  process.env.NODE_ENV === 'test' && process.env.ALLOW_LOCAL_TEST_URLS === 'true';

/**
 * Convert an IPv4 string (a.b.c.d) to an unsigned 32-bit integer.
 */
const ipv4ToInt = (ip) => {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
    return null;
  }
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
};

const inCidrV4 = (ipInt, baseStr, maskBits) => {
  const baseInt = ipv4ToInt(baseStr);
  if (baseInt === null) return false;
  const mask = maskBits === 0 ? 0 : (~0 << (32 - maskBits)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
};

/**
 * Return true if an IPv4 address is publicly routable (not loopback, private, link-local, or reserved).
 */
const isPublicIpv4 = (ip) => {
  const ipInt = ipv4ToInt(ip);
  if (ipInt === null) return false;

  const blockedCidrs = [
    ['0.0.0.0', 8],       // Current / unspecified network
    ['10.0.0.0', 8],      // Private (RFC 1918)
    ['100.64.0.0', 10],   // Carrier-grade NAT (RFC 6598)
    ['127.0.0.0', 8],     // Loopback
    ['169.254.0.0', 16],  // Link-local & cloud metadata (169.254.169.254)
    ['172.16.0.0', 12],   // Private (RFC 1918)
    ['192.0.0.0', 24],    // IETF Protocol Assignments
    ['192.0.2.0', 24],    // TEST-NET-1
    ['192.168.0.0', 16],  // Private (RFC 1918)
    ['198.18.0.0', 15],   // Benchmarking
    ['198.51.100.0', 24], // TEST-NET-2
    ['203.0.113.0', 24],  // TEST-NET-3
    ['224.0.0.0', 4],     // Multicast
    ['240.0.0.0', 4],     // Reserved / Broadcast
  ];

  return !blockedCidrs.some(([base, bits]) => inCidrV4(ipInt, base, bits));
};

/**
 * Expand an IPv6 address into 8 16-bit integer groups.
 */
const parseIpv6Groups = (rawIp) => {
  const ip = rawIp.split('%')[0].toLowerCase();
  const halves = ip.split('::');
  if (halves.length > 2) return null;

  const expandPart = (part) => {
    if (!part) return [];
    const tokens = part.split(':');
    const groups = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i];
      if (tok.includes('.')) {
        // Embedded IPv4 in last group
        if (i !== tokens.length - 1) return null;
        const v4 = ipv4ToInt(tok);
        if (v4 === null) return null;
        groups.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        groups.push(parseInt(tok, 16));
      }
    }
    return groups;
  };

  const left = expandPart(halves[0]);
  if (!left) return null;

  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }

  const right = expandPart(halves[1]);
  if (!right) return null;

  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;

  return [...left, ...new Array(missing).fill(0), ...right];
};

/**
 * Return true if an IPv6 address is publicly routable.
 */
const isPublicIpv6 = (ip) => {
  const groups = parseIpv6Groups(ip);
  if (!groups) return false;

  const isAllZeroExceptLast = groups.slice(0, 7).every((g) => g === 0);
  // :: (unspecified) and ::1 (loopback)
  if (isAllZeroExceptLast && (groups[7] === 0 || groups[7] === 1)) {
    return false;
  }

  // IPv4-mapped IPv6 ::ffff:a.b.c.d
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff
  ) {
    const v4 = `${(groups[6] >> 8) & 0xff}.${groups[6] & 0xff}.${(groups[7] >> 8) & 0xff}.${groups[7] & 0xff}`;
    return isPublicIpv4(v4);
  }

  // 64:ff9b::/96 (NAT64)
  if (groups[0] === 0x0064 && groups[1] === 0xff9b && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0) {
    const v4 = `${(groups[6] >> 8) & 0xff}.${groups[6] & 0xff}.${(groups[7] >> 8) & 0xff}.${groups[7] & 0xff}`;
    return isPublicIpv4(v4);
  }

  // 100::/64 (Discard-only)
  if (groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) {
    return false;
  }

  // 2001:db8::/32 (Documentation)
  if (groups[0] === 0x2001 && groups[1] === 0x0db8) {
    return false;
  }

  // fc00::/7 (Unique Local Addresses)
  if ((groups[0] & 0xfe00) === 0xfc00) {
    return false;
  }

  // fe80::/10 (Link-local)
  if ((groups[0] & 0xffc0) === 0xfe80) {
    return false;
  }

  // ff00::/8 (Multicast)
  if ((groups[0] & 0xff00) === 0xff00) {
    return false;
  }

  return true;
};

/**
 * Return true if an IPv4 or IPv6 address is publicly routable.
 */
const isPublicIp = (ip) => {
  const clean = String(ip || '').replace(/^\[|\]$/g, '');
  const version = net.isIP(clean);
  if (version === 4) return isPublicIpv4(clean);
  if (version === 6) return isPublicIpv6(clean);
  return false;
};

const isBlockedHostname = (hostname) => {
  const lower = String(hostname || '').toLowerCase().replace(/\.+$/, '');
  if (!lower) return true;
  if (BLOCKED_HOSTNAMES.has(lower)) return true;
  if (
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower.endsWith('.localdomain')
  ) {
    return true;
  }
  return false;
};

const TRACKING_PARAM_PREFIXES = ['utm_', 'ga_', 'pk_', 'mc_', 'hsa_', 'mkt_'];
const TRACKING_PARAM_EXACT = new Set([
  'fbclid',
  'gclid',
  'dclid',
  'msclkid',
  'yclid',
  'twclid',
  'igshid',
  'ref',
  'ref_src',
  'source',
  'sessionid',
  'jsessionid',
  'phpsessid',
  'sid',
  '_hsenc',
  '_hsmi',
  '_ga',
  '_gl',
]);

const DANGEROUS_PATH_REGEX =
  /\/(logout|log-out|signout|sign-out|delete-account|unsubscribe|remove-item|cart\/clear|checkout\/submit)\b/i;
const DANGEROUS_QUERY_REGEX = /(^|&)(action=(logout|delete|remove|destroy|unsubscribe))/i;

/**
 * Strip known tracking query parameters and sort remaining parameters for deterministic deduplication.
 */
const stripTrackingParams = (urlObj) => {
  const params = new URLSearchParams(urlObj.search);
  const toDelete = [];
  for (const key of params.keys()) {
    const lower = key.toLowerCase();
    if (
      TRACKING_PARAM_EXACT.has(lower) ||
      TRACKING_PARAM_PREFIXES.some((prefix) => lower.startsWith(prefix))
    ) {
      toDelete.push(key);
    }
  }
  for (const key of toDelete) {
    params.delete(key);
  }
  const sortedEntries = [...params.entries()].sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
  const next = new URLSearchParams(sortedEntries);
  const str = next.toString();
  urlObj.search = str ? `?${str}` : '';
};

/**
 * Return true if a URL looks like a logout, destructive action, or crawler trap link.
 */
const isDangerousCrawlUrl = (rawUrl) => {
  try {
    const parsed = new URL(rawUrl);
    if (DANGEROUS_PATH_REGEX.test(parsed.pathname)) return true;
    if (DANGEROUS_QUERY_REGEX.test(parsed.search)) return true;
    return false;
  } catch {
    return true;
  }
};

/**
 * Validate that a URL string is a well-formed, safe HTTP or HTTPS URL
 * and return a normalized representation for duplicate detection.
 *
 * @param {string} rawUrl
 * @returns {{ isValid: boolean, error?: string, url?: string, normalizedUrl?: string, hostname?: string }}
 */
const validateAndNormalizeUrl = (rawUrl) => {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { isValid: false, error: 'Website URL is required' };
  }

  const trimmed = rawUrl.trim();
  if (trimmed.length > 2048) {
    return { isValid: false, error: 'Website URL cannot exceed 2048 characters' };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { isValid: false, error: 'Please provide a valid URL (e.g., https://example.com)' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { isValid: false, error: 'Only HTTP and HTTPS URLs are allowed' };
  }

  if (parsed.username || parsed.password) {
    return { isValid: false, error: 'URLs with embedded credentials are not allowed' };
  }

  const rawHostname = parsed.hostname.replace(/^\[|\]$/g, '');
  const ipVersion = net.isIP(rawHostname);

  if (!isLocalTestBypassEnabled()) {
    if (isBlockedHostname(rawHostname)) {
      return { isValid: false, error: 'Access to localhost or internal hostnames is not allowed' };
    }

    if (ipVersion !== 0) {
      if (!isPublicIp(rawHostname)) {
        return { isValid: false, error: 'Access to private, loopback, or reserved IP addresses is not allowed' };
      }
    } else if (!rawHostname.includes('.')) {
      return { isValid: false, error: 'Please provide a valid public website hostname' };
    }
  } else if (!rawHostname) {
    return { isValid: false, error: 'Please provide a valid website hostname' };
  }

  // Strip fragment and tracking parameters for canonical storage & deduplication
  parsed.hash = '';
  stripTrackingParams(parsed);
  const canonicalUrl = parsed.toString();

  // Normalize trailing slash on path for duplicate detection
  let normalizedPathname = parsed.pathname;
  if (normalizedPathname.length > 1 && normalizedPathname.endsWith('/')) {
    normalizedPathname = normalizedPathname.slice(0, -1);
  } else if (normalizedPathname === '/') {
    normalizedPathname = '';
  }

  const normalizedUrl = `${parsed.protocol}//${parsed.host}${normalizedPathname}${parsed.search}`;

  return {
    isValid: true,
    url: canonicalUrl,
    normalizedUrl,
    hostname: rawHostname,
  };
};

/**
 * Perform full SSRF validation including DNS resolution and return a pinned lookup function
 * so the HTTP client connects only to the validated public IP (mitigating DNS rebinding).
 *
 * @param {string} rawUrl
 * @returns {Promise<{ url: string, normalizedUrl: string, hostname: string, address: string, family: number, lookup: Function }>}
 */
const assertSafeUrlAndResolve = async (rawUrl) => {
  const validation = validateAndNormalizeUrl(rawUrl);
  if (!validation.isValid) {
    const err = new Error(validation.error);
    err.statusCode = 400;
    err.code = 'SSRF_BLOCKED_URL';
    throw err;
  }

  const { hostname } = validation;
  const ipVersion = net.isIP(hostname);

  let selectedAddress;
  let selectedFamily;

  if (ipVersion !== 0) {
    if (!isLocalTestBypassEnabled() && !isPublicIp(hostname)) {
      const err = new Error('Access to private, loopback, or reserved IP addresses is not allowed');
      err.statusCode = 400;
      err.code = 'SSRF_BLOCKED_IP';
      throw err;
    }
    selectedAddress = hostname;
    selectedFamily = ipVersion;
  } else {
    let records;
    try {
      records = await dns.lookup(hostname, { all: true, verbatim: true });
    } catch {
      const err = new Error(`Could not resolve hostname: ${hostname}`);
      err.statusCode = 502;
      err.code = 'DNS_RESOLUTION_FAILED';
      throw err;
    }

    if (!Array.isArray(records) || records.length === 0) {
      const err = new Error(`No DNS records found for hostname: ${hostname}`);
      err.statusCode = 502;
      err.code = 'DNS_RESOLUTION_FAILED';
      throw err;
    }

    if (!isLocalTestBypassEnabled()) {
      for (const record of records) {
        if (!isPublicIp(record.address)) {
          const err = new Error('Resolved destination IP address is private, loopback, or reserved');
          err.statusCode = 400;
          err.code = 'SSRF_BLOCKED_IP';
          throw err;
        }
      }
    }

    selectedAddress = records[0].address;
    selectedFamily = records[0].family;
  }

  const pinnedLookup = (_lookupHostname, options, callback) => {
    const cb = typeof options === 'function' ? options : callback;
    if (options && typeof options === 'object' && options.all) {
      return cb(null, [{ address: selectedAddress, family: selectedFamily }]);
    }
    return cb(null, selectedAddress, selectedFamily);
  };

  return {
    ...validation,
    address: selectedAddress,
    family: selectedFamily,
    lookup: pinnedLookup,
  };
};

module.exports = {
  validateAndNormalizeUrl,
  assertSafeUrlAndResolve,
  isPublicIp,
  isDangerousCrawlUrl,
  stripTrackingParams,
};
