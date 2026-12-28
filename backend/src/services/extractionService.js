const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const axios = require('axios');
const cheerio = require('cheerio');
const { chromium } = require('playwright-core');
const Website = require('../models/Website');
const ExtractedPage = require('../models/ExtractedPage');
const { validateAndNormalizeUrl, assertSafeUrlAndResolve } = require('../utils/urlValidator');

const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_MAX_PAGES = 5;
const MAX_ALLOWED_PAGES = 20;
const MAX_REDIRECTS = 5;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024; // 5 MB max downloaded page size

const IGNORED_EXTENSIONS = [
  '.pdf', '.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg', '.ico',
  '.css', '.js', '.json', '.xml', '.zip', '.tar', '.gz', '.mp4', '.mp3',
  '.woff', '.woff2', '.ttf', '.eot',
];

const BROWSER_CANDIDATE_PATHS = [
  process.env.BROWSER_EXECUTABLE_PATH,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
].filter(Boolean);

const findBrowserExecutable = () => {
  for (const candidate of BROWSER_CANDIDATE_PATHS) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
};

const cleanText = (text) =>
  String(text || '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Fetch static HTML via Axios with SSRF protection, manual redirect revalidation,
 * DNS-rebinding pinning, size limit, timeout, and content-type validation.
 */
const fetchStaticHtml = async (url, timeoutMs = DEFAULT_TIMEOUT_MS) => {
  try {
    let currentUrl = url;
    let response;

    for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
      const safeTarget = await assertSafeUrlAndResolve(currentUrl);
      const httpAgent = new http.Agent({ lookup: safeTarget.lookup });
      const httpsAgent = new https.Agent({ lookup: safeTarget.lookup });

      response = await axios.get(safeTarget.url, {
        timeout: timeoutMs,
        maxRedirects: 0,
        maxContentLength: MAX_RESPONSE_BYTES,
        maxBodyLength: MAX_RESPONSE_BYTES,
        httpAgent,
        httpsAgent,
        headers: {
          'User-Agent': 'WebMindAI-Bot/1.0 (+https://github.com/webmind-ai)',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
        validateStatus: (status) => status >= 200 && status < 400,
      });

      if (response.status >= 300 && response.status < 400 && response.headers.location) {
        if (redirectCount >= MAX_REDIRECTS) {
          const redirectErr = new Error(`Too many redirects (max ${MAX_REDIRECTS}) when fetching ${url}`);
          redirectErr.code = 'TOO_MANY_REDIRECTS';
          throw redirectErr;
        }
        currentUrl = new URL(response.headers.location, safeTarget.url).toString();
        continue;
      }

      currentUrl = safeTarget.url;
      break;
    }

    const contentType = String(response.headers['content-type'] || '').toLowerCase();
    if (contentType && !contentType.includes('text/html') && !contentType.includes('application/xhtml+xml')) {
      const err = new Error(`Unsupported content type: ${contentType}`);
      err.code = 'UNSUPPORTED_CONTENT_TYPE';
      throw err;
    }

    return {
      html: typeof response.data === 'string' ? response.data : String(response.data || ''),
      httpStatus: response.status,
      finalUrl: currentUrl,
    };
  } catch (error) {
    if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
      const timeoutErr = new Error(`Request timed out after ${timeoutMs}ms for ${url}`);
      timeoutErr.code = 'EXTRACTION_TIMEOUT';
      throw timeoutErr;
    }
    if (error.code === 'ERR_FR_MAX_BODY_LENGTH_EXCEEDED' || error.code === 'ERR_FR_MAX_CONTENT_LENGTH_EXCEEDED') {
      const sizeErr = new Error(`Response exceeded maximum allowed size of ${MAX_RESPONSE_BYTES} bytes`);
      sizeErr.code = 'RESPONSE_TOO_LARGE';
      throw sizeErr;
    }
    if (error.response) {
      const httpErr = new Error(`HTTP ${error.response.status} when fetching ${url}`);
      httpErr.code = 'HTTP_ERROR';
      throw httpErr;
    }
    throw error;
  }
};

/**
 * Render a JavaScript-heavy page using headless Chromium (Edge/Chrome) via playwright-core,
 * enforcing SSRF validation on the initial URL and all sub-requests/redirects.
 */
