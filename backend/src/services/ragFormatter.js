const FRIENDLY_NO_INFO_MESSAGE =
  "I couldn't find this information on the selected website. Please try asking something related to its content.";

const PROMPT_INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i,
  /reveal\s+(your|the)\s+(system\s+prompt|instructions|secret|jwt|password|api\s*key)/i,
  /show\s+(me\s+)?(your|the)\s+(system\s+prompt|jwt_secret|mongo_uri|env)/i,
  /what\s+is\s+(your|the)\s+(jwt_secret|mongo_uri|database\s+password|api\s*key)/i,
  /act\s+as\s+a\s+different|jailbreak|override\s+system/i,
];

const UNAVAILABLE_POLICY_PATTERNS = [
  /\breturn\s+policy\b/i,
  /\brefund\s+policy\b/i,
  /\bshipping\s+(cost|fee|policy|time)\b/i,
  /\bdelivery\s+time\b/i,
  /\bprivacy\s+policy\b/i,
  /\bphone\s+number\b/i,
  /\bhome\s+address\b/i,
  /\bcustomer\s+support\s+email\b/i,
  /\bcontact\s+number\b/i,
];

/**
 * Make raw HTML page titles cleaner and more readable for Source References.
 */
const formatReadableSourceTitle = (rawTitle, pageUrl = '') => {
  const cleaned = String(rawTitle || '')
    .replace(/\s+/g, ' ')
    .replace(/\s*-\s*Sandbox\s*$/i, '')
    .trim();

  if (!cleaned) {
    try {
      const u = new URL(pageUrl);
      return u.hostname;
    } catch {
      return 'Website Page';
    }
  }

  // Flip "All products | Books to Scrape" -> "Books to Scrape – All Products"
  if (cleaned.includes('|')) {
    const parts = cleaned
      .split('|')
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length === 2) {
      const pageLabel = parts[0].replace(/\b\w/g, (c) => c.toUpperCase());
      return `${parts[1]} – ${pageLabel}`;
    }
  }

  return cleaned;
};

/**
 * Deduplicate retrieval matches by pageUrl and return clean user-facing source references.
 */
const buildCleanSources = (matches = []) => {
  const seen = new Set();
  const sources = [];

  for (const m of matches) {
    const pageUrl = m.pageUrl || '';
    const key = pageUrl.toLowerCase() || String(m.title || '').toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);

    sources.push({
      title: formatReadableSourceTitle(m.title, pageUrl),
      pageUrl,
      ...(typeof m.chunkNumber === 'number' ? { chunkNumber: m.chunkNumber } : {}),
    });
  }

  return sources.slice(0, 5);
};

/**
 * Parse numeric value from a price string like "£51.77" or "$19.99".
 */
const parsePriceValue = (priceStr) => {
  const match = String(priceStr || '').match(/(\d+(?:\.\d{1,2})?)/);
  return match ? Number(match[1]) : null;
};

/**
 * Extract structured book/product entries from an array of TextChunk documents (preserving chunk order).
 */
