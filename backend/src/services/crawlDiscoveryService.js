const crypto = require('node:crypto');
const http = require('node:http');
const https = require('node:https');
const axios = require('axios');
const cheerio = require('cheerio');
const {
  validateAndNormalizeUrl,
  assertSafeUrlAndResolve,
  isDangerousCrawlUrl,
} = require('../utils/urlValidator');

const USER_AGENT = 'WebMindAI-Bot/1.0 (+https://github.com/webmind-ai)';
const MAX_ROBOTS_BYTES = 512 * 1024;
const MAX_SITEMAP_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const MAX_SITEMAP_DEPTH = 2;

const IGNORED_EXTENSIONS = [
  '.pdf', '.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg', '.ico',
  '.css', '.js', '.json', '.xml', '.zip', '.tar', '.gz', '.mp4', '.mp3',
  '.woff', '.woff2', '.ttf', '.eot',
];

const computeContentHash = (text) =>
  crypto
    .createHash('sha256')
    .update(String(text || '').trim(), 'utf8')
    .digest('hex');

/**
 * SSRF-safe raw text fetch for robots.txt and XML sitemaps.
 */
const safeFetchText = async (url, { timeoutMs = 10000, maxBytes = MAX_SITEMAP_BYTES } = {}) => {
  let currentUrl = url;
  for (let i = 0; i <= MAX_REDIRECTS; i += 1) {
    const safeTarget = await assertSafeUrlAndResolve(currentUrl);
    const httpAgent = new http.Agent({ lookup: safeTarget.lookup });
    const httpsAgent = new https.Agent({ lookup: safeTarget.lookup });

    let response;
    try {
      response = await axios.get(safeTarget.url, {
        timeout: timeoutMs,
        maxRedirects: 0,
        maxContentLength: maxBytes,
        maxBodyLength: maxBytes,
        httpAgent,
        httpsAgent,
        responseType: 'text',
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'text/plain,application/xml,text/xml,*/*;q=0.8',
        },
        validateStatus: (status) => status >= 200 && status < 500,
      });
    } finally {
      httpAgent.destroy();
      httpsAgent.destroy();
    }

    if (response.status >= 300 && response.status < 400 && response.headers.location) {
      currentUrl = new URL(response.headers.location, safeTarget.url).toString();
      continue;
    }

    if (response.status >= 400) {
      return { ok: false, status: response.status, text: '' };
    }

    return {
      ok: true,
      status: response.status,
      text: typeof response.data === 'string' ? response.data : String(response.data || ''),
      finalUrl: safeTarget.url,
    };
  }
  return { ok: false, status: 310, text: '' };
};

const matchRobotsRule = (pathname, pattern) => {
  if (!pattern) return false;
  const escaped = pattern
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  const anchored = pattern.endsWith('$') ? `^${escaped}` : `^${escaped}`;
  try {
    return new RegExp(anchored).test(pathname);
  } catch {
    return pathname.startsWith(pattern);
  }
};

/**
 * Parse robots.txt text into allow/disallow rules, crawlDelayMs, and sitemap URLs.
 */
const parseRobotsTxt = (text, baseOrigin) => {
  const lines = String(text || '').split(/\r?\n/);
  const sitemaps = [];
  const groups = {};
  let currentAgents = [];

  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const field = line.slice(0, colonIdx).trim().toLowerCase();
    const value = line.slice(colonIdx + 1).trim();

    if (field === 'sitemap') {
      try {
        const abs = new URL(value, baseOrigin).toString();
        const check = validateAndNormalizeUrl(abs);
        if (check.isValid && new URL(check.url).origin === baseOrigin) {
          sitemaps.push(check.url);
        }
      } catch {
        // Ignore invalid sitemap URL
      }
      continue;
    }

    if (field === 'user-agent') {
      const agent = value.toLowerCase();
      if (currentAgents.length === 0 || Object.keys(groups).length === 0) {
        currentAgents = [agent];
      } else {
        currentAgents.push(agent);
      }
      if (!groups[agent]) {
        groups[agent] = { allow: [], disallow: [], crawlDelayMs: null };
      }
      continue;
    }

    if (currentAgents.length === 0) continue;

    for (const agent of currentAgents) {
      if (!groups[agent]) {
        groups[agent] = { allow: [], disallow: [], crawlDelayMs: null };
      }
      if (field === 'disallow' && value) {
        groups[agent].disallow.push(value);
      } else if (field === 'allow' && value) {
        groups[agent].allow.push(value);
      } else if (field === 'crawl-delay') {
        const sec = Number(value);
        if (Number.isFinite(sec) && sec >= 0 && sec <= 10) {
          groups[agent].crawlDelayMs = Math.round(sec * 1000);
        }
      }
    }
  }

  const activeRule = groups['webmindai-bot'] || groups['webmindai'] || groups['*'] || {
    allow: [],
    disallow: [],
    crawlDelayMs: null,
  };

  return {
    allow: activeRule.allow,
    disallow: activeRule.disallow,
    crawlDelayMs: activeRule.crawlDelayMs,
    sitemaps: [...new Set(sitemaps)],
  };
};

