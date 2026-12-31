const Website = require('../models/Website');
const ExtractedPage = require('../models/ExtractedPage');
const TextChunk = require('../models/TextChunk');
const { computeContentHash } = require('./crawlDiscoveryService');

const DEFAULT_CHUNK_SIZE = 800;
const DEFAULT_CHUNK_OVERLAP = 150;
const MIN_CHUNK_SIZE = 100;
const MAX_CHUNK_SIZE = 4000;

/**
 * Normalize Unicode, remove control/zero-width characters, and clean excessive whitespace.
 * @param {string} text
 * @returns {string}
 */
const normalizeAndCleanText = (text) => {
  if (typeof text !== 'string') {
    return '';
  }

  return text
    .normalize('NFKC')
    // Remove control chars (except \n and \t) and zero-width chars
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200D\uFEFF]/g, '')
    // Replace non-breaking spaces and exotic spaces with standard space
    .replace(/[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g, ' ')
    // Normalize Windows/Mac line endings to \n
    .replace(/\r\n?/g, '\n')
    // Collapse tabs and multiple spaces on the same line
    .replace(/[ \t]+/g, ' ')
    // Trim spaces around newlines
    .replace(/ *\n */g, '\n')
    // Collapse 3+ newlines into double newline
    .replace(/\n{3,}/g, '\n\n')
    .trim();
};

/**
 * Split an oversized block into smaller pieces along sentence or word boundaries.
 */
