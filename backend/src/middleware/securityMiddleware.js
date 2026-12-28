const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Apply baseline HTTP security headers to all API responses.
 */
const securityHeaders = (_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-XSS-Protection', '0');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  next();
};

/**
 * Recursively inspect an object/array for MongoDB operator keys ($...) or prototype-pollution keys.
 * Returns the first offending key path or null if clean.
 */
const findUnsafeKey = (value, depth = 0) => {
  if (depth > 20 || value === null || typeof value !== 'object') {
    return null;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findUnsafeKey(item, depth + 1);
      if (found) return found;
    }
    return null;
  }

  for (const key of Object.keys(value)) {
    if (DANGEROUS_KEYS.has(key) || key.startsWith('$') || key.includes('.')) {
      return key;
    }
    const found = findUnsafeKey(value[key], depth + 1);
    if (found) return found;
  }

  return null;
};

/**
 * Reject requests containing NoSQL operator injection ($-keys) or prototype pollution keys.
 */
const sanitizeInput = (req, res, next) => {
  for (const target of [req.body, req.query, req.params]) {
    const unsafeKey = findUnsafeKey(target);
    if (unsafeKey) {
      return res.status(400).json({
        success: false,
        message: 'Invalid request payload: prohibited key format detected.',
      });
    }
  }
  return next();
};

/**
 * Lightweight in-memory sliding-window rate limiter.
 * @param {{ windowMs?: number, max?: number, message?: string }} options
 */
const createRateLimiter = ({
  windowMs = 15 * 60 * 1000,
  max = 100,
  message = 'Too many requests, please try again later.',
} = {}) => {
  const hits = new Map();

  // Periodic cleanup to prevent unbounded memory growth
  const cleanupInterval = setInterval(() => {
    const now = Date.now();
    for (const [key, timestamps] of hits.entries()) {
      const recent = timestamps.filter((ts) => now - ts < windowMs);
      if (recent.length === 0) {
        hits.delete(key);
      } else {
        hits.set(key, recent);
      }
    }
  }, Math.min(windowMs, 60 * 1000));
  if (cleanupInterval.unref) {
    cleanupInterval.unref();
  }

  return (req, res, next) => {
    if (process.env.DISABLE_RATE_LIMIT === 'true') {
      return next();
    }

    const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
    const now = Date.now();
    const windowStart = now - windowMs;

    const existing = hits.get(clientIp) || [];
    const recent = existing.filter((ts) => ts > windowStart);

    if (recent.length >= max) {
      const oldest = recent[0] || now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.setHeader('X-RateLimit-Limit', String(max));
      res.setHeader('X-RateLimit-Remaining', '0');
      return res.status(429).json({
        success: false,
        message,
      });
    }

    recent.push(now);
    hits.set(clientIp, recent);
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, max - recent.length)));
    return next();
  };
};

module.exports = {
  securityHeaders,
  sanitizeInput,
  createRateLimiter,
};