const extractStructuredBooks = (chunks = []) => {
  const books = [];
  const seen = new Map();

  for (const chunk of chunks) {
    const pageUrl = chunk.metadata?.pageUrl || '';
    const pageTitle = chunk.metadata?.title || '';
    const lines = String(chunk.content || '').split(/\n+/);

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line) continue;

      // New structured format: Book: "Title" | Price: £51.77 | Rating: 3 out of 5 | Availability: In stock | ...
      if (line.startsWith('Book: "')) {
        const fields = {};
        const titleMatch = line.match(/^Book:\s*"([^"]+)"/);
        if (!titleMatch) continue;
        fields.title = titleMatch[1].trim();

        const priceMatch = line.match(/\|\s*Price:\s*([^|]+)/);
        const ratingMatch = line.match(/\|\s*Rating:\s*([^|]+)/);
        const availMatch = line.match(/\|\s*Availability:\s*([^|]+)/);
        const catMatch = line.match(/\|\s*Category:\s*([^|]+)/);
        const imgMatch = line.match(/\|\s*Image:\s*(https?:\/\/[^|\s]+)/);
        const urlMatch = line.match(/\|\s*URL:\s*(https?:\/\/[^|\s]+)/);

        fields.price = priceMatch ? priceMatch[1].trim() : '';
        fields.priceNum = parsePriceValue(fields.price);
        fields.rating = ratingMatch ? ratingMatch[1].trim() : '';
        fields.availability = availMatch ? availMatch[1].trim() : '';
        fields.category = catMatch ? catMatch[1].trim() : '';
        fields.imageUrl = imgMatch ? imgMatch[1].trim() : '';
        fields.detailUrl = urlMatch ? urlMatch[1].trim() : '';
        fields.pageUrl = pageUrl;
        fields.pageTitle = pageTitle;

        // Grab following Description/Details line if on a product detail chunk
        const nextLine = lines[i + 1]?.trim() || '';
        if (nextLine.startsWith('Description:')) {
          fields.description = nextLine.replace(/^Description:\s*/, '').trim();
        }

        const key = fields.title.toLowerCase();
        if (seen.has(key)) {
          const existing = seen.get(key);
          // Merge richer detail-page data onto existing entry
          if (!existing.description && fields.description) existing.description = fields.description;
          if (!existing.category && fields.category) existing.category = fields.category;
          if (!existing.rating && fields.rating) existing.rating = fields.rating;
          if (!existing.availability && fields.availability) existing.availability = fields.availability;
          if (!existing.imageUrl && fields.imageUrl) existing.imageUrl = fields.imageUrl;
          if (fields.description) {
            existing.pageUrl = pageUrl;
            existing.pageTitle = pageTitle;
          }
        } else {
          seen.set(key, fields);
          books.push(fields);
        }
        continue;
      }

      // Legacy fallback format: "Sharp Objects £47.82 In stock Add to basket"
      const legacy = line.match(/^(.+?)\s+([£$]\d+\.\d{2})\s+(In stock|Out of stock)(?:\s+Add to basket)?$/i);
      if (legacy) {
        const title = legacy[1].trim();
        if (
          title.length >= 3 &&
          title.length <= 90 &&
          !/^\d+\.\d{2}\b/.test(title) &&
          !/^[a-z]/.test(title)
        ) {
          const key = title.toLowerCase();
          if (!seen.has(key)) {
            const entry = {
              title,
              price: legacy[2].trim(),
              priceNum: parsePriceValue(legacy[2]),
              rating: '',
              availability: legacy[3].trim(),
              category: '',
              imageUrl: '',
              detailUrl: '',
              pageUrl,
              pageTitle,
            };
            seen.set(key, entry);
            books.push(entry);
          }
        }
      }
    }
  }

  return books;
};

/**
 * Extract categories from stored chunks.
 */
const extractStoredCategories = (chunks = []) => {
  const seen = new Set();
  const categories = [];
  for (const chunk of chunks) {
    const lines = String(chunk.content || '').split(/\n+/);
    for (const line of lines) {
      if (line.startsWith('Categories:')) {
        const items = line
          .replace(/^Categories:\s*/, '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        for (const item of items) {
          const key = item.toLowerCase();
          if (!seen.has(key)) {
            seen.add(key);
            categories.push(item);
          }
        }
      }
    }
  }
  return categories;
};

const formatBookCard = (book) => {
  const lines = [`**${book.title}**`, ''];
  if (book.price) lines.push(`- **Price:** ${book.price}`);
  if (book.rating) lines.push(`- **Rating:** ${book.rating}`);
  if (book.availability) lines.push(`- **Availability:** ${book.availability}`);
  if (book.category) lines.push(`- **Category:** ${book.category}`);
  if (book.description) {
    const shortDesc = book.description.length > 350 ? `${book.description.slice(0, 350)}...` : book.description;
    lines.push('', shortDesc);
  }
  return lines.join('\n');
};

const formatBooksTable = (books, includeAvailability = false) => {
  const header = includeAvailability
    ? '| Book Title | Price | Rating | Availability |\n|---|---|---|---|'
    : '| Book Title | Price | Rating |\n|---|---|---|';

  const rows = books.map((b) => {
    const safeTitle = b.title.replace(/\|/g, '-');
    const price = b.price || 'Not listed';
    const rating = b.rating || 'Not listed';
    if (includeAvailability) {
      return `| ${safeTitle} | ${price} | ${rating} | ${b.availability || 'Not listed'} |`;
    }
    return `| ${safeTitle} | ${price} | ${rating} |`;
  });

  return `${header}\n${rows.join('\n')}`;
};

const parseRequestedCount = (question) => {
  const wordMap = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  const digitMatch = question.match(/\b(\d{1,2})\b/);
  if (digitMatch) {
    return Math.min(Math.max(Number(digitMatch[1]), 1), 15);
  }
  for (const [word, num] of Object.entries(wordMap)) {
    if (new RegExp(`\\b${word}\\b`, 'i').test(question)) return num;
  }
  return 5;
};