const fetchAndParseRobotsTxt = async (baseOrigin, { timeoutMs = 8000 } = {}) => {
  try {
    const robotsUrl = `${baseOrigin}/robots.txt`;
    const res = await safeFetchText(robotsUrl, { timeoutMs, maxBytes: MAX_ROBOTS_BYTES });
    if (!res.ok || !res.text) {
      return { allow: [], disallow: [], crawlDelayMs: null, sitemaps: [], fetched: false };
    }
    return { ...parseRobotsTxt(res.text, baseOrigin), fetched: true };
  } catch {
    return { allow: [], disallow: [], crawlDelayMs: null, sitemaps: [], fetched: false };
  }
};

/**
 * Check whether a URL is allowed by parsed robots.txt rules (longest-match precedence).
 */
const isUrlAllowedByRobots = (urlStr, robotsRules) => {
  if (!robotsRules || (!robotsRules.disallow?.length && !robotsRules.allow?.length)) {
    return true;
  }

  let target;
  try {
    const parsed = new URL(urlStr);
    target = `${parsed.pathname}${parsed.search}`;
  } catch {
    return false;
  }

  let longestAllow = -1;
  for (const pattern of robotsRules.allow || []) {
    if (matchRobotsRule(target, pattern) && pattern.length > longestAllow) {
      longestAllow = pattern.length;
    }
  }

  let longestDisallow = -1;
  for (const pattern of robotsRules.disallow || []) {
    if (matchRobotsRule(target, pattern) && pattern.length > longestDisallow) {
      longestDisallow = pattern.length;
    }
  }

  if (longestDisallow === -1) return true;
  return longestAllow >= longestDisallow;
};

/**
 * Discover same-origin internal URLs from XML sitemaps and sitemap indexes.
 */
const discoverSitemapUrls = async (
  baseOrigin,
  seedSitemaps = [],
  { timeoutMs = 10000, maxUrls = 500 } = {}
) => {
  const candidates = [...new Set([`${baseOrigin}/sitemap.xml`, ...seedSitemaps])];
  const visitedSitemaps = new Set();
  const discovered = [];
  const seenUrls = new Set();

  const processSitemap = async (sitemapUrl, depth) => {
    if (depth > MAX_SITEMAP_DEPTH || discovered.length >= maxUrls) return;
    if (visitedSitemaps.has(sitemapUrl)) return;
    visitedSitemaps.add(sitemapUrl);

    let res;
    try {
      res = await safeFetchText(sitemapUrl, { timeoutMs, maxBytes: MAX_SITEMAP_BYTES });
    } catch {
      return;
    }
    if (!res.ok || !res.text || !res.text.includes('<')) return;

    const $ = cheerio.load(res.text, { xmlMode: true });

    // Recursive sitemapindex handling
    const childSitemaps = [];
    $('sitemapindex > sitemap > loc, sitemap > loc').each((_i, el) => {
      const loc = $(el).text().trim();
      if (!loc) return;
      try {
        const abs = new URL(loc, baseOrigin).toString();
        const check = validateAndNormalizeUrl(abs);
        if (check.isValid && new URL(check.url).origin === baseOrigin) {
          childSitemaps.push(check.url);
        }
      } catch {
        // Ignore invalid sitemap loc
      }
    });

    for (const child of childSitemaps.slice(0, 10)) {
      await processSitemap(child, depth + 1);
      if (discovered.length >= maxUrls) return;
    }

    // Extract page <url><loc> entries
    $('urlset > url > loc, url > loc').each((_i, el) => {
      if (discovered.length >= maxUrls) return;
      const loc = $(el).text().trim();
      if (!loc) return;
      try {
        const abs = new URL(loc, baseOrigin).toString();
        const parsed = new URL(abs);
        if (parsed.origin !== baseOrigin) return;
        const lowerPath = parsed.pathname.toLowerCase();
        if (IGNORED_EXTENSIONS.some((ext) => lowerPath.endsWith(ext))) return;
        if (isDangerousCrawlUrl(abs)) return;

        const check = validateAndNormalizeUrl(abs);
        if (check.isValid && !seenUrls.has(check.normalizedUrl)) {
          seenUrls.add(check.normalizedUrl);
          discovered.push({
            url: check.url,
            normalizedUrl: check.normalizedUrl,
            depth: 1,
            parentUrl: sitemapUrl,
            source: 'sitemap',
          });
        }
      } catch {
        // Ignore malformed loc
      }
    });
  };

  for (const sm of candidates) {
    await processSitemap(sm, 0);
    if (discovered.length >= maxUrls) break;
  }

  return {
    sitemapsChecked: visitedSitemaps.size,
    urls: discovered,
  };
};

module.exports = {
  USER_AGENT,
  IGNORED_EXTENSIONS,
  computeContentHash,
  safeFetchText,
  parseRobotsTxt,
  fetchAndParseRobotsTxt,
  isUrlAllowedByRobots,
  discoverSitemapUrls,
};