const splitOversizedBlock = (text, maxSize) => {
  if (text.length <= maxSize) {
    return [text];
  }

  const pieces = [];
  const sentences = text.split(/(?<=[.!?])\s+/);
  let current = '';

  for (const sentence of sentences) {
    if (!sentence) continue;

    if (sentence.length > maxSize) {
      if (current) {
        pieces.push(current.trim());
        current = '';
      }
      // Fall back to word-level splitting for very long sentences
      const words = sentence.split(/\s+/);
      let wordBuffer = '';
      for (const word of words) {
        if (word.length > maxSize) {
          if (wordBuffer) {
            pieces.push(wordBuffer.trim());
            wordBuffer = '';
          }
          for (let i = 0; i < word.length; i += maxSize) {
            pieces.push(word.slice(i, i + maxSize));
          }
        } else if ((wordBuffer + ' ' + word).trim().length > maxSize) {
          pieces.push(wordBuffer.trim());
          wordBuffer = word;
        } else {
          wordBuffer = wordBuffer ? `${wordBuffer} ${word}` : word;
        }
      }
      if (wordBuffer) {
        pieces.push(wordBuffer.trim());
      }
    } else if ((current ? `${current} ${sentence}` : sentence).length > maxSize) {
      pieces.push(current.trim());
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }

  if (current) {
    pieces.push(current.trim());
  }

  return pieces;
};

/**
 * Extract an overlap tail from the end of a chunk, aligned to a word boundary.
 */
const getOverlapTail = (text, overlapSize) => {
  if (!overlapSize || overlapSize <= 0 || !text) {
    return '';
  }
  if (text.length <= overlapSize) {
    return text;
  }

  const sliceStart = text.length - overlapSize;
  const tail = text.slice(sliceStart);
  const firstSpace = tail.indexOf(' ');
  if (firstSpace > 0 && firstSpace < tail.length - 1) {
    return tail.slice(firstSpace + 1).trim();
  }
  return tail.trim();
};

/**
 * Build cleaned, deduplicated ordered text blocks from an ExtractedPage.
 */
const buildPageBlocks = (page, seenGlobalParagraphs = null) => {
  const blocks = [];
  const seenLocal = new Set();

  const cleanedTitle = normalizeAndCleanText(page.title || '');
  const headings = Array.isArray(page.headings) ? page.headings : [];
  const paragraphs = Array.isArray(page.paragraphs) ? page.paragraphs : [];

  if (cleanedTitle) {
    blocks.push({ type: 'heading', text: cleanedTitle });
    seenLocal.add(cleanedTitle.toLowerCase());
  }

  for (const h of headings) {
    const cleaned = normalizeAndCleanText(h?.text || '');
    const key = cleaned.toLowerCase();
    if (cleaned && !seenLocal.has(key)) {
      seenLocal.add(key);
      blocks.push({ type: 'heading', text: cleaned });
    }
  }

  for (const p of paragraphs) {
    const cleaned = normalizeAndCleanText(p);
    const key = cleaned.toLowerCase();
    if (!cleaned || seenLocal.has(key)) {
      continue;
    }
    if (seenGlobalParagraphs && seenGlobalParagraphs.has(key)) {
      continue;
    }
    seenLocal.add(key);
    if (seenGlobalParagraphs) {
      seenGlobalParagraphs.add(key);
    }
    blocks.push({ type: 'paragraph', text: cleaned });
  }

  // Fallback to rawText if headings and paragraphs yielded no blocks
  if (blocks.length === 0 && page.rawText) {
    const cleanedRaw = normalizeAndCleanText(page.rawText);
    const rawParts = cleanedRaw.split(/\n{2,}/);
    for (const part of rawParts) {
      const cleaned = normalizeAndCleanText(part);
      const key = cleaned.toLowerCase();
      if (cleaned && !seenLocal.has(key)) {
        seenLocal.add(key);
        blocks.push({ type: 'paragraph', text: cleaned });
      }
    }
  }

  return blocks;
};

/**
 * Divide structured blocks into overlapping chunks while preserving headings and paragraphs.
 */
const chunkBlocks = (blocks, { chunkSize = DEFAULT_CHUNK_SIZE, chunkOverlap = DEFAULT_CHUNK_OVERLAP } = {}) => {
  if (!Array.isArray(blocks) || blocks.length === 0) {
    return [];
  }

  const expandedBlocks = [];
  for (const block of blocks) {
    const pieces = splitOversizedBlock(block.text, chunkSize);
    for (const piece of pieces) {
      expandedBlocks.push({ type: block.type, text: piece });
    }
  }

  const chunks = [];
  let currentParts = [];
  let currentHeadings = [];
  let currentLength = 0;

  const flushChunk = () => {
    const content = currentParts.join('\n\n').trim();
    if (!content) return null;
    const chunkObj = {
      content,
      headings: [...new Set(currentHeadings)],
    };
    chunks.push(chunkObj);
    return content;
  };

  for (let i = 0; i < expandedBlocks.length; i += 1) {
    const block = expandedBlocks[i];
    let blockText = block.text;
    const separatorLen = currentParts.length > 0 ? 2 : 0;
    const projectedLen = currentLength + separatorLen + blockText.length;

    if (currentParts.length > 0 && projectedLen > chunkSize) {
      const flushedContent = flushChunk();
      const overlap = getOverlapTail(flushedContent, chunkOverlap);

      currentParts = overlap ? [overlap] : [];
      currentHeadings = block.type === 'heading' ? [blockText] : currentHeadings.slice(-2);
      currentLength = overlap ? overlap.length : 0;

      // If overlap + block exceeds chunkSize, split the block so overlap is preserved
      if (currentParts.length > 0 && currentLength + 2 + blockText.length > chunkSize) {
        const availableSpace = chunkSize - currentLength - 2;
        if (availableSpace >= 20) {
          const splitPieces = splitOversizedBlock(blockText, availableSpace);
          blockText = splitPieces[0];
          const remainder = splitPieces.slice(1).join(' ').trim();
          if (remainder) {
            const remainderBlocks = splitOversizedBlock(remainder, chunkSize).map((text) => ({
              type: block.type,
              text,
            }));
            expandedBlocks.splice(i + 1, 0, ...remainderBlocks);
          }
        } else {
          currentParts = [];
          currentLength = 0;
        }
      }
    }

    if (block.type === 'heading') {
      currentHeadings.push(blockText);
    }
    currentParts.push(blockText);
    currentLength = currentParts.join('\n\n').length;
  }

  if (currentParts.length > 0) {
    flushChunk();
  }

  return chunks;
};

/**
 * Retrieve extracted pages for a website, clean/normalize text, chunk it incrementally
 * (skipping unchanged pages so existing embeddings are preserved!), and persist TextChunk docs.
 */
const processWebsiteContent = async (websiteId, options = {}) => {
  const chunkSize = options.chunkSize !== undefined ? Number(options.chunkSize) : DEFAULT_CHUNK_SIZE;
  const chunkOverlap = options.chunkOverlap !== undefined ? Number(options.chunkOverlap) : DEFAULT_CHUNK_OVERLAP;
  const deduplicateAcrossPages = options.deduplicateAcrossPages !== false;
  const force = Boolean(options.force);

  if (!Number.isFinite(chunkSize) || chunkSize < MIN_CHUNK_SIZE || chunkSize > MAX_CHUNK_SIZE) {
    const err = new Error(`chunkSize must be between ${MIN_CHUNK_SIZE} and ${MAX_CHUNK_SIZE} characters`);
    err.statusCode = 400;
    throw err;
  }

  if (!Number.isFinite(chunkOverlap) || chunkOverlap < 0 || chunkOverlap >= chunkSize) {
    const err = new Error('chunkOverlap must be >= 0 and strictly less than chunkSize');
    err.statusCode = 400;
    throw err;
  }

  const website = await Website.findById(websiteId);
  if (!website) {
    const err = new Error('Website not found');
    err.statusCode = 404;
    throw err;
  }

  const pages = await ExtractedPage.find({ website: website._id }).sort({ depth: 1, createdAt: 1 });
  if (pages.length === 0) {
    const err = new Error('No extracted content found for this website. Please extract the website first.');
    err.statusCode = 400;
    throw err;
  }

  const validPageIds = new Set(pages.map((p) => String(p._id)));

  // Remove orphaned chunks whose pages were removed
  const existingChunks = await TextChunk.find({ website: website._id }).select(
    '_id page chunkNumber contentHash embeddingStatus'
  );
  const orphanIds = existingChunks
    .filter((c) => !validPageIds.has(String(c.page)))
    .map((c) => c._id);
  if (orphanIds.length > 0) {
    await TextChunk.deleteMany({ _id: { $in: orphanIds } });
  }

  const chunksByPage = new Map();
  let maxChunkNumber = 0;
  for (const c of existingChunks) {
    if (c.chunkNumber > maxChunkNumber) maxChunkNumber = c.chunkNumber;
    const pid = String(c.page);
    if (!validPageIds.has(pid)) continue;
    if (!chunksByPage.has(pid)) chunksByPage.set(pid, []);
    chunksByPage.get(pid).push(c);
  }

  if (force) {
    await TextChunk.deleteMany({ website: website._id });
    chunksByPage.clear();
    maxChunkNumber = 0;
  }

  const seenGlobalParagraphs = deduplicateAcrossPages && force ? new Set() : null;
  let pagesProcessed = 0;
  let pagesSkippedUnchanged = 0;
  let chunksCreated = 0;
  let chunksUnchanged = 0;
  const newChunkDocs = [];

  for (const page of pages) {
    const pid = String(page._id);
    const pageHash = page.contentHash || computeContentHash(`${page.title || ''}\n${page.rawText || ''}`);
    const existingForPage = chunksByPage.get(pid) || [];

    // Incremental skip: unchanged page keeps all existing chunks & embeddings!
    if (
      !force &&
      existingForPage.length > 0 &&
      existingForPage.every((c) => c.contentHash && c.contentHash === pageHash)
    ) {
      pagesSkippedUnchanged += 1;
      chunksUnchanged += existingForPage.length;
      continue;
    }

    // Remove stale chunks for this modified page only
    if (existingForPage.length > 0) {
      await TextChunk.deleteMany({ website: website._id, page: page._id });
    }

    const blocks = buildPageBlocks(page, seenGlobalParagraphs);
    const pageChunks = chunkBlocks(blocks, { chunkSize, chunkOverlap });
    const pageTitle = normalizeAndCleanText(page.title || website.title || '');

    for (const chunk of pageChunks) {
      maxChunkNumber += 1;
      const wordCount = chunk.content.split(/\s+/).filter(Boolean).length;
      newChunkDocs.push({
        website: website._id,
        page: page._id,
        user: website.user,
        chunkNumber: maxChunkNumber,
        content: chunk.content,
        charCount: chunk.content.length,
        wordCount,
        contentHash: pageHash,
        metadata: {
          websiteId: website._id,
          pageUrl: page.url,
          title: pageTitle,
          chunkNumber: maxChunkNumber,
          headings: chunk.headings,
        },
        embeddingStatus: 'pending',
      });
      chunksCreated += 1;
    }

    page.contentHash = pageHash;
    page.indexingStatus = pageChunks.length > 0 ? 'processed' : 'indexed';
    await page.save();
    pagesProcessed += 1;
  }

  if (newChunkDocs.length > 0) {
    await TextChunk.insertMany(newChunkDocs);
  }

  const allChunks = await TextChunk.find({ website: website._id }).sort({ chunkNumber: 1 });
  website.chunksCount = allChunks.length;
  website.lastProcessedAt = new Date();
  await website.save();

  return {
    website,
    chunks: allChunks,
    config: { chunkSize, chunkOverlap, deduplicateAcrossPages, force },
    stats: {
      pagesProcessed,
      pagesSkippedUnchanged,
      chunksCreated,
      chunksUnchanged,
      orphansRemoved: orphanIds.length,
    },
  };
};

module.exports = {
  normalizeAndCleanText,
  buildPageBlocks,
  chunkBlocks,
  processWebsiteContent,
};
