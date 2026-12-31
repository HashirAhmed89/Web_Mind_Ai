const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const axios = require('axios');
const cheerio = require('cheerio');
const { chromium } = require('playwright-core');
const Website = require('../models/Website');
const ExtractedPage = require('../models/ExtractedPage');
const TextChunk = require('../models/TextChunk');
const StructuredRecord = require('../models/StructuredRecord');
const {
  validateAndNormalizeUrl,
  assertSafeUrlAndResolve,
  isDangerousCrawlUrl,
} = require('../utils/urlValidator');
const {
  USER_AGENT,
  IGNORED_EXTENSIONS,
  computeContentHash,
  fetchAndParseRobotsTxt,
  isUrlAllowedByRobots,
  discoverSitemapUrls,
} = require('./crawlDiscoveryService');
const {
  classifyPageType,
  extractStructuredRecordsFromPage,
  syncPageStructuredRecords,
} = require('./structuredExtractionService');

const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_MAX_PAGES = 100;
const MAX_ALLOWED_PAGES = 500;
const DEFAULT_MAX_DEPTH = 4;
const MAX_ALLOWED_DEPTH = 8;
const DEFAULT_CONCURRENCY = 3;
const MAX_ALLOWED_CONCURRENCY = 6;
const DEFAULT_REQUEST_DELAY_MS = 600;
const DEFAULT_MAX_DURATION_MS = 180000;
const MAX_REDIRECTS = 5;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024; // 5 MB max downloaded page size
const MAX_PAGE_RETRIES = 2;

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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const cleanText = (text) =>
  String(text || '')
    .replace(/\s+/g, ' ')
    .trim();

const isRetryableHttpStatus = (status) =>
  status === 429 || status === 502 || status === 503 || status === 504 || status === 408;

/**
 * Fetch static HTML via Axios with SSRF protection, manual redirect revalidation,
 * DNS-rebinding pinning, size limit, timeout, retry, and content-type validation.
 */
const fetchStaticHtml = async (url, timeoutMs = DEFAULT_TIMEOUT_MS, { retries = MAX_PAGE_RETRIES } = {}) => {
  let lastError;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      let currentUrl = url;
      let response;

      for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
        const safeTarget = await assertSafeUrlAndResolve(currentUrl);
        const httpAgent = new http.Agent({ lookup: safeTarget.lookup });
        const httpsAgent = new https.Agent({ lookup: safeTarget.lookup });

        try {
          response = await axios.get(safeTarget.url, {
            timeout: timeoutMs,
            maxRedirects: 0,
            maxContentLength: MAX_RESPONSE_BYTES,
            maxBodyLength: MAX_RESPONSE_BYTES,
            httpAgent,
            httpsAgent,
            headers: {
              'User-Agent': USER_AGENT,
              Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            },
            validateStatus: (status) => status >= 200 && status < 400,
          });
        } finally {
          httpAgent.destroy();
          httpsAgent.destroy();
        }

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
      lastError = error;

      if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
        const timeoutErr = new Error(`Request timed out after ${timeoutMs}ms for ${url}`);
        timeoutErr.code = 'EXTRACTION_TIMEOUT';
        lastError = timeoutErr;
        if (attempt < retries) {
          await sleep(400 * (attempt + 1));
          continue;
        }
        throw timeoutErr;
      }
      if (error.code === 'ERR_FR_MAX_BODY_LENGTH_EXCEEDED' || error.code === 'ERR_FR_MAX_CONTENT_LENGTH_EXCEEDED') {
        const sizeErr = new Error(`Response exceeded maximum allowed size of ${MAX_RESPONSE_BYTES} bytes`);
        sizeErr.code = 'RESPONSE_TOO_LARGE';
        throw sizeErr;
      }
      if (error.code === 'SSRF_BLOCKED_URL' || error.code === 'SSRF_BLOCKED_IP' || error.code === 'UNSUPPORTED_CONTENT_TYPE' || error.code === 'TOO_MANY_REDIRECTS') {
        throw error;
      }
      if (error.response) {
        const status = error.response.status;
        const httpErr = new Error(`HTTP ${status} when fetching ${url}`);
        httpErr.code = 'HTTP_ERROR';
        httpErr.statusCode = status;
        lastError = httpErr;
        if (isRetryableHttpStatus(status) && attempt < retries) {
          await sleep(500 * (attempt + 1));
          continue;
        }
        throw httpErr;
      }

      if (attempt < retries) {
        await sleep(350 * (attempt + 1));
        continue;
      }
      throw error;
    }
  }

  throw lastError;
};

/**
 * Launch a reusable headless Chromium/Edge instance for JS-rendered fallback pages.
 */
