/**
 * Validate that a URL string is a well-formed HTTP or HTTPS URL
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
  let parsed;

  try {
    parsed = new URL(trimmed);
  } catch {
    return { isValid: false, error: 'Please provide a valid URL (e.g., https://example.com)' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { isValid: false, error: 'Only HTTP and HTTPS URLs are allowed' };
  }

  if (!parsed.hostname || !parsed.hostname.includes('.')) {
    // Allow localhost explicitly for local testing, otherwise require a domain with a dot
    if (parsed.hostname !== 'localhost') {
      return { isValid: false, error: 'Please provide a valid website hostname' };
    }
  }

  // Strip fragment for canonical storage & comparison
  parsed.hash = '';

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
    hostname: parsed.hostname,
  };
};

module.exports = { validateAndNormalizeUrl };
