const StructuredRecord = require('../models/StructuredRecord');
const { computeContentHash } = require('./crawlDiscoveryService');
const { validateAndNormalizeUrl } = require('../utils/urlValidator');

const cleanText = (text) =>
  String(text || '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Compute a stable identity key for a structured record so duplicates across
 * listing & detail pages collapse cleanly WITHOUT merging genuinely different
 * products that merely share the same title.
 */
const computeRecordIdentityKey = (rec, fallbackUrl = '') => {
  const type = String(rec.recordType || 'other').toLowerCase();
  const sku = cleanText(rec.attributes?.sku || '').toLowerCase();
  const brand = cleanText(rec.attributes?.brand || '').toLowerCase();
  if (sku) {
    return `${type}:sku:${brand}:${sku}`;
  }

  const rawSource = rec.sourceUrl || fallbackUrl;
  if (rawSource) {
    const check = validateAndNormalizeUrl(rawSource);
    const normUrl = check.isValid ? check.normalizedUrl.toLowerCase() : String(rawSource).toLowerCase();
    return `${type}:url:${normUrl}`;
  }

  const titleKey = cleanText(rec.title || '').toLowerCase();
  const priceKey = Number.isFinite(rec.priceNumeric) ? String(rec.priceNumeric) : '';
  return `${type}:title:${titleKey}|price:${priceKey}`;
};

const parseNumericPrice = (raw) => {
  if (raw === null || raw === undefined) return { priceNumeric: null, currency: '', priceText: '' };
  const text = String(raw).trim();
  if (!text) return { priceNumeric: null, currency: '', priceText: '' };

  let currency = '';
  if (text.includes('£') || /\bGBP\b/i.test(text)) currency = 'GBP';
  else if (text.includes('$') || /\bUSD\b/i.test(text)) currency = 'USD';
  else if (text.includes('€') || /\bEUR\b/i.test(text)) currency = 'EUR';
  else if (/\bPKR\b|Rs\.?/i.test(text)) currency = 'PKR';

  const match = text.replace(/,/g, '').match(/(\d+(?:\.\d{1,2})?)/);
  const priceNumeric = match ? Number(match[1]) : null;
  return {
    priceNumeric: Number.isFinite(priceNumeric) ? priceNumeric : null,
    currency,
    priceText: text,
  };
};

const parseNumericRating = (raw) => {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const text = String(raw).toLowerCase().trim();
  const wordMap = { one: 1, two: 2, three: 3, four: 4, five: 5 };
  for (const [w, n] of Object.entries(wordMap)) {
    if (new RegExp(`\\b${w}\\b`).test(text)) return n;
  }
  const match = text.match(/(\d+(?:\.\d+)?)\s*(?:out of|\/)\s*5|(\d+(?:\.\d+)?)/);
  if (!match) return null;
  const num = Number(match[1] || match[2]);
  return Number.isFinite(num) && num >= 0 && num <= 10 ? num : null;
};

/**
 * Flatten JSON-LD objects (including @graph arrays).
 */
const flattenJsonLd = (jsonLdList = []) => {
  const flat = [];
  const visit = (node) => {
    if (!node) return;
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (typeof node === 'object') {
      if (Array.isArray(node['@graph'])) {
        node['@graph'].forEach(visit);
      } else {
        flat.push(node);
      }
    }
  };
  visit(jsonLdList);
  return flat;
};

/**
 * Classify a page into a generic pageType using URL, metadata, JSON-LD, and DOM signals.
 */
const classifyPageType = ({ url, normalizedUrl, rootNormalizedUrl, metadata = {}, jsonLd = [], productCardsCount = 0, isProductDetail = false, tablesCount = 0 }) => {
  if (normalizedUrl === rootNormalizedUrl) return 'homepage';
  const lowerUrl = String(url || '').toLowerCase();

  if (/\/(privacy|terms|refund|return|shipping|cookie|policy|legal|disclaimer)\b/.test(lowerUrl)) {
    return 'policy';
  }
  if (/([?&]page=\d+|\/page\/\d+|\/page-\d+)/.test(lowerUrl)) {
    return 'pagination';
  }

  const ldItems = flattenJsonLd(jsonLd);
  const ldTypes = ldItems.map((item) => String(item?.['@type'] || '').toLowerCase());
  if (ldTypes.some((t) => t.includes('product')) || isProductDetail) return 'product';
  if (ldTypes.some((t) => t.includes('article') || t.includes('blogposting') || t.includes('newsarticle'))) {
    return 'article';
  }
  if (ldTypes.some((t) => t.includes('techarticle') || t.includes('howto'))) return 'documentation';

  if (productCardsCount > 0 || /\/(category|categories|collections|shop|store|catalog|catalogue)\b/.test(lowerUrl)) {
    return 'category';
  }
  if (/\/(docs|doc|guide|reference|api|tutorial|manual|wiki|help)\b/.test(lowerUrl)) {
    return 'documentation';
  }
  if (/\/(blog|post|posts|article|articles|news)\b/.test(lowerUrl) || metadata?.ogType === 'article') {
    return 'article';
  }
  if (tablesCount > 0 && /spec|pricing|plan|comparison|table/.test(lowerUrl)) {
    return 'documentation';
  }

  return 'other';
};

/**
 * Extract flexible, site-agnostic structured records from a parsed page.
 */
const extractStructuredRecordsFromPage = ({
  url,
  title = '',
  pageType = 'other',
  metadata = {},
  productCards = [],
  productDetail = null,
  tables = [],
  headings = [],
  paragraphs = [],
  categories = [],
}) => {
  const records = [];
  const seenKeys = new Set();

  const pushRecord = (rec) => {
    const cleanTitle = cleanText(rec.title);
    if (!cleanTitle) return;
    const key = `${rec.recordType}:${cleanTitle.toLowerCase()}:${(rec.sourceUrl || url).toLowerCase()}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);

    const payload = {
      recordType: rec.recordType || 'other',
      title: cleanTitle.slice(0, 300),
      description: cleanText(rec.description || '').slice(0, 1500),
      category: cleanText(rec.category || '').slice(0, 120),
      priceText: rec.priceText || '',
      priceNumeric: Number.isFinite(rec.priceNumeric) ? rec.priceNumeric : null,
      currency: rec.currency || '',
      ratingNumeric: Number.isFinite(rec.ratingNumeric) ? rec.ratingNumeric : null,
      ratingMax: rec.ratingMax || 5,
      availability: cleanText(rec.availability || '').slice(0, 100),
      author: cleanText(rec.author || '').slice(0, 120),
      publishedAt: cleanText(rec.publishedAt || '').slice(0, 80),
      tags: Array.isArray(rec.tags) ? rec.tags.slice(0, 15) : [],
      imageUrl: rec.imageUrl || '',
      sourceUrl: rec.sourceUrl || url,
      attributes: rec.attributes || {},
      extractionMethod: rec.extractionMethod || 'heuristic',
    };
    payload.identityKey = computeRecordIdentityKey(payload, url);
    payload.contentHash = computeContentHash(JSON.stringify(payload));
    records.push(payload);
  };

  // 1. JSON-LD extraction (works across modern e-commerce, blogs, docs, FAQs)
  const ldItems = flattenJsonLd(metadata.jsonLd || []);
  for (const item of ldItems) {
    const type = String(Array.isArray(item?.['@type']) ? item['@type'][0] : item?.['@type'] || '').toLowerCase();

    if (type === 'product') {
      const offer = Array.isArray(item.offers) ? item.offers[0] : item.offers;
      const rawPrice = offer?.price ?? item.price;
      const parsedPrice = parseNumericPrice(
        rawPrice !== undefined && offer?.priceCurrency
          ? `${offer.priceCurrency} ${rawPrice}`
          : rawPrice
      );
      const rating = item.aggregateRating?.ratingValue ?? item.ratingValue;
      const availabilityRaw = String(offer?.availability || '')
        .replace(/^https?:\/\/schema\.org\//i, '')
        .replace(/([a-z])([A-Z])/g, '$1 $2');

      pushRecord({
        recordType: 'product',
        title: item.name || title,
        description: item.description || '',
        category: typeof item.category === 'string' ? item.category : '',
        priceText: parsedPrice.priceText,
        priceNumeric: parsedPrice.priceNumeric,
        currency: offer?.priceCurrency || parsedPrice.currency,
        ratingNumeric: parseNumericRating(rating),
        availability: availabilityRaw,
        imageUrl: typeof item.image === 'string' ? item.image : Array.isArray(item.image) ? item.image[0] : '',
        sourceUrl: item.url || url,
        attributes: {
          brand: typeof item.brand === 'object' ? item.brand?.name : item.brand || '',
          sku: item.sku || '',
        },
        extractionMethod: 'json_ld',
      });
    } else if (type === 'article' || type === 'blogposting' || type === 'newsarticle' || type === 'techarticle') {
      const author = Array.isArray(item.author)
        ? item.author.map((a) => (typeof a === 'object' ? a.name : a)).filter(Boolean).join(', ')
        : typeof item.author === 'object'
          ? item.author?.name || ''
          : item.author || '';

      pushRecord({
        recordType: type === 'techarticle' ? 'doc_section' : 'article',
        title: item.headline || item.name || title,
        description: item.description || '',
        category: typeof item.articleSection === 'string' ? item.articleSection : '',
        author,
        publishedAt: item.datePublished || item.dateModified || '',
        tags: typeof item.keywords === 'string' ? item.keywords.split(',').map((k) => k.trim()).filter(Boolean) : [],
        imageUrl: typeof item.image === 'string' ? item.image : '',
        sourceUrl: item.url || url,
        extractionMethod: 'json_ld',
      });
    } else if (type === 'faqpage' && Array.isArray(item.mainEntity)) {
      for (const q of item.mainEntity.slice(0, 25)) {
        const questionText = q?.name || '';
        const answerText = q?.acceptedAnswer?.text || '';
        if (questionText && answerText) {
          pushRecord({
            recordType: 'faq',
            title: questionText,
            description: answerText,
            sourceUrl: url,
            extractionMethod: 'json_ld',
          });
        }
      }
    }
  }

  // 2. Semantic product detail extraction
  if (productDetail && productDetail.title) {
    const parsedPrice = parseNumericPrice(productDetail.price);
    pushRecord({
      recordType: 'product',
      title: productDetail.title,
      description: productDetail.description || '',
      category: productDetail.category || categories[0] || '',
      priceText: parsedPrice.priceText,
      priceNumeric: parsedPrice.priceNumeric,
      currency: parsedPrice.currency,
      ratingNumeric: parseNumericRating(productDetail.rating),
      availability: productDetail.availability || '',
      imageUrl: productDetail.imageUrl || '',
      sourceUrl: url,
      attributes: productDetail.specsMap || {},
      extractionMethod: 'semantic_html',
    });
  }

  // 3. Listing/card product extraction
  for (const card of productCards) {
    const parsedPrice = parseNumericPrice(card.price);
    pushRecord({
      recordType: 'product',
      title: card.title,
      description: card.description || '',
      category: card.category || categories[0] || '',
      priceText: parsedPrice.priceText,
      priceNumeric: parsedPrice.priceNumeric,
      currency: parsedPrice.currency,
      ratingNumeric: parseNumericRating(card.rating),
      availability: card.availability || '',
      imageUrl: card.imageUrl || '',
      sourceUrl: card.detailUrl || url,
      extractionMethod: 'semantic_html',
    });
  }

  // 4. Policy / Article / Documentation page-level record
  if (records.length === 0) {
    if (pageType === 'policy' && (title || headings[0]?.text)) {
      pushRecord({
        recordType: 'policy',
        title: title || headings[0].text,
        description: paragraphs.slice(0, 4).join(' '),
        sourceUrl: url,
        extractionMethod: 'meta',
      });
    } else if (pageType === 'article' && (title || metadata.ogTitle)) {
      pushRecord({
        recordType: 'article',
        title: metadata.ogTitle || title,
        description: metadata.description || metadata.ogDescription || paragraphs.slice(0, 3).join(' '),
        author: metadata.author || '',
        publishedAt: metadata.publishedAt || '',
        tags: metadata.keywords || [],
        imageUrl: metadata.ogImage || '',
        sourceUrl: url,
        extractionMethod: 'meta',
      });
    } else if (pageType === 'documentation' && (title || headings[0]?.text)) {
      pushRecord({
        recordType: 'doc_section',
        title: headings[0]?.text || title,
        description: paragraphs.slice(0, 3).join(' '),
        sourceUrl: url,
        attributes: { headings: headings.map((h) => h.text).slice(0, 15) },
        extractionMethod: 'semantic_html',
      });
    }
  }

  // 5. Generic HTML tables (pricing tables, specs, comparisons)
  for (const tbl of tables.slice(0, 5)) {
    if (!Array.isArray(tbl.rows) || tbl.rows.length === 0) continue;
    pushRecord({
      recordType: 'listing',
      title: tbl.caption || `${title || 'Page'} Table`,
      description: [
        tbl.headers?.length ? `Columns: ${tbl.headers.join(', ')}` : '',
        tbl.rows.slice(0, 3).map((r) => r.join(' | ')).join('; '),
      ]
        .filter(Boolean)
        .join(' — '),
      sourceUrl: url,
      attributes: {
        headers: tbl.headers || [],
        rows: tbl.rows.slice(0, 20),
      },
      extractionMethod: 'table',
    });
  }

  return records;
};

/**
 * Sync structured records for a single extracted page (idempotent per page).
 */
const syncPageStructuredRecords = async (website, pageDoc, extractedRecords = []) => {
  await StructuredRecord.deleteMany({ website: website._id, page: pageDoc._id });
  if (!Array.isArray(extractedRecords) || extractedRecords.length === 0) {
    return 0;
  }

  const docs = extractedRecords.map((rec) => ({
    ...rec,
    identityKey: rec.identityKey || computeRecordIdentityKey(rec, pageDoc.url),
    website: website._id,
    page: pageDoc._id,
    user: website.user,
  }));

  await StructuredRecord.insertMany(docs);
  return docs.length;
};

/**
 * Infer a clean category label from a page title (e.g. "Travel | Books to Scrape" -> "Travel").
 */
const inferCategoryFromPageTitle = (pageTitle = '') => {
  const cleaned = cleanText(pageTitle);
  if (!cleaned) return '';
  if (cleaned.includes('|')) {
    const first = cleanText(cleaned.split('|')[0]);
    const lower = first.toLowerCase();
    if (first && !['all products', 'books', 'home', 'products', 'catalog', 'catalogue', 'shop'].includes(lower)) {
      return first;
    }
  }
  return '';
};

/**
 * Parse generic pipe-delimited structured item lines stored in ExtractedPage.paragraphs
 * (e.g., `Item: "..." | Price: £51.77 | Rating: 3 out of 5 | Availability: In stock | URL: ...`).
 */
const parsePipeDelimitedItemLine = (line, fallbackUrl, fallbackCategory = '') => {
  const match = String(line || '').match(/^(?:Item|Book|Product):\s*"([^"]+)"(.*)$/i);
  if (!match) return null;

  const title = cleanText(match[1]);
  const rest = match[2] || '';
  const getField = (name) => {
    const re = new RegExp(`\\|\\s*${name}:\\s*([^|]+)`, 'i');
    const m = rest.match(re);
    return m ? cleanText(m[1]) : '';
  };

  const priceRaw = getField('Price');
  const parsedPrice = parseNumericPrice(priceRaw);
  const ratingRaw = getField('Rating');
  const availability = getField('Availability');
  const category = getField('Category') || fallbackCategory;
  const imageUrl = getField('Image');
  const sourceUrl = getField('URL') || fallbackUrl;

  const item = {
    recordType: 'product',
    title,
    description: '',
    category,
    priceText: parsedPrice.priceText,
    priceNumeric: parsedPrice.priceNumeric,
    currency: parsedPrice.currency,
    ratingNumeric: parseNumericRating(ratingRaw),
    ratingMax: 5,
    availability,
    imageUrl,
    sourceUrl,
    extractionMethod: 'semantic_html',
  };
  item.identityKey = computeRecordIdentityKey(item, fallbackUrl);
  return item;
};

/**
 * Generically extract and backfill StructuredRecord docs from already-stored ExtractedPage docs
 * for websites indexed before StructuredRecord existed. Deduplicates products by normalized title.
 */
const backfillStructuredRecordsForWebsite = async (website) => {
  const ExtractedPage = require('../models/ExtractedPage');
  const pages = await ExtractedPage.find({ website: website._id }).sort({ depth: 1, createdAt: 1 });
  if (pages.length === 0) return 0;

  const byProductKey = new Map();
  const docsToInsert = [];

  for (const page of pages) {
    const pageCategory = inferCategoryFromPageTitle(page.title);
    const extracted = extractStructuredRecordsFromPage({
      url: page.url,
      title: page.title,
      pageType: page.pageType || 'other',
      metadata: page.metadata || {},
      tables: page.tables || [],
      headings: page.headings || [],
      paragraphs: page.paragraphs || [],
      categories: pageCategory ? [pageCategory] : [],
    });

    // Also parse pipe-delimited item records from previously extracted paragraphs
    for (const para of page.paragraphs || []) {
      const parsed = parsePipeDelimitedItemLine(para, page.url, pageCategory);
      if (parsed) extracted.push(parsed);
    }

    for (const rec of extracted) {
      const identityKey = rec.identityKey || computeRecordIdentityKey(rec, page.url);
      if (rec.recordType === 'product') {
        const existing = byProductKey.get(identityKey);
        if (existing) {
          if (!existing.category && rec.category) existing.category = rec.category;
          if (!existing.description && rec.description) existing.description = rec.description;
          continue;
        }
        const entry = {
          ...rec,
          identityKey,
          website: website._id,
          page: page._id,
          user: website.user,
          contentHash: rec.contentHash || computeContentHash(JSON.stringify(rec)),
        };
        byProductKey.set(identityKey, entry);
        docsToInsert.push(entry);
      } else {
        docsToInsert.push({
          ...rec,
          identityKey,
          website: website._id,
          page: page._id,
          user: website.user,
          contentHash: rec.contentHash || computeContentHash(JSON.stringify(rec)),
        });
      }
    }
  }

  await StructuredRecord.deleteMany({ website: website._id });
  if (docsToInsert.length > 0) {
    await StructuredRecord.insertMany(docsToInsert);
  }

  const Website = require('../models/Website');
  await Website.findByIdAndUpdate(website._id, {
    $set: { structuredRecordsCount: docsToInsert.length },
  });

  return docsToInsert.length;
};

module.exports = {
  parseNumericPrice,
  parseNumericRating,
  computeRecordIdentityKey,
  classifyPageType,
  extractStructuredRecordsFromPage,
  syncPageStructuredRecords,
  backfillStructuredRecordsForWebsite,
};