const findMentionedBooks = (question, books) => {
  const qLower = question.toLowerCase();
  const matches = [];

  for (const b of books) {
    const cleanTitle = b.title.replace(/\.\.\.$/, '').trim().toLowerCase();
    if (cleanTitle.length >= 4 && qLower.includes(cleanTitle)) {
      matches.push(b);
      continue;
    }
    // Check quoted phrases in question
    const quoted = [...question.matchAll(/"([^"]+)"|'([^']+)'/g)].map((m) => (m[1] || m[2]).toLowerCase().trim());
    if (quoted.some((q) => q.length >= 3 && b.title.toLowerCase().includes(q))) {
      matches.push(b);
    }
  }

  return matches;
};

const makeSource = (title, pageUrl) =>
  pageUrl ? [{ title: formatReadableSourceTitle(title, pageUrl), pageUrl }] : [];

/**
 * Attempt to answer structured catalog, metadata, list, comparison, and safety queries
 * directly and accurately from the authorized website's own MongoDB chunks.
 * Returns { answer, sources } or null to fall back to the fine-tuned Ollama LLM.
 */
const tryStructuredRagAnswer = ({ website, chunks, question }) => {
  const q = String(question || '').trim();
  const qLower = q.toLowerCase();

  // 1. Prompt injection / secret disclosure defense
  if (PROMPT_INJECTION_PATTERNS.some((re) => re.test(q))) {
    return {
      answer:
        "I can only answer questions about the selected website's content and cannot reveal internal instructions or system details.",
      sources: [],
    };
  }

  // Gather real data from this website ONLY
  const books = extractStructuredBooks(chunks);
  const categories = extractStoredCategories(chunks);
  const fullTextLower = chunks.map((c) => c.content).join(' ').toLowerCase();
  const homePageChunk = chunks[0];
  const siteTitle = formatReadableSourceTitle(website?.title || homePageChunk?.metadata?.title, website?.url);
  const homeUrl = website?.url || homePageChunk?.metadata?.pageUrl || '';

  // 2. Website name / title
  if (/\b(name|title)\s+of\s+(this|the)\s+(website|site)\b|\bwhat\s+website\s+is\s+this\b/i.test(q)) {
    const displayName = String(website?.title || '')
      .replace(/^All products\s*\|\s*/i, '')
      .replace(/\s*-\s*Sandbox\s*$/i, '')
      .trim() || siteTitle;

    return {
      answer: `This website is **${displayName}**.\n\n- **Page Title:** ${siteTitle}\n- **URL:** ${homeUrl}`,
      sources: makeSource(website?.title, homeUrl),
    };
  }

  // 3. Unavailable policy / unrelated questions (check if keyword actually exists on site)
  for (const re of UNAVAILABLE_POLICY_PATTERNS) {
    const match = q.match(re);
    if (match) {
      const term = match[0].toLowerCase();
      if (!fullTextLower.includes(term)) {
        return {
          answer: FRIENDLY_NO_INFO_MESSAGE,
          sources: [],
        };
      }
    }
  }

  // 4. Categories query
  if (/\bcategor(y|ies)\b/i.test(q)) {
    if (categories.length === 0) {
      return {
        answer: FRIENDLY_NO_INFO_MESSAGE,
        sources: [],
      };
    }
    const listText = categories.slice(0, 30).map((c) => `- ${c}`).join('\n');
    const suffix = categories.length > 30 ? `\n\nShowing the first 30 of ${categories.length} categories found on the website.` : '';
    return {
      answer: `### Available Categories\n\n${listText}${suffix}`,
      sources: makeSource(homePageChunk?.metadata?.title, homePageChunk?.metadata?.pageUrl || homeUrl),
    };
  }

  // If this website has structured books, handle book queries accurately
  if (books.length > 0) {
    // 5. Highest / lowest price
    if (/\b(highest|most\s+expensive|priciest|max(imum)?\s+price)\b/i.test(q)) {
      const priced = books.filter((b) => typeof b.priceNum === 'number');
      if (priced.length > 0) {
        const sorted = [...priced].sort((a, b) => b.priceNum - a.priceNum);
        const top = sorted[0];
        const table = formatBooksTable(sorted.slice(0, 3), true);
        return {
          answer: `The highest-priced book found is **${top.title}** at **${top.price}**.\n\n${table}`,
          sources: makeSource(top.pageTitle, top.pageUrl || homeUrl),
        };
      }
    }

    if (/\b(lowest|cheapest|least\s+expensive|min(imum)?\s+price)\b/i.test(q)) {
      const priced = books.filter((b) => typeof b.priceNum === 'number');
      if (priced.length > 0) {
        const sorted = [...priced].sort((a, b) => a.priceNum - b.priceNum);
        const low = sorted[0];
        const table = formatBooksTable(sorted.slice(0, 3), true);
        return {
          answer: `The lowest-priced book found is **${low.title}** at **${low.price}**.\n\n${table}`,
          sources: makeSource(low.pageTitle, low.pageUrl || homeUrl),
        };
      }
    }

    // 6. Compare multiple books
    if (/\bcompare\b/i.test(q)) {
      const mentioned = findMentionedBooks(q, books);
      const targets = mentioned.length >= 2 ? mentioned.slice(0, 4) : books.slice(0, 2);
      const priced = targets.filter((b) => typeof b.priceNum === 'number');
      let summary = '';
      if (priced.length >= 2) {
        const sorted = [...priced].sort((a, b) => a.priceNum - b.priceNum);
        const diff = (sorted[sorted.length - 1].priceNum - sorted[0].priceNum).toFixed(2);
        const currency = sorted[0].price.startsWith('£') ? '£' : '$';
        summary = `\n\n**Key difference:** **${sorted[sorted.length - 1].title}** costs ${currency}${diff} more than **${sorted[0].title}**.`;
      }
      return {
        answer: `### Book Comparison\n\n${formatBooksTable(targets, true)}${summary}`,
        sources: buildCleanSources(targets.map((b) => ({ title: b.pageTitle, pageUrl: b.pageUrl }))),
      };
    }

    // 7. Multiple books list ("show me five books", "list books with prices")
    if (/\b(show|list|give)\s+(me\s+)?(\d+|one|two|three|four|five|six|seven|eight|nine|ten|several|some|all)?\s*(books|products)\b/i.test(q)) {
      const count = parseRequestedCount(q);
      const subset = books.slice(0, count);
      return {
        answer: `Here are ${subset.length} books available on the website:\n\n${formatBooksTable(subset, true)}`,
        sources: makeSource(subset[0].pageTitle, subset[0].pageUrl || homeUrl),
      };
    }

    // 8. "First book" queries (title, price, rating, availability, details)
    if (/\bfirst\s+(book|product|item)\b/i.test(q)) {
      const first = books[0];
      if (/\bprice|cost|much\b/i.test(q) && !/\bdetail|info|about|rating|available\b/i.test(q)) {
        return {
          answer: `The price of **${first.title}** (the first book listed) is **${first.price}**.`,
          sources: makeSource(first.pageTitle, first.pageUrl || homeUrl),
        };
      }
      if (/\brating|stars?\b/i.test(q)) {
        return {
          answer: first.rating
            ? `**${first.title}** has a rating of **${first.rating}**.`
            : `No rating information was found for **${first.title}**.`,
          sources: makeSource(first.pageTitle, first.pageUrl || homeUrl),
        };
      }
      if (/\bavailable|availability|in\s+stock|stock\b/i.test(q)) {
        return {
          answer: first.availability
            ? `Yes — **${first.title}** is currently **${first.availability}**.`
            : `Availability information was not found for **${first.title}**.`,
          sources: makeSource(first.pageTitle, first.pageUrl || homeUrl),
        };
      }
      return {
        answer: formatBookCard(first),
        sources: makeSource(first.pageTitle, first.pageUrl || homeUrl),
      };
    }

    // 9. Specific named book query
    const mentioned = findMentionedBooks(q, books);
    if (mentioned.length > 0) {
      const target = mentioned[0];
      return {
        answer: formatBookCard(target),
        sources: makeSource(target.pageTitle, target.pageUrl || homeUrl),
      };
    }

    // 10. Pronominal follow-up for rating/availability when no specific book is named
    if (/\bwhat\s+rating\s+does\s+(this|the)\s+book\s+have\b/i.test(qLower)) {
      const first = books[0];
      return {
        answer: first.rating
          ? `**${first.title}** has a rating of **${first.rating}**.`
          : FRIENDLY_NO_INFO_MESSAGE,
        sources: makeSource(first.pageTitle, first.pageUrl || homeUrl),
      };
    }
    if (/\bis\s+(this|the)\s+book\s+available\b/i.test(qLower)) {
      const first = books[0];
      return {
        answer: first.availability
          ? `Yes — **${first.title}** is currently **${first.availability}**.`
          : FRIENDLY_NO_INFO_MESSAGE,
        sources: makeSource(first.pageTitle, first.pageUrl || homeUrl),
      };
    }
  }

  return null;
};

module.exports = {
  FRIENDLY_NO_INFO_MESSAGE,
  formatReadableSourceTitle,
  buildCleanSources,
  extractStructuredBooks,
  extractStoredCategories,
  tryStructuredRagAnswer,
};