const fetchRenderedHtml = async (url, timeoutMs = DEFAULT_TIMEOUT_MS) => {
  const safeInitial = await assertSafeUrlAndResolve(url);

  const executablePath = findBrowserExecutable();
  if (!executablePath) {
    throw new Error('No Chromium/Edge executable found for JavaScript-rendered fallback');
  }

  let browser;
  try {
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
    });

    const context = await browser.newContext({
      userAgent: 'WebMindAI-Bot/1.0 (+https://github.com/webmind-ai)',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(timeoutMs);

    await page.route('**/*', async (route) => {
      const reqUrl = route.request().url();
      if (reqUrl.startsWith('data:') || reqUrl.startsWith('blob:')) {
        return route.continue();
      }
      try {
        await assertSafeUrlAndResolve(reqUrl);
        return route.continue();
      } catch {
        return route.abort('blockedbyclient');
      }
    });

    const response = await page.goto(safeInitial.url, {
      waitUntil: 'domcontentloaded',
      timeout: timeoutMs,
    });

    await page.waitForLoadState('networkidle', { timeout: Math.min(timeoutMs, 5000) }).catch(() => {});

    const finalPageUrl = page.url() || safeInitial.url;
    await assertSafeUrlAndResolve(finalPageUrl);

    const html = await page.content();
    const httpStatus = response ? response.status() : 200;

    return {
      html,
      httpStatus,
      finalUrl: finalPageUrl,
    };
  } catch (error) {
    if (error.name === 'TimeoutError' || String(error.message).toLowerCase().includes('timeout')) {
      const timeoutErr = new Error(`Browser rendering timed out after ${timeoutMs}ms for ${url}`);
      timeoutErr.code = 'EXTRACTION_TIMEOUT';
      throw timeoutErr;
    }
    throw error;
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
  }
};

/**
 * Extract internal same-origin links from raw HTML before stripping navigation elements.
 */
const extractInternalLinks = ($, pageUrl, baseOrigin) => {
  const links = [];
  const seen = new Set();

  $('a[href]').each((_idx, el) => {
    const href = $(el).attr('href');
    if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:') || href.startsWith('javascript:')) {
      return;
    }

    try {
      const resolved = new URL(href, pageUrl);
      if (resolved.origin !== baseOrigin) {
        return;
      }

      const lowerPath = resolved.pathname.toLowerCase();
      if (IGNORED_EXTENSIONS.some((ext) => lowerPath.endsWith(ext))) {
        return;
      }

      const validated = validateAndNormalizeUrl(resolved.toString());
      if (validated.isValid && !seen.has(validated.normalizedUrl)) {
        seen.add(validated.normalizedUrl);
        links.push({
          url: validated.url,
          normalizedUrl: validated.normalizedUrl,
        });
      }
    } catch {
      // Ignore malformed hrefs
    }
  });

  return links;
};

/**
 * Parse HTML, remove scripts/styles/unnecessary elements, and extract readable content + internal links.
 */
const parseHtmlContent = (html, pageUrl, baseOrigin) => {
  const $ = cheerio.load(html);
  const internalLinks = extractInternalLinks($, pageUrl, baseOrigin);

  // Remove scripts, styles, and non-content elements
  $('script, style, noscript, iframe, svg, canvas, video, audio, template, nav, footer, aside, [aria-hidden="true"]').remove();

  const pageTitle = cleanText($('title').first().text()) || cleanText($('h1').first().text());

  const headings = [];
  $('h1, h2, h3, h4, h5, h6').each((_idx, el) => {
    const text = cleanText($(el).text());
    if (text) {
      headings.push({
        level: el.tagName.toLowerCase(),
        text,
      });
    }
  });

  const paragraphs = [];
  const seenParagraphs = new Set();
  $('p, li').each((_idx, el) => {
    const text = cleanText($(el).text());
    if (text && text.length > 2 && !seenParagraphs.has(text)) {
      seenParagraphs.add(text);
      paragraphs.push(text);
    }
  });

  const sections = [];
  if (pageTitle) {
    sections.push(pageTitle);
  }
  headings.forEach((h) => sections.push(h.text));
  paragraphs.forEach((p) => sections.push(p));

  let rawText = sections.join('\n\n').trim();
  if (!rawText) {
    rawText = cleanText($('body').text());
  }

  const wordCount = rawText ? rawText.split(/\s+/).filter(Boolean).length : 0;

  return {
    title: pageTitle,
    headings,
    paragraphs,
    rawText,
    wordCount,
    internalLinks,
  };
};