const launchSharedBrowser = async () => {
  const executablePath = findBrowserExecutable();
  if (!executablePath) {
    throw new Error('No Chromium/Edge executable found for JavaScript-rendered fallback');
  }
  return chromium.launch({
    executablePath,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });
};

/**
 * Render a JavaScript-heavy page using headless Chromium (Edge/Chrome) via playwright-core,
 * enforcing SSRF validation on the initial URL and all sub-requests/redirects.
 * Reuses `sharedBrowser` when provided to avoid per-page launch overhead.
 */
const fetchRenderedHtml = async (url, timeoutMs = DEFAULT_TIMEOUT_MS, { sharedBrowser = null } = {}) => {
  const safeInitial = await assertSafeUrlAndResolve(url);

  let browser = sharedBrowser;
  let ownsBrowser = false;
  let context = null;
  try {
    if (!browser) {
      browser = await launchSharedBrowser();
      ownsBrowser = true;
    }

    context = await browser.newContext({
      userAgent: USER_AGENT,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(timeoutMs);

    await page.route('**/*', async (route) => {
      const reqUrl = route.request().url();
      if (reqUrl.startsWith('data:') || reqUrl.startsWith('blob:')) {
        return route.continue();
      }
      if (!reqUrl.startsWith('http://') && !reqUrl.startsWith('https://')) {
        return route.abort('blockedbyclient');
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
    if (Buffer.byteLength(html, 'utf8') > MAX_RESPONSE_BYTES) {
      const sizeErr = new Error(`Rendered page exceeded maximum allowed size of ${MAX_RESPONSE_BYTES} bytes`);
      sizeErr.code = 'RESPONSE_TOO_LARGE';
      throw sizeErr;
    }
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
    if (context) {
      await context.close().catch(() => {});
    }
    if (ownsBrowser && browser) {
      await browser.close().catch(() => {});
    }
  }
};

/**
 * Detect obvious login walls, CAPTCHAs, or bot-challenge pages (never attempts to bypass them).
 */
const detectRestrictedPage = (html, parsed) => {
  const lowerHtml = String(html || '').toLowerCase();
  const lowerText = String(parsed?.rawText || '').toLowerCase();
  const isShort = lowerText.length < 400;

  if (
    lowerHtml.includes('cf-turnstile') ||
    lowerHtml.includes('g-recaptcha') ||
    lowerHtml.includes('hcaptcha') ||
    (isShort && /\b(verify you are human|checking your browser|just a moment|access denied|captcha)\b/i.test(lowerText))
  ) {
    return 'Page appears to be protected by a CAPTCHA or anti-bot challenge';
  }

  if (
    isShort &&
    lowerHtml.includes('type="password"') &&
    /\b(log in|login|sign in|signin)\b/i.test(lowerText)
  ) {
    return 'Page appears to require login authentication';
  }

  return null;
};

/**
 * Extract internal same-origin links (including rel="next" pagination links)
 * from raw HTML before stripping navigation elements.
 */
const extractInternalLinks = ($, pageUrl, baseOrigin) => {
  const links = [];
  const seen = new Set();

  const addCandidate = (href, priority = false) => {
    if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:') || href.startsWith('javascript:')) {
      return;
    }

    try {
      const resolved = new URL(href, pageUrl);
      if (resolved.origin !== baseOrigin) return;

      const lowerPath = resolved.pathname.toLowerCase();
      if (IGNORED_EXTENSIONS.some((ext) => lowerPath.endsWith(ext))) return;
      if (isDangerousCrawlUrl(resolved.toString())) return;

      const validated = validateAndNormalizeUrl(resolved.toString());
      if (validated.isValid && !seen.has(validated.normalizedUrl)) {
        seen.add(validated.normalizedUrl);
        links.push({
          url: validated.url,
          normalizedUrl: validated.normalizedUrl,
          priority,
        });
      }
    } catch {
      // Ignore malformed hrefs
    }
  };

  $('link[rel="next"][href]').each((_i, el) => addCandidate($(el).attr('href'), true));
  $('a[href]').each((_i, el) => {
    const rel = String($(el).attr('rel') || '').toLowerCase();
    const isNext = rel.includes('next') || $(el).parent().hasClass('next');
    addCandidate($(el).attr('href'), isNext);
  });

  // Prioritize pagination/next links ahead of generic links
  return links.sort((a, b) => Number(b.priority) - Number(a.priority));
};

const extractCanonicalUrl = ($, pageUrl, baseOrigin) => {
  const raw = $('link[rel="canonical"]').first().attr('href');
  if (!raw) return '';
  try {
    const resolved = new URL(raw, pageUrl);
    if (resolved.origin !== baseOrigin) return '';
    const check = validateAndNormalizeUrl(resolved.toString());
    return check.isValid ? check.normalizedUrl : '';
  } catch {
    return '';
  }
};

const extractPageMetadata = ($) => {
  const getMeta = (selector) => cleanText($(selector).first().attr('content') || '');
  const keywordsRaw = getMeta('meta[name="keywords"]');
  const keywords = keywordsRaw
    ? keywordsRaw.split(',').map((k) => cleanText(k)).filter(Boolean).slice(0, 20)
    : [];

  const jsonLd = [];
  $('script[type="application/ld+json"]').each((_i, el) => {
    const raw = $(el).text().trim();
    if (!raw || raw.length > 200000) return;
    try {
      jsonLd.push(JSON.parse(raw));
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  });

  return {
    description: getMeta('meta[name="description"]'),
    author: getMeta('meta[name="author"]'),
    publishedAt: getMeta('meta[property="article:published_time"]') || getMeta('meta[name="date"]'),
    keywords,
    ogTitle: getMeta('meta[property="og:title"]'),
    ogDescription: getMeta('meta[property="og:description"]'),
    ogImage: getMeta('meta[property="og:image"]'),
    ogType: getMeta('meta[property="og:type"]'),
    jsonLd: jsonLd.slice(0, 10),
  };
};

const extractTables = ($) => {
  const tables = [];

  $('table').each((_i, tbl) => {
    const $tbl = $(tbl);
    const caption = cleanText($tbl.find('caption').first().text());
    const headers = [];
    $tbl.find('thead th, tr:first-child th').each((_j, th) => {
      const text = cleanText($(th).text());
      if (text) headers.push(text);
    });

    const rows = [];
    $tbl.find('tbody tr, tr').each((_j, tr) => {
      const cells = [];
      $(tr)
        .find('td')
        .each((_k, td) => {
          cells.push(cleanText($(td).text()));
        });
      // For key-value spec tables (th + td in each row)
      if (cells.length === 0) return;
      const rowTh = cleanText($(tr).find('th').first().text());
      if (rowTh && cells.length === 1) {
        rows.push([rowTh, cells[0]]);
      } else if (cells.some(Boolean)) {
        rows.push(cells);
      }
    });

    if (rows.length > 0 || headers.length > 0) {
      tables.push({
        caption,
        headers: headers.slice(0, 20),
        rows: rows.slice(0, 50),
      });
    }
  });

  return tables.slice(0, 10);
};

const extractLists = ($) => {
  const lists = [];
  $('ul, ol').each((_i, listEl) => {
    const items = [];
    $(listEl)
      .children('li')
      .each((_j, li) => {
        const text = cleanText($(li).text());
        if (text && text.length > 2 && text.length < 400) {
          items.push(text);
        }
      });
    if (items.length >= 2) {
      lists.push(items.slice(0, 40));
    }
  });
  return lists.slice(0, 20);
};

const STAR_RATING_MAP = {
  one: '1 out of 5',
  two: '2 out of 5',
  three: '3 out of 5',
  four: '4 out of 5',
  five: '5 out of 5',
};

const extractStarRating = ($el) => {
  const classAttr = String($el.attr('class') || '').toLowerCase();
  const tokens = classAttr.split(/\s+/);
  for (const token of tokens) {
    if (STAR_RATING_MAP[token]) {
      return STAR_RATING_MAP[token];
    }
  }
  return '';
};

const resolveSafeAbsoluteUrl = (rawHref, pageUrl) => {
  if (!rawHref) return '';
  try {
    const abs = new URL(rawHref, pageUrl).toString();
    const check = validateAndNormalizeUrl(abs);
    return check.isValid ? check.url : '';
  } catch {
    return '';
  }
};

const extractCategories = ($) => {
  const seen = new Set();
  const categories = [];
  const skip = new Set(['home', 'books', 'all products', 'catalogue', 'catalog']);

  $('.side_categories ul ul li a, .side_categories ul li a, .breadcrumb li a, [itemprop="itemListElement"] a').each((_idx, el) => {
    const text = cleanText($(el).text());
    const key = text.toLowerCase();
    if (!text || text.length > 60 || skip.has(key) || seen.has(key)) return;
    seen.add(key);
    categories.push(text);
  });

  return categories.slice(0, 60);
};

const extractProductCards = ($, pageUrl) => {
  const cards = [];
  const seenTitles = new Set();

  $('article.product_pod, [itemtype*="schema.org/Product"]').each((_idx, el) => {
    const card = $(el);
    const titleAnchor = card.find('h3 a, [itemprop="name"] a, a[itemprop="url"]').first();
    const title = cleanText(
      titleAnchor.attr('title') ||
        card.find('[itemprop="name"]').first().text() ||
        titleAnchor.text() ||
        card.find('img').first().attr('alt')
    );
    if (!title || seenTitles.has(title.toLowerCase())) return;
    seenTitles.add(title.toLowerCase());

    const price = cleanText(card.find('.price_color, [itemprop="price"], .price').first().text());
    const rating =
      extractStarRating(card.find('.star-rating').first()) ||
      cleanText(card.find('[itemprop="ratingValue"]').first().attr('content') || card.find('[itemprop="ratingValue"]').first().text());
    const availability = cleanText(card.find('.availability, [itemprop="availability"]').first().text());
    const detailUrl = resolveSafeAbsoluteUrl(titleAnchor.attr('href'), pageUrl);
    const imageUrl = resolveSafeAbsoluteUrl(card.find('img').first().attr('src'), pageUrl);

    const parts = [`Item: "${title}"`];
    if (price) parts.push(`Price: ${price}`);
    if (rating) parts.push(`Rating: ${rating}`);
    if (availability) parts.push(`Availability: ${availability}`);
    if (detailUrl) parts.push(`URL: ${detailUrl}`);

    cards.push({
      title,
      price,
      rating,
      availability,
      imageUrl,
      detailUrl,
      text: parts.join(' | '),
    });
  });

  return cards;
};

const extractProductDetail = ($, pageUrl) => {
  const productMain = $('.product_main').first();
  if (productMain.length === 0) return null;

  const title = cleanText(productMain.find('h1').first().text());
  if (!title) return null;

  const price = cleanText(productMain.find('.price_color').first().text());
  const availability = cleanText(productMain.find('.availability').first().text());
  const rating = extractStarRating(productMain.find('.star-rating').first());
  const description = cleanText($('#product_description').next('p').text());
  const imageUrl = resolveSafeAbsoluteUrl($('#product_gallery img').first().attr('src'), pageUrl);

  const specs = [];
  const specsMap = {};
  $('table.table-striped tr').each((_idx, tr) => {
    const th = cleanText($(tr).find('th').text());
    const td = cleanText($(tr).find('td').text());
    if (th && td) {
      specs.push(`${th}: ${td}`);
      specsMap[th] = td;
    }
  });

  const breadcrumbCategory = cleanText($('.breadcrumb li').eq(2).text());

  const lines = [];
  const headerParts = [`Item: "${title}"`];
  if (price) headerParts.push(`Price: ${price}`);
  if (rating) headerParts.push(`Rating: ${rating}`);
  if (availability) headerParts.push(`Availability: ${availability}`);
  if (breadcrumbCategory) headerParts.push(`Category: ${breadcrumbCategory}`);
  lines.push(headerParts.join(' | '));
  if (description) lines.push(`Description: ${description}`);
  if (specs.length > 0) lines.push(`Details: ${specs.join(' | ')}`);

  return {
    title,
    price,
    rating,
    availability,
    description,
    category: breadcrumbCategory,
    imageUrl,
    specsMap,
    lines,
  };
};

/**
 * Parse HTML, extract metadata/JSON-LD/links/tables/lists, strip boilerplate chrome,
 * and produce clean structured + readable page data.
 */
const parseHtmlContent = (html, pageUrl, baseOrigin, rootNormalizedUrl = '') => {
  const $ = cheerio.load(html);
  const internalLinks = extractInternalLinks($, pageUrl, baseOrigin);
  const canonicalUrl = extractCanonicalUrl($, pageUrl, baseOrigin);
  const metadata = extractPageMetadata($);
  const categories = extractCategories($);
  const productCards = extractProductCards($, pageUrl);
  const productDetail = extractProductDetail($, pageUrl);

  // Remove scripts, styles, ads, cookie banners, and repeated UI chrome
  $(
    [
      'script',
      'style',
      'noscript',
      'iframe',
      'svg',
      'canvas',
      'video',
      'audio',
      'template',
      'nav',
      'footer',
      'aside',
      '[aria-hidden="true"]',
      '.cookie-banner',
      '.cookie-consent',
      '#cookie-banner',
      '#cookie-consent',
      '.advertisement',
      '.ad-banner',
    ].join(', ')
  ).remove();

  // Only remove <header> if it doesn't wrap the main article/product heading
  $('header').each((_i, el) => {
    const $h = $(el);
    if ($h.find('main, article, .product_main').length === 0) {
      $h.remove();
    }
  });

  const tables = extractTables($);
  const lists = extractLists($);
  const pageTitle =
    cleanText($('title').first().text()) ||
    metadata.ogTitle ||
    cleanText($('h1').first().text());

  const headings = [];
  const paragraphs = [];
  const seenParagraphs = new Set();

  if (productDetail && productDetail.lines.length > 0) {
    headings.push({ level: 'h1', text: productDetail.title || pageTitle });
    for (const line of productDetail.lines) {
      if (!seenParagraphs.has(line)) {
        seenParagraphs.add(line);
        paragraphs.push(line);
      }
    }
  } else if (productCards.length > 0) {
    const h1Text = cleanText($('h1').first().text());
    if (h1Text) headings.push({ level: 'h1', text: h1Text });
    if (categories.length > 0) {
      const catLine = `Categories: ${categories.join(', ')}`;
      paragraphs.push(catLine);
      seenParagraphs.add(catLine);
    }
    for (const card of productCards) {
      if (!seenParagraphs.has(card.text)) {
        seenParagraphs.add(card.text);
        paragraphs.push(card.text);
      }
    }
  } else {
    $('h1, h2, h3, h4, h5, h6').each((_idx, el) => {
      const text = cleanText($(el).text());
      if (text) {
        headings.push({
          level: el.tagName.toLowerCase(),
          text,
        });
      }
    });

    // Extract broad generic text blocks: paragraphs, list items, blockquotes, definition lists, and code blocks
    $('p, li, blockquote, dt, dd, pre').each((_idx, el) => {
      const tag = el.tagName.toLowerCase();
      const text =
        tag === 'pre'
          ? String($(el).text() || '').trim().slice(0, 1200)
          : cleanText($(el).text());
      if (text && text.length > 2 && !seenParagraphs.has(text)) {
        seenParagraphs.add(text);
        paragraphs.push(text);
      }
    });

    // Fallback for card-based / quote-style sites that put primary content in <div>/<span> rather than <p>
    const totalCapturedChars = paragraphs.reduce((sum, p) => sum + p.length, 0);
    if (paragraphs.length < 3 || totalCapturedChars < 200) {
      const rootScope = $('main, article, [role="main"]').length > 0 ? $('main, article, [role="main"]') : $('body');
      rootScope.find('.quote, .card, .item, .entry, article > div, section > div').each((_idx, el) => {
        const $el = $(el);
        if ($el.find('div, section, article').length > 4) return; // Skip giant layout wrappers
        const text = cleanText($el.text());
        if (text && text.length >= 15 && text.length <= 1500 && !seenParagraphs.has(text)) {
          seenParagraphs.add(text);
          paragraphs.push(text);
        }
      });

      // Secondary fallback: leaf-level semantic spans/divs inside main content
      if (paragraphs.length === 0) {
        rootScope.find('div, span').each((_idx, el) => {
          const $el = $(el);
          if ($el.children('div, p, ul, ol, table').length > 0) return;
          const text = cleanText($el.text());
          if (text && text.length >= 15 && text.length <= 1000 && !seenParagraphs.has(text)) {
            seenParagraphs.add(text);
            paragraphs.push(text);
          }
        });
      }
    }

    // Include readable table summaries so vector/keyword search also indexes table facts
    for (const tbl of tables) {
      const tblLines = [];
      if (tbl.caption) tblLines.push(`Table: ${tbl.caption}`);
      if (tbl.headers.length > 0) tblLines.push(tbl.headers.join(' | '));
      for (const row of tbl.rows.slice(0, 25)) {
        tblLines.push(row.join(' | '));
      }
      const joined = tblLines.join('\n').trim();
      if (joined && !seenParagraphs.has(joined)) {
        seenParagraphs.add(joined);
        paragraphs.push(joined);
      }
    }
  }

  const sections = [];
  if (pageTitle) sections.push(pageTitle);
  headings.forEach((h) => sections.push(h.text));
  paragraphs.forEach((p) => sections.push(p));

  let rawText = sections.join('\n\n').trim();
  if (!rawText) {
    rawText = cleanText($('body').text());
  }

  const wordCount = rawText ? rawText.split(/\s+/).filter(Boolean).length : 0;
  const contentHash = computeContentHash(`${pageTitle}\n${rawText}`);

  const validatedCurrent = validateAndNormalizeUrl(pageUrl);
  const pageType = classifyPageType({
    url: pageUrl,
    normalizedUrl: validatedCurrent.normalizedUrl || pageUrl,
    rootNormalizedUrl,
    metadata,
    jsonLd: metadata.jsonLd,
    productCardsCount: productCards.length,
    isProductDetail: Boolean(productDetail),
    tablesCount: tables.length,
  });

  const structuredRecords = extractStructuredRecordsFromPage({
    url: pageUrl,
    title: pageTitle,
    pageType,
    metadata,
    productCards,
    productDetail,
    tables,
    headings,
    paragraphs,
    categories,
  });

  const structuredHash = computeContentHash(
    JSON.stringify({
      jsonLd: metadata.jsonLd || [],
      structuredRecords,
    })
  );

  return {
    title: pageTitle,
    headings,
    paragraphs,
    lists,
    tables,
    metadata,
    rawText,
    contentHash,
    structuredHash,
    wordCount,
    canonicalUrl,
    pageType,
    internalLinks,
    structuredRecords,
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
 * Website-wide crawl & incremental extraction for a Website document.
 * Discovers pages via robots.txt, XML sitemaps, pagination, and internal links.
 * Preserves unchanged pages (and their embeddings!) via contentHash.
 */
const extractWebsiteContent = async (websiteId, options = {}) => {
  const maxPages = Math.min(Math.max(Number(options.maxPages) || DEFAULT_MAX_PAGES, 1), MAX_ALLOWED_PAGES);
  const maxDepth = Math.min(Math.max(Number(options.maxDepth) || DEFAULT_MAX_DEPTH, 0), MAX_ALLOWED_DEPTH);
  const concurrency = Math.min(Math.max(Number(options.concurrency) || DEFAULT_CONCURRENCY, 1), MAX_ALLOWED_CONCURRENCY);
  const timeoutMs = Math.min(Math.max(Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS, 2000), 60000);
  const baseDelayMs =
    options.requestDelayMs !== undefined && Number.isFinite(Number(options.requestDelayMs))
      ? Math.min(Math.max(Number(options.requestDelayMs), 0), 5000)
      : DEFAULT_REQUEST_DELAY_MS;
  const respectRobotsTxt = options.respectRobotsTxt !== false;
  const useSitemaps = options.useSitemaps !== false;
  const useJsFallback = options.useJsFallback !== false;
  const forceRecrawl = Boolean(options.forceRecrawl);
  const maxDurationMs = Math.min(
    Math.max(Number(options.maxDurationMs) || DEFAULT_MAX_DURATION_MS, 5000),
    600000
  );
  const crawlDeadline = Date.now() + maxDurationMs;
  const isTimeBudgetExceeded = () => Date.now() >= crawlDeadline;
  const targetUrls = Array.isArray(options.targetUrls) && options.targetUrls.length > 0 ? options.targetUrls : null;
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;

  const website = await Website.findById(websiteId);
  if (!website) {
    const notFoundErr = new Error('Website not found');
    notFoundErr.statusCode = 404;
    throw notFoundErr;
  }

  website.status = 'processing';
  website.processingStage = 'discovering';
  website.errorMessage = null;
  await website.save();

  const rootParsed = new URL(website.url);
  const baseOrigin = rootParsed.origin;

  const stats = {
    pagesDiscovered: 0,
    pagesQueued: 0,
    pagesCrawled: 0,
    pagesNew: 0,
    pagesUpdated: 0,
    pagesUnchanged: 0,
    pagesRemoved: 0,
    pagesFailed: 0,
    pagesRestricted: 0,
    pagesSkippedRobots: 0,
    sitemapsFound: 0,
    structuredRecordsCount: 0,
    timedOut: false,
  };

  const pageErrors = [];
  let sharedBrowser = null;

  try {
    // Load existing pages for incremental hash comparison
    const existingPages = await ExtractedPage.find({ website: website._id });
    const existingByNorm = new Map(existingPages.map((p) => [p.normalizedUrl, p]));

    // 1. robots.txt discovery
    const robots = respectRobotsTxt
      ? await fetchAndParseRobotsTxt(baseOrigin, { timeoutMs: Math.min(timeoutMs, 8000) })
      : { allow: [], disallow: [], crawlDelayMs: null, sitemaps: [] };

    const effectiveDelayMs = Math.max(baseDelayMs, robots.crawlDelayMs || 0);

    const queue = [];
    const queuedSet = new Set();

    const enqueue = (item) => {
      if (!item?.url || !item?.normalizedUrl) return false;
      if (item.depth > maxDepth) return false;
      if (queuedSet.has(item.normalizedUrl)) return false;
      if (queuedSet.size >= maxPages * 3) return false;
      if (isDangerousCrawlUrl(item.url)) return false;
      if (respectRobotsTxt && !isUrlAllowedByRobots(item.url, robots)) {
        stats.pagesSkippedRobots += 1;
        return false;
      }
      queuedSet.add(item.normalizedUrl);
      queue.push(item);
      return true;
    };

    if (targetUrls) {
      for (const rawUrl of targetUrls) {
        const v = validateAndNormalizeUrl(rawUrl);
        if (v.isValid && new URL(v.url).origin === baseOrigin) {
          enqueue({ url: v.url, normalizedUrl: v.normalizedUrl, depth: 1, parentUrl: website.url });
        }
      }
    } else {
      // Seed root URL
      enqueue({ url: website.url, normalizedUrl: website.normalizedUrl, depth: 0, parentUrl: '' });

      // 2. XML sitemap discovery
      if (useSitemaps) {
        const sitemapResult = await discoverSitemapUrls(baseOrigin, robots.sitemaps, {
          timeoutMs: Math.min(timeoutMs, 10000),
          maxUrls: Math.min(maxPages * 2, 500),
        });
        stats.sitemapsFound = sitemapResult.sitemapsChecked;
        for (const item of sitemapResult.urls) {
          enqueue(item);
        }
      }
    }

    stats.pagesDiscovered = queuedSet.size;
    stats.pagesQueued = queue.length;

    website.processingStage = 'crawling';
    website.pagesDiscovered = stats.pagesDiscovered;
    await website.save();

    if (onProgress) {
      await onProgress({ stage: 'crawling', stats, pageErrors });
    }

    const seenCanonicals = new Set();
    const crawledNormUrls = new Set();
    const changedPageIds = [];

    const processSingleItem = async (current) => {
      if (stats.pagesCrawled >= maxPages) return;

      let fetchResult;
      let renderMethod = 'static';
      let parsed;

      fetchResult = await fetchStaticHtml(current.url, timeoutMs);
      parsed = parseHtmlContent(fetchResult.html, fetchResult.finalUrl || current.url, baseOrigin, website.normalizedUrl);

      if (useJsFallback && shouldFallbackToJs(fetchResult.html, parsed) && !isTimeBudgetExceeded()) {
        try {
          if (!sharedBrowser) {
            sharedBrowser = await launchSharedBrowser();
          }
          const rendered = await fetchRenderedHtml(current.url, timeoutMs, { sharedBrowser });
          const renderedParsed = parseHtmlContent(
            rendered.html,
            rendered.finalUrl || current.url,
            baseOrigin,
            website.normalizedUrl
          );
          if (renderedParsed.rawText.length > parsed.rawText.length) {
            fetchResult = rendered;
            parsed = renderedParsed;
            renderMethod = 'playwright';
          }
        } catch (jsErr) {
          if (!parsed.rawText) {
            throw jsErr;
          }
        }
      }

      const restrictionReason = detectRestrictedPage(fetchResult.html, parsed);
      if (restrictionReason) {
        stats.pagesRestricted += 1;
        pageErrors.push({
          url: current.url,
          statusCode: fetchResult.httpStatus || null,
          code: 'RESTRICTED_PAGE',
          message: restrictionReason,
          failedAt: new Date(),
        });
      }

      // Skip canonical duplicates pointing to a page we already crawled
      const canonicalKey = parsed.canonicalUrl || current.normalizedUrl;
      if (seenCanonicals.has(canonicalKey) && canonicalKey !== current.normalizedUrl) {
        return;
      }
      seenCanonicals.add(canonicalKey);
      crawledNormUrls.add(current.normalizedUrl);

      const existing = existingByNorm.get(current.normalizedUrl);
      let pageDoc;

      const textUnchanged = Boolean(existing && !forceRecrawl && existing.contentHash && existing.contentHash === parsed.contentHash);
      const structuredUnchanged = Boolean(existing && !forceRecrawl && existing.structuredHash && existing.structuredHash === parsed.structuredHash);

      if (textUnchanged && structuredUnchanged) {
        // Completely unchanged page: preserve document, structured records, chunks, and existing embeddings!
        stats.pagesUnchanged += 1;
        pageDoc = existing;
      } else if (textUnchanged && !structuredUnchanged) {
        // JSON-LD / structured-data-only update: sync structured records WITHOUT invalidating text chunks or embeddings!
        existing.metadata = parsed.metadata;
        existing.structuredHash = parsed.structuredHash;
        existing.extractedAt = new Date();
        await existing.save();
        await syncPageStructuredRecords(website, existing, parsed.structuredRecords);
        stats.pagesUpdated += 1;
        pageDoc = existing;
      } else {
        const pagePayload = {
          website: website._id,
          user: website.user,
          url: current.url,
          normalizedUrl: current.normalizedUrl,
          canonicalUrl: parsed.canonicalUrl,
          parentUrl: current.parentUrl || '',
          depth: current.depth || 0,
          pageType: parsed.pageType,
          title: parsed.title,
          headings: parsed.headings,
          paragraphs: parsed.paragraphs,
          lists: parsed.lists,
          tables: parsed.tables,
          metadata: parsed.metadata,
          rawText: parsed.rawText,
          contentHash: parsed.contentHash,
          structuredHash: parsed.structuredHash,
          wordCount: parsed.wordCount,
          renderMethod,
          httpStatus: fetchResult.httpStatus,
          indexingStatus: 'extracted',
          lastError: '',
          extractedAt: new Date(),
        };

        pageDoc = await ExtractedPage.findOneAndUpdate(
          { website: website._id, normalizedUrl: current.normalizedUrl },
          { $set: pagePayload },
          { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
        );

        if (existing) {
          stats.pagesUpdated += 1;
        } else {
          stats.pagesNew += 1;
        }
        changedPageIds.push(pageDoc._id);

        await syncPageStructuredRecords(website, pageDoc, parsed.structuredRecords);
      }

      stats.pagesCrawled += 1;

      // Enqueue newly discovered same-origin internal links
      if (!targetUrls && current.depth < maxDepth) {
        for (const link of parsed.internalLinks) {
          enqueue({
            url: link.url,
            normalizedUrl: link.normalizedUrl,
            depth: (current.depth || 0) + 1,
            parentUrl: current.url,
          });
        }
        stats.pagesDiscovered = queuedSet.size;
      }
    };

    // 3. Controlled concurrency crawl worker pool (bounded by maxPages AND global crawl deadline)
    const workers = Array.from({ length: concurrency }, async () => {
      while (queue.length > 0 && stats.pagesCrawled < maxPages) {
        if (isTimeBudgetExceeded()) {
          stats.timedOut = true;
          break;
        }
        const current = queue.shift();
        if (!current) break;

        if (effectiveDelayMs > 0) {
          await sleep(effectiveDelayMs);
        }

        try {
          await processSingleItem(current);
        } catch (pageErr) {
          stats.pagesFailed += 1;
          pageErrors.push({
            url: current.url,
            statusCode: pageErr.statusCode || null,
            code: pageErr.code || 'CRAWL_ERROR',
            message: pageErr.message || 'Failed to crawl page',
            failedAt: new Date(),
          });

          // If the root page itself fails on a fresh crawl, abort
          if (!targetUrls && stats.pagesCrawled === 0 && current.normalizedUrl === website.normalizedUrl) {
            throw pageErr;
          }
        }

        if (onProgress && (stats.pagesCrawled + stats.pagesFailed) % 3 === 0) {
          await onProgress({ stage: 'crawling', stats, pageErrors });
        }
      }
    });

    await Promise.all(workers);

    // 4. Detect removed pages on full crawl (when we weren't retrying failed URLs only)
    if (!targetUrls && existingPages.length > 0 && stats.pagesCrawled > 0 && stats.pagesCrawled < maxPages) {
      const removedPages = existingPages.filter((p) => !crawledNormUrls.has(p.normalizedUrl));
      if (removedPages.length > 0) {
        const removedIds = removedPages.map((p) => p._id);
        await TextChunk.deleteMany({ website: website._id, page: { $in: removedIds } });
        await StructuredRecord.deleteMany({ website: website._id, page: { $in: removedIds } });
        await ExtractedPage.deleteMany({ _id: { $in: removedIds } });
        stats.pagesRemoved = removedPages.length;
      }
    }

    const totalSavedPages = await ExtractedPage.countDocuments({ website: website._id });
    if (totalSavedPages === 0) {
      throw new Error(pageErrors[0]?.message || 'No readable content could be extracted');
    }

    stats.structuredRecordsCount = await StructuredRecord.countDocuments({ website: website._id });
    const allPages = await ExtractedPage.find({ website: website._id }).sort({ depth: 1, createdAt: 1 });

    website.pagesDiscovered = stats.pagesDiscovered;
    website.pagesExtracted = allPages.length;
    website.pagesFailed = stats.pagesFailed;
    website.structuredRecordsCount = stats.structuredRecordsCount;
    website.lastExtractedAt = new Date();
    website.lastCrawledAt = new Date();
    const hasIssues = stats.pagesFailed > 0 || stats.pagesRestricted > 0 || stats.timedOut;
    website.status = hasIssues ? 'partial_completed' : 'completed';
    const notes = [];
    if (stats.pagesFailed > 0) notes.push(`${stats.pagesFailed} page(s) failed to crawl`);
    if (stats.pagesRestricted > 0) notes.push(`${stats.pagesRestricted} page(s) appear login/bot-restricted`);
    if (stats.timedOut) notes.push('crawl reached time budget before exhausting queue');
    website.errorMessage = notes.length > 0 ? `${notes.join('; ')}.` : null;

    if (allPages[0]?.title && (!website.title || website.title === rootParsed.hostname)) {
      website.title = allPages[0].title.slice(0, 200);
    }
    await website.save();

    if (onProgress) {
      await onProgress({ stage: 'extracted', stats, pageErrors });
    }

    return {
      website,
      pages: allPages,
      pageErrors,
      stats,
      changedPageIds,
    };
  } catch (error) {
    website.status = 'failed';
    website.processingStage = 'failed';
    website.errorMessage = error.message || 'Content extraction failed';
    await website.save();
    throw error;
  } finally {
    if (sharedBrowser) {
      await sharedBrowser.close().catch(() => {});
      sharedBrowser = null;
    }
  }
};

module.exports = {
  extractWebsiteContent,
  fetchStaticHtml,
  fetchRenderedHtml,
  parseHtmlContent,
  detectRestrictedPage,
};