const shouldFallbackToJs = (html, parsed) => {
  const lowerHtml = String(html || '').toLowerCase();
  const hasSpaRoot =
    lowerHtml.includes('id="root"') ||
    lowerHtml.includes("id='root'") ||
    lowerHtml.includes('id="app"') ||
    lowerHtml.includes("id='app'") ||
    lowerHtml.includes('id="__next"') ||
    lowerHtml.includes('data-reactroot') ||
    lowerHtml.includes('ng-app');

  if (parsed.paragraphs.length === 0 && parsed.headings.length === 0) {
    return true;
  }

  if (hasSpaRoot && parsed.rawText.length < 150) {
    return true;
  }

  return false;
};

/**
 * Extract content for a Website document (root page + internal links up to maxPages).
 */
const extractWebsiteContent = async (websiteId, options = {}) => {
  const maxPages = Math.min(Math.max(Number(options.maxPages) || DEFAULT_MAX_PAGES, 1), MAX_ALLOWED_PAGES);
  const timeoutMs = Math.min(Math.max(Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS, 2000), 60000);
  const useJsFallback = options.useJsFallback !== false;

  const website = await Website.findById(websiteId);
  if (!website) {
    const notFoundErr = new Error('Website not found');
    notFoundErr.statusCode = 404;
    throw notFoundErr;
  }

  website.status = 'processing';
  website.errorMessage = null;
  await website.save();

  const rootParsed = new URL(website.url);
  const baseOrigin = rootParsed.origin;

  const queue = [{ url: website.url, normalizedUrl: website.normalizedUrl }];
  const visited = new Set([website.normalizedUrl]);
  const extractedDocs = [];
  const pageErrors = [];

  try {
    while (queue.length > 0 && extractedDocs.length < maxPages) {
      const current = queue.shift();

      try {
        let fetchResult = await fetchStaticHtml(current.url, timeoutMs);
        let renderMethod = 'static';
        let parsed = parseHtmlContent(fetchResult.html, fetchResult.finalUrl || current.url, baseOrigin);

        if (useJsFallback && shouldFallbackToJs(fetchResult.html, parsed)) {
          try {
            const rendered = await fetchRenderedHtml(current.url, timeoutMs);
            const renderedParsed = parseHtmlContent(rendered.html, rendered.finalUrl || current.url, baseOrigin);
            if (renderedParsed.rawText.length > parsed.rawText.length) {
              fetchResult = rendered;
              parsed = renderedParsed;
              renderMethod = 'playwright';
            }
          } catch (jsErr) {
            // Keep static result if JS fallback fails unless static had nothing
            if (!parsed.rawText) {
              throw jsErr;
            }
          }
        }

        extractedDocs.push({
          website: website._id,
          user: website.user,
          url: current.url,
          normalizedUrl: current.normalizedUrl,
          title: parsed.title,
          headings: parsed.headings,
          paragraphs: parsed.paragraphs,
          rawText: parsed.rawText,
          wordCount: parsed.wordCount,
          renderMethod,
          httpStatus: fetchResult.httpStatus,
          extractedAt: new Date(),
        });

        for (const link of parsed.internalLinks) {
          if (!visited.has(link.normalizedUrl) && visited.size < maxPages * 3) {
            visited.add(link.normalizedUrl);
            queue.push(link);
          }
        }
      } catch (pageErr) {
        pageErrors.push({ url: current.url, message: pageErr.message });
        // If the root page itself fails, fail the entire extraction
        if (extractedDocs.length === 0 && current.normalizedUrl === website.normalizedUrl) {
          throw pageErr;
        }
      }
    }

    if (extractedDocs.length === 0) {
      throw new Error(pageErrors[0]?.message || 'No readable content could be extracted');
    }

    // Replace previous extracted pages for this website cleanly
    await ExtractedPage.deleteMany({ website: website._id });
    const savedPages = await ExtractedPage.insertMany(extractedDocs);

    website.status = 'completed';
    website.errorMessage = null;
    website.pagesExtracted = savedPages.length;
    website.lastExtractedAt = new Date();
    if (savedPages[0]?.title && (!website.title || website.title === rootParsed.hostname)) {
      website.title = savedPages[0].title.slice(0, 200);
    }
    await website.save();

    return {
      website,
      pages: savedPages,
      pageErrors,
    };
  } catch (error) {
    website.status = 'failed';
    website.errorMessage = error.message || 'Content extraction failed';
    await website.save();
    throw error;
  }
};

module.exports = {
  extractWebsiteContent,
  fetchStaticHtml,
  fetchRenderedHtml,
  parseHtmlContent,
};
