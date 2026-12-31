const { GoogleGenAI } = require('@google/genai');
const TextChunk = require('../models/TextChunk');
const ExtractedPage = require('../models/ExtractedPage');
const StructuredRecord = require('../models/StructuredRecord');
const Website = require('../models/Website');
const {
  backfillStructuredRecordsForWebsite,
  computeRecordIdentityKey,
} = require('./structuredExtractionService');
const { buildWebsiteQaMessages, generateChatCompletion, getLlmConfig } = require('./llmService');
const {
  FRIENDLY_NO_INFO_MESSAGE,
  buildCleanSources,
  tryStructuredRagAnswer,
} = require('./ragFormatter');

const DEFAULT_EMBEDDING_PROVIDER = 'gemini';
const DEFAULT_GEMINI_EMBEDDING_MODEL = 'gemini-embedding-001';
const DEFAULT_EMBEDDING_DIMENSIONS = 768;
const DEFAULT_EMBEDDING_TIMEOUT_MS = 30000;
const EMBED_BATCH_SIZE = 10;
const RRF_K = 60;

const sanitizeSecret = (text, apiKey) => {
  let clean = String(text || '');
  if (apiKey && apiKey.length >= 6) {
    clean = clean.split(apiKey).join('[REDACTED]');
  }
  return clean.replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED]');
};

const isApiKeyUsable = (key) => {
  if (!key || typeof key !== 'string') return false;
  const t = key.trim();
  return Boolean(t && t !== 'your_api_key_here' && t !== 'your_gemini_api_key_here');
};

const getEmbeddingConfig = () => {
  const provider = (process.env.EMBEDDING_PROVIDER || DEFAULT_EMBEDDING_PROVIDER).trim().toLowerCase();
  const model = (
    process.env.GEMINI_EMBEDDING_MODEL ||
    process.env.EMBEDDING_MODEL ||
    DEFAULT_GEMINI_EMBEDDING_MODEL
  ).trim();
  const rawDims = Number(process.env.GEMINI_EMBEDDING_DIMENSIONS);
  const dimensions = Number.isInteger(rawDims) && rawDims > 0 ? rawDims : DEFAULT_EMBEDDING_DIMENSIONS;
  const geminiApiKey = (process.env.GEMINI_API_KEY || '').trim();
  const timeoutMs = Number(process.env.EMBEDDING_TIMEOUT_MS) || DEFAULT_EMBEDDING_TIMEOUT_MS;

  return { provider, model, dimensions, geminiApiKey, timeoutMs };
};

const createEmbeddingError = (message, statusCode, code) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
};

const runWithTimeout = async (promise, timeoutMs) => {
  let timer = null;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const timeoutErr = new Error(`Embedding request timed out after ${timeoutMs}ms`);
          timeoutErr.code = 'ETIMEDOUT';
          reject(timeoutErr);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

const validateEmbeddingVector = (values, expectedDimensions) => {
  if (!Array.isArray(values) || values.length !== expectedDimensions) {
    throw createEmbeddingError(
      `Invalid embedding vector dimensions: expected ${expectedDimensions}, received ${Array.isArray(values) ? values.length : 'non-array'}`,
      502,
      'EMBEDDING_INVALID_DIMENSIONS'
    );
  }
  if (values.some((v) => typeof v !== 'number' || !Number.isFinite(v))) {
    throw createEmbeddingError('Embedding vector contains non-finite values', 502, 'EMBEDDING_INVALID_RESPONSE');
  }
  return values;
};

/**
 * Generate real cloud vector embeddings using Google Gemini Embeddings API
 * (`gemini-embedding-001`, strictly validated to 768 dimensions).
 * Preserves the existing generateEmbeddings(input) interface.
 */
const generateEmbeddings = async (input) => {
  const config = getEmbeddingConfig();
  const isSingle = typeof input === 'string';
  const texts = isSingle ? [input] : input;

  if (!Array.isArray(texts) || texts.length === 0 || texts.some((t) => typeof t !== 'string' || !t.trim())) {
    throw createEmbeddingError('Non-empty text input is required for embedding generation', 400, 'INVALID_EMBED_INPUT');
  }

  if (config.provider !== 'gemini') {
    throw createEmbeddingError(
      `Unsupported EMBEDDING_PROVIDER: ${config.provider}. Active provider must be "gemini".`,
      400,
      'UNSUPPORTED_EMBEDDING_PROVIDER'
    );
  }

  if (!isApiKeyUsable(config.geminiApiKey)) {
    throw createEmbeddingError(
      'GEMINI_API_KEY is not configured. Set a valid GEMINI_API_KEY in backend/.env.',
      503,
      'EMBEDDING_NOT_CONFIGURED'
    );
  }

  try {
    const ai = new GoogleGenAI({ apiKey: config.geminiApiKey });
    const embeddings = [];

    for (const text of texts) {
      let lastErr = null;
      let vector = null;

      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          const res = await runWithTimeout(
            ai.models.embedContent({
              model: config.model,
              contents: text,
              config: { outputDimensionality: config.dimensions },
            }),
            config.timeoutMs
          );
          const rawValues = res?.embedding?.values || res?.embeddings?.[0]?.values;
          vector = validateEmbeddingVector(rawValues, config.dimensions);
          break;
        } catch (err) {
          lastErr = err;
          const status = Number(err?.status || err?.statusCode || 0);
          const msg = String(err?.message || '').toLowerCase();
          const isRateLimit = status === 429 || msg.includes('resource_exhausted') || msg.includes('rate limit');
          const isDailyQuota =
            msg.includes('perday') ||
            msg.includes('per day') ||
            msg.includes('requests per day') ||
            msg.includes('daily');
          if (isRateLimit && !isDailyQuota && attempt < 2) {
            await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
            continue;
          }
          throw err;
        }
      }

      if (!vector) throw lastErr || new Error('Failed to generate Gemini embedding');
      embeddings.push(vector);
    }

    return {
      model: config.model,
      dimensions: config.dimensions,
      embeddings,
      provider: 'gemini',
    };
  } catch (error) {
    if (error.statusCode && error.code) {
      error.message = sanitizeSecret(error.message, config.geminiApiKey);
      throw error;
    }

    const rawStatus = Number(error?.status || error?.statusCode || 0);
    const safeMsg = sanitizeSecret(error?.message || 'Embedding generation failed', config.geminiApiKey);
    const lower = safeMsg.toLowerCase();

    if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT' || lower.includes('timed out')) {
      throw createEmbeddingError(`Gemini embedding request timed out after ${config.timeoutMs}ms`, 504, 'EMBEDDING_TIMEOUT');
    }
    if (rawStatus === 401 || rawStatus === 403 || lower.includes('api_key_invalid') || lower.includes('api key not valid')) {
      throw createEmbeddingError('Gemini embedding authentication failed. Verify GEMINI_API_KEY.', 502, 'EMBEDDING_AUTH_ERROR');
    }
    if (rawStatus === 429 || lower.includes('resource_exhausted') || lower.includes('rate limit') || lower.includes('quota')) {
      throw createEmbeddingError('Gemini embedding rate limit exceeded. Please wait and retry.', 429, 'EMBEDDING_RATE_LIMITED');
    }
    if (error.code === 'ECONNREFUSED' || error.code === 'ENOTFOUND' || error.code === 'EAI_AGAIN' || lower.includes('fetch failed')) {
      throw createEmbeddingError('Gemini embedding API is currently unreachable.', 503, 'EMBEDDING_UNAVAILABLE');
    }
    throw createEmbeddingError(`Gemini embedding error: ${safeMsg}`, 502, 'EMBEDDING_API_ERROR');
  }
};

/**
 * Compute cosine similarity between two numeric vectors.
 */
const cosineSimilarity = (vecA, vecB) => {
  if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length === 0 || vecA.length !== vecB.length) {
    return 0;
  }

  let dot = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < vecA.length; i += 1) {
    const a = vecA[i];
    const b = vecB[i];
    dot += a * b;
    normA += a * a;
    normB += b * b;
  }

  const denominator = Math.sqrt(normA) * Math.sqrt(normB);
  return denominator === 0 ? 0 : dot / denominator;
};

/**
 * Generate and store embeddings in MongoDB ONLY for pending/failed chunks (unless force=true).
 * Unchanged chunks retain their existing 768-d vectors untouched.
 */
const embedWebsiteChunks = async (websiteId, { force = false, onProgress = null } = {}) => {
  const totalChunks = await TextChunk.countDocuments({ website: websiteId });
  if (totalChunks === 0) {
    throw createEmbeddingError(
      'No processed text chunks found for this website. Run processing first.',
      400,
      'NO_CHUNKS_FOUND'
    );
  }

  const config = getEmbeddingConfig();
  const filter = force
    ? { website: websiteId }
    : {
        website: websiteId,
        $or: [
          { embeddingStatus: { $in: ['pending', 'failed'] } },
          { embeddingModel: { $ne: config.model } },
          { embeddingDimensions: { $ne: config.dimensions } },
        ],
      };

  const targetChunks = await TextChunk.find(filter).sort({ chunkNumber: 1 });
  let embeddedCount = 0;
  let modelUsed = getEmbeddingConfig().model;
  let dimensions = 0;

  for (let i = 0; i < targetChunks.length; i += EMBED_BATCH_SIZE) {
    const batch = targetChunks.slice(i, i + EMBED_BATCH_SIZE);
    const inputs = batch.map((chunk) => chunk.content);

    try {
      const { model, embeddings } = await generateEmbeddings(inputs);
      modelUsed = model;

      const now = new Date();
      await Promise.all(
        batch.map((chunk, idx) => {
          const vector = embeddings[idx];
          dimensions = vector.length;
          chunk.embedding = vector;
          chunk.embeddingStatus = 'completed';
          chunk.embeddingModel = model;
          chunk.embeddingDimensions = vector.length;
          chunk.embeddedAt = now;
          chunk.embeddingError = '';
          return chunk.save();
        })
      );

      embeddedCount += batch.length;

      if (typeof onProgress === 'function') {
        await onProgress({ newlyEmbedded: embeddedCount, totalPending: targetChunks.length });
      }
    } catch (error) {
      await TextChunk.updateMany(
        { _id: { $in: batch.map((c) => c._id) } },
        { $set: { embeddingStatus: 'failed', embeddingError: error.message } }
      );
      throw error;
    }
  }

  // Update page indexingStatus for pages whose chunks are all embedded
  const pagesWithPending = await TextChunk.distinct('page', {
    website: websiteId,
    embeddingStatus: { $ne: 'completed' },
  });
  await ExtractedPage.updateMany(
    { website: websiteId, _id: { $nin: pagesWithPending } },
    { $set: { indexingStatus: 'indexed' } }
  );

  const completedTotal = await TextChunk.countDocuments({ website: websiteId, embeddingStatus: 'completed' });
  const skippedUnchanged = Math.max(0, totalChunks - targetChunks.length);

  return {
    totalChunks,
    newlyEmbedded: embeddedCount,
    skippedUnchanged,
    completedTotal,
    model: modelUsed,
    dimensions,
  };
};

const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const QUERY_STOP_WORDS = new Set([
  'what', 'which', 'where', 'when', 'who', 'whom', 'whose', 'why', 'how',
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'do', 'does', 'did',
  'the', 'a', 'an', 'and', 'or', 'but', 'of', 'in', 'on', 'at', 'to', 'for',
  'from', 'by', 'with', 'about', 'as', 'into', 'this', 'that', 'these', 'those',
  'tell', 'give', 'find', 'show', 'list', 'please', 'can', 'could', 'would',
  'website', 'site', 'page', 'details',
]);

const extractLexicalTerms = (query) => {
  const quoted = [...String(query || '').matchAll(/"([^"]+)"|'([^']+)'/g)]
    .map((m) => (m[1] || m[2] || '').trim())
    .filter((t) => t.length >= 2);
  const words = String(query || '')
    .replace(/["'?!.,:;()]/g, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 3 && !QUERY_STOP_WORDS.has(w.toLowerCase()));
  return [...new Set([...quoted, ...words])];
};

const computeLexicalBoost = (content, terms) => {
  if (!content || terms.length === 0) return 0;
  let hits = 0;
  for (const term of terms) {
    const regex = new RegExp(`\\b${escapeRegex(term)}\\b`, 'i');
    if (regex.test(content)) hits += 1;
  }
  return Number(((hits / terms.length) * 0.35).toFixed(4));
};

/**
 * MongoDB keyword search using $text index with safe fallback to regex matching.
 */
const keywordSearchChunks = async (websiteId, query, { limit = 20 } = {}) => {
  const terms = extractLexicalTerms(query);
  if (terms.length === 0) return [];

  try {
    const textHits = await TextChunk.find(
      {
        website: websiteId,
        embeddingStatus: 'completed',
        embeddingModel: getEmbeddingConfig().model,
        embeddingDimensions: getEmbeddingConfig().dimensions,
        $text: { $search: terms.join(' ') },
      },
      { score: { $meta: 'textScore' } }
    )
      .sort({ score: { $meta: 'textScore' } })
      .limit(limit);

    if (textHits.length > 0) {
      return textHits.map((chunk) => ({
        chunkId: chunk._id,
        chunkNumber: chunk.chunkNumber,
        content: chunk.content,
        pageUrl: chunk.metadata?.pageUrl || '',
        title: chunk.metadata?.title || '',
        keywordScore: Number(chunk.get?.('score') ?? chunk.score ?? 1),
      }));
    }
  } catch {
    // Fall back to regex keyword search if text index is still building
  }

  const orClauses = terms.slice(0, 8).map((term) => ({
    content: { $regex: `\\b${escapeRegex(term)}\\b`, $options: 'i' },
  }));

  const regexHits = await TextChunk.find({
    website: websiteId,
    embeddingStatus: 'completed',
    embeddingModel: getEmbeddingConfig().model,
    embeddingDimensions: getEmbeddingConfig().dimensions,
    $or: orClauses,
  }).limit(limit);

  return regexHits.map((chunk) => ({
    chunkId: chunk._id,
    chunkNumber: chunk.chunkNumber,
    content: chunk.content,
    pageUrl: chunk.metadata?.pageUrl || '',
    title: chunk.metadata?.title || '',
    keywordScore: computeLexicalBoost(chunk.content, terms),
  }));
};

/**
 * Combine ranked lists with Reciprocal Rank Fusion (RRF) and apply optional multi-page diversity.
 */
const fuseAndRerankResults = (semanticList, keywordList, { topK = 6, maxPerPage = 2, preferDiversity = false } = {}) => {
  const fused = new Map();

  semanticList.forEach((item, idx) => {
    const key = String(item.chunkId);
    fused.set(key, {
      ...item,
      semanticRank: idx + 1,
      keywordRank: null,
      rrfScore: 1 / (RRF_K + idx + 1),
    });
  });

  keywordList.forEach((item, idx) => {
    const key = String(item.chunkId);
    const existing = fused.get(key);
    const kwContrib = 1 / (RRF_K + idx + 1);
    if (existing) {
      existing.keywordRank = idx + 1;
      existing.keywordScore = item.keywordScore || 0;
      existing.rrfScore += kwContrib;
    } else {
      fused.set(key, {
        ...item,
        semanticRank: null,
        keywordRank: idx + 1,
        score: item.keywordScore || 0,
        rrfScore: kwContrib,
      });
    }
  });

  const sorted = [...fused.values()].sort((a, b) => b.rrfScore - a.rrfScore);
  const selected = [];
  const perPageCount = new Map();

  if (preferDiversity) {
    // First pass: enforce page diversity cap
    for (const item of sorted) {
      if (selected.length >= topK) break;
      const pageKey = (item.pageUrl || '').toLowerCase();
      const count = perPageCount.get(pageKey) || 0;
      if (pageKey && count >= maxPerPage) continue;
      perPageCount.set(pageKey, count + 1);
      const normKw = Math.min((item.keywordScore || 0) / 10, 0.8);
      const safeSem = typeof item.semanticScore === 'number' ? item.semanticScore : 0;
      selected.push({
        ...item,
        semanticScore: safeSem,
        score: Number((safeSem > 0 ? safeSem : normKw).toFixed(4)),
        rrfScore: Number(item.rrfScore.toFixed(6)),
      });
    }
  }

  // Fill remaining slots if diversity cap left room
  if (selected.length < topK) {
    const selectedIds = new Set(selected.map((s) => String(s.chunkId)));
    for (const item of sorted) {
      if (selected.length >= topK) break;
      if (selectedIds.has(String(item.chunkId))) continue;
      const normKw = Math.min((item.keywordScore || 0) / 10, 0.8);
      const safeSem = typeof item.semanticScore === 'number' ? item.semanticScore : 0;
      selected.push({
        ...item,
        semanticScore: safeSem,
        score: Number((safeSem > 0 ? safeSem : normKw).toFixed(4)),
        rrfScore: Number(item.rrfScore.toFixed(6)),
      });
    }
  }

  return selected;
};

/**
 * Retrieve the top-K most relevant chunks using Hybrid RRF (semantic cosine + keyword $text search)
 * with multi-page diversity reranking.
 */
const searchSimilarChunks = async (websiteId, query, { topK = 6, minScore = 0, preferDiversity = false } = {}) => {
  const limit = Math.min(Math.max(Number(topK) || 6, 1), 20);
  const threshold = Number(minScore) || 0;
  const lexicalTerms = extractLexicalTerms(query);
  const candidateLimit = Math.max(limit * 4, 24);

  const embedConfig = getEmbeddingConfig();

  // STRICT VECTOR ISOLATION: never mix Ollama/legacy vectors with Gemini vectors!
  const chunks = await TextChunk.find({
    website: websiteId,
    embeddingStatus: 'completed',
    embeddingModel: embedConfig.model,
    embeddingDimensions: embedConfig.dimensions,
  })
    .select('+embedding')
    .sort({ chunkNumber: 1 });

  if (chunks.length === 0) {
    throw createEmbeddingError(
      `No ${embedConfig.model} (${embedConfig.dimensions}-d) embedded chunks found for this website. Re-embed chunks first.`,
      400,
      'NO_EMBEDDED_CHUNKS'
    );
  }

  const keywordMatches = await keywordSearchChunks(websiteId, query, { limit: candidateLimit });

  let queryEmbeddingResult = null;
  let embeddingError = null;
  try {
    queryEmbeddingResult = await generateEmbeddings(query);
  } catch (err) {
    embeddingError = err;
  }

  // Safe fallback when Gemini query embedding API returns HTTP 429 / quota exhaustion / temporary outage:
  // NEVER mix incompatible Ollama vectors with Gemini vectors — instead reuse existing indexed
  // MongoDB chunks via deterministic keyword search + page-diversity reranking.
  if (!queryEmbeddingResult) {
    const canFallback =
      embeddingError?.code === 'EMBEDDING_RATE_LIMITED' ||
      embeddingError?.code === 'EMBEDDING_TIMEOUT' ||
      embeddingError?.code === 'EMBEDDING_UNAVAILABLE';

    if (!canFallback) {
      throw embeddingError;
    }

    let fallbackPool = keywordMatches.map((item) => ({
      ...item,
      semanticScore: 0,
      score: Number((item.keywordScore || 0).toFixed(4)),
    }));

    // For broad overview/summary questions where keyword extraction finds nothing, sample diverse early chunks
    const isBroadQuery = /\b(summarize|summary|overview|about|describe|explain)\b/i.test(String(query || ''));
    if (fallbackPool.length === 0 && isBroadQuery) {
      const seenUrls = new Set();
      for (const c of chunks) {
        const urlKey = (c.metadata?.pageUrl || '').toLowerCase();
        if (urlKey && seenUrls.has(urlKey)) continue;
        if (urlKey) seenUrls.add(urlKey);
        fallbackPool.push({
          chunkId: c._id,
          chunkNumber: c.chunkNumber,
          content: c.content,
          pageUrl: c.metadata?.pageUrl || '',
          title: c.metadata?.title || '',
          semanticScore: 0,
          keywordScore: 0,
          score: 0.1,
        });
        if (fallbackPool.length >= limit) break;
      }
    }

    if (fallbackPool.length === 0) {
      throw createEmbeddingError(
        'Semantic search is temporarily unavailable because the Gemini embedding quota has been reached, and no matching keywords were found for your question. Please try more specific keywords from the website or retry later.',
        429,
        'EMBEDDING_QUOTA_NO_KEYWORD_MATCH'
      );
    }

    const matches = fuseAndRerankResults([], fallbackPool, {
      topK: limit,
      maxPerPage: preferDiversity ? 2 : 3,
      preferDiversity,
    });

    return {
      embeddingModel: embedConfig.model,
      totalSearched: chunks.length,
      retrievalMode: 'keyword_fallback',
      embeddingFallbackReason:
        'Gemini embedding quota temporarily reached; results were retrieved using keyword search over existing indexed content.',
      matches,
    };
  }

  const { embeddings, model } = queryEmbeddingResult;
  const queryVector = embeddings[0];

  const semanticRanked = chunks
    .map((chunk) => {
      const semantic = cosineSimilarity(queryVector, chunk.embedding);
      const boost = computeLexicalBoost(chunk.content, lexicalTerms);
      return {
        chunkId: chunk._id,
        chunkNumber: chunk.chunkNumber,
        content: chunk.content,
        pageUrl: chunk.metadata?.pageUrl || '',
        title: chunk.metadata?.title || '',
        semanticScore: Number(semantic.toFixed(4)),
        score: Number((semantic + boost).toFixed(4)),
      };
    })
    .filter((item) => item.score >= threshold)
    .sort((a, b) => b.score - a.score)
    .slice(0, candidateLimit);

  const matches = fuseAndRerankResults(semanticRanked, keywordMatches, {
    topK: limit,
    maxPerPage: preferDiversity ? 2 : 3,
    preferDiversity,
  });

  return {
    embeddingModel: model,
    totalSearched: chunks.length,
    retrievalMode: keywordMatches.length > 0 ? 'hybrid_rrf' : 'semantic',
    matches,
  };
};

const scoreRecordCompleteness = (rec) =>
  (rec.priceNumeric != null ? 2 : 0) +
  (rec.ratingNumeric != null ? 2 : 0) +
  (rec.category ? 1 : 0) +
  (rec.description ? 1 : 0) +
  (rec.availability ? 1 : 0);

/**
 * Deduplicate structured records using stable product identity (SKU or normalized sourceUrl)
 * instead of raw title alone, so genuinely different products sharing a title are NOT merged.
 * When two entries share the same identity (e.g. listing card + detail page), keeps the
 * most complete record deterministically.
 */
const dedupeStructuredByTitle = (records = []) => {
  const byIdentity = new Map();
  const order = [];

  for (const r of records) {
    const key = r.identityKey || computeRecordIdentityKey(r, r.sourceUrl || '');
    if (!key) continue;

    const existing = byIdentity.get(key);
    if (!existing) {
      byIdentity.set(key, r);
      order.push(key);
    } else if (scoreRecordCompleteness(r) > scoreRecordCompleteness(existing)) {
      byIdentity.set(key, r);
    }
  }

  return order.map((key) => byIdentity.get(key));
};

const formatRecordLine = (item, idx, { namesOnly = false } = {}) => {
  if (namesOnly) {
    return `${idx + 1}. **${item.title}**`;
  }
  const details = [];
  if (item.priceText || item.priceNumeric != null) {
    details.push(item.priceText || `${item.currency} ${item.priceNumeric}`.trim());
  }
  if (item.ratingNumeric != null) {
    details.push(`Rating: ${item.ratingNumeric}/${item.ratingMax || 5}`);
  }
  if (item.category) details.push(`Category: ${item.category}`);
  if (item.availability) details.push(item.availability);
  return `${idx + 1}. **${item.title}**${details.length ? ` — ${details.join(' · ')}` : ''}`;
};

const parseRequestedTopN = (question, fallback = 5) => {
  const q = String(question || '');
  if (/\ball\s+(?:the\s+)?(?:[a-z\s]+?\s+)?(?:products?|books?|items?)\b/i.test(q) && !/\b(?:top|first)\s+\d+\b/i.test(q)) {
    return null; // Explicit "all" request -> no arbitrary cap
  }
  const m = q.match(
    /\b(?:top|first|cheapest|priciest|best|highest[\s-]?rated|lowest[\s-]?rated|show(?:\s+me)?|give(?:\s+me)?|list)\s+(?:the\s+)?(\d{1,3})\b|\b(\d{1,3})\s+(?:[a-z]+\s+){0,2}(?:products?|books?|items?)\b/i
  );
  const num = Number(m?.[1] || m?.[2]);
  return Number.isFinite(num) && num >= 1 ? Math.min(num, 100) : fallback;
};

/**
 * Dynamically extract ALL structured query constraints (categories, quantity, price bounds,
 * sort intent, requested fields) from any website's available categories — zero hardcoding.
 */
const parseStructuredQueryConstraints = (question, availableCategories = []) => {
  const q = String(question || '').trim();
  const qLower = q.toLowerCase();

  // Sort categories longest-first so "Science Fiction" matches before "Fiction"
  const sortedCats = [...availableCategories]
    .filter((c) => typeof c === 'string' && c.trim().length >= 2)
    .sort((a, b) => b.length - a.length);

  const matchedCategories = [];
  let remainingText = qLower;
  for (const cat of sortedCats) {
    const re = new RegExp(`\\b${escapeRegex(cat.toLowerCase())}\\b`, 'i');
    if (re.test(remainingText)) {
      const idx = remainingText.search(re);
      matchedCategories.push({ name: cat, index: idx });
      remainingText = remainingText.replace(re, ' '.repeat(cat.length));
    }
  }
  matchedCategories.sort((a, b) => a.index - b.index);

  // Price filter extraction
  let priceBound = null;
  const underMatch = q.match(/\b(?:under|below|less\s+than|max(?:imum)?|up\s+to)\s*[£$€]?\s*(\d+(?:\.\d{1,2})?)/i);
  const overMatch = q.match(/\b(?:above|over|more\s+than|min(?:imum)?|at\s+least)\s*[£$€]?\s*(\d+(?:\.\d{1,2})?)/i);
  if (underMatch) priceBound = { op: '$lte', value: Number(underMatch[1]), label: `under ${underMatch[0].match(/[£$€]/)?.[0] || ''}${underMatch[1]}` };
  else if (overMatch) priceBound = { op: '$gte', value: Number(overMatch[1]), label: `over ${overMatch[0].match(/[£$€]/)?.[0] || ''}${overMatch[1]}` };

  // Requested fields: names-only when user specifically asks for names/titles without price/rating
  const namesOnly =
    /\b(?:names?|titles?)\b/i.test(q) &&
    !/\b(?:price|prices|cost|rating|ratings|stock|availability|description|details|compare)\b/i.test(q);

  // Sort intent: follow user's actual intent instead of assuming rating->price everywhere
  let sortMode = 'default';
  let sortObj = { createdAt: 1 };
  let sortDescription = 'indexed order';

  if (/\b(?:cheapest|lowest\s+price|least\s+expensive)\b/i.test(q)) {
    sortMode = 'price_asc';
    sortObj = { priceNumeric: 1, title: 1 };
    sortDescription = 'lowest price first';
  } else if (/\b(?:most\s+expensive|highest\s+price|priciest)\b/i.test(q)) {
    sortMode = 'price_desc';
    sortObj = { priceNumeric: -1, title: 1 };
    sortDescription = 'highest price first';
  } else if (/\b(?:highest[\s-]?rated|best[\s-]?rated|top[\s-]?rated|highest\s+rating|5[\s-]?star)\b/i.test(q)) {
    sortMode = 'rating_desc';
    sortObj = { ratingNumeric: -1, priceNumeric: 1 };
    sortDescription = 'highest rating first, then lowest price';
  } else if (/\b(?:lowest[\s-]?rated|worst[\s-]?rated)\b/i.test(q)) {
    sortMode = 'rating_asc';
    sortObj = { ratingNumeric: 1, priceNumeric: 1 };
    sortDescription = 'lowest rating first';
  } else if (/\b(?:best|top\s+\d+)\b/i.test(q)) {
    sortMode = 'rating_desc';
    sortObj = { ratingNumeric: -1, priceNumeric: 1 };
    sortDescription = 'highest rating first, then lowest price';
  }

  return {
    categories: matchedCategories.map((c) => c.name),
    priceBound,
    namesOnly,
    sortMode,
    sortObj,
    sortDescription,
    limit: parseRequestedTopN(q, 5),
  };
};

/**
 * Deterministic MongoDB structured retrieval for website-wide questions:
 * category-filtered queries, counting, cheapest/most expensive, highest/lowest rating,
 * subjective "best" (with explicit criteria), top-N lists, price filters, names-only,
 * and cross-category comparisons (including comparing two specific categories).
 */
const executeStructuredRetrieval = async (websiteId, question) => {
  const q = String(question || '').trim();
  const qLower = q.toLowerCase();

  let totalStructured = await StructuredRecord.countDocuments({ website: websiteId });
  if (totalStructured === 0) {
    const pagesCount = await ExtractedPage.countDocuments({ website: websiteId });
    if (pagesCount > 0) {
      const site = await Website.findById(websiteId);
      if (site) {
        totalStructured = await backfillStructuredRecordsForWebsite(site);
      }
    }
  }
  if (totalStructured === 0) return null;

  const availableCategories = await StructuredRecord.distinct('category', {
    website: websiteId,
    recordType: 'product',
    category: { $ne: '' },
  });
  const parsed = parseStructuredQueryConstraints(q, availableCategories);

  const isCountQuery = /\bhow\s+many\s+(products?|books?|items?|articles?|posts?|pages?|records?)\b/i.test(q);
  const isCompareQuery = /\bcompare\b/i.test(q);
  const isCrossCategoryCompare = isCompareQuery && (/\bcategor(y|ies)\b/i.test(q) || parsed.categories.length >= 2);
  const isBestQuery =
    /\bwhich\s+(?:book|product|item|option)\s+is\s+(?:the\s+)?best\b|\bbest\s+(?:book|product|item|option)\b|\bwhat\s+is\s+the\s+best\b/i.test(q);
  const isCategoryFilteredProductQuery =
    parsed.categories.length === 1 &&
    (/\b(?:products?|books?|items?|top|show|give|list|cheapest|expensive|rated|under|below|above|over|all|names?)\b/i.test(q));
  const isTopNQuery = /\btop\s+\d+\b|\bshow\s+(?:the\s+)?top\b|\blist\s+(?:the\s+)?top\b/i.test(q);
  const isPriceQuery = Boolean(parsed.priceBound) || /\b(cheapest|lowest\s+price|least\s+expensive|most\s+expensive|highest\s+price|priciest)\b/i.test(q);
  const isRatingQuery = /\b(highest[\s-]?rated|best[\s-]?rated|top[\s-]?rated|highest\s+rating|lowest[\s-]?rated|worst[\s-]?rated|5[\s-]?star)\b/i.test(q);
  const isCategoryListOnly = /\bcategor(y|ies)\b/i.test(q) && parsed.categories.length === 0 && !isCompareQuery;

  // 1. Counting query (respects optional category filter!)
  if (isCountQuery) {
    const productFilter = { website: websiteId, recordType: 'product' };
    if (parsed.categories.length === 1) {
      productFilter.category = new RegExp(`^${escapeRegex(parsed.categories[0])}$`, 'i');
    }
    const [pagesCount, allProducts, articlesCount, docsCount] = await Promise.all([
      ExtractedPage.countDocuments({ website: websiteId }),
      StructuredRecord.find(productFilter).select('title availability priceNumeric ratingNumeric sourceUrl identityKey category'),
      StructuredRecord.countDocuments({ website: websiteId, recordType: 'article' }),
      StructuredRecord.countDocuments({ website: websiteId, recordType: 'doc_section' }),
    ]);
    const uniqueProducts = dedupeStructuredByTitle(allProducts);
    const inStockCount = uniqueProducts.filter((p) => /in\s*stock/i.test(p.availability || '')).length;
    const distinctSources = buildCleanSources(uniqueProducts.slice(0, 3).map((p) => ({ title: p.title, pageUrl: p.sourceUrl })));

    const sourcePages = distinctSources.length > 0
      ? distinctSources
      : (await ExtractedPage.find({ website: websiteId }).sort({ depth: 1 }).limit(3).select('title url'))
          .map((p) => ({ title: p.title || p.url, pageUrl: p.url }));

    let answer;
    if (/\bpages?\b/i.test(qLower)) {
      answer = `There are **${pagesCount}** indexed pages on this website (with **${uniqueProducts.length}** unique products and **${totalStructured}** structured records extracted).`;
    } else if (/\barticles?|posts?\b/i.test(qLower)) {
      answer = `There are **${articlesCount}** indexed articles across **${pagesCount}** pages on this website.`;
    } else if (uniqueProducts.length === 0) {
      answer = parsed.categories.length === 1
        ? `I couldn't find any products in the **${parsed.categories[0]}** category on the selected website.`
        : `I couldn't find product availability counts on the selected website. There are **${pagesCount}** indexed pages available.`;
    } else {
      const scopeLabel = parsed.categories.length === 1 ? ` in the **${parsed.categories[0]}** category` : '';
      answer =
        `There are **${uniqueProducts.length}** unique products indexed${scopeLabel} across **${pagesCount}** pages on this website` +
        (inStockCount > 0 ? ` (**${inStockCount}** listed as in stock).` : '.');
    }

    return {
      mode: 'structured_count',
      context: `Indexed website counts from MongoDB:\n- Total indexed pages: ${pagesCount}\n- Unique products: ${uniqueProducts.length}\n- In-stock products: ${inStockCount}\n- Structured articles: ${articlesCount}\n- Documentation sections: ${docsCount}`,
      sources: sourcePages,
      directAnswer: answer,
    };
  }

  // 2. Compare two specific categories OR compare across distinct categories
  if (isCrossCategoryCompare) {
    if (parsed.categories.length >= 2) {
      const limitPerCat = parseRequestedTopN(q, 3) || 3;
      const sections = [];
      const allSources = [];

      for (const catName of parsed.categories.slice(0, 3)) {
        const items = dedupeStructuredByTitle(
          await StructuredRecord.find({
            website: websiteId,
            recordType: 'product',
            category: new RegExp(`^${escapeRegex(catName)}$`, 'i'),
          }).sort(parsed.sortObj)
        ).slice(0, limitPerCat);

        if (items.length === 0) {
          sections.push(`### ${catName}\n\nNo indexed products found in the **${catName}** category.`);
        } else {
          const fewerNote =
            items.length < limitPerCat
              ? `\n\n*Only **${items.length}** matching product(s) were found in **${catName}** (fewer than the requested **${limitPerCat}**).*`
              : '';
          const rows = items.map(
            (item) =>
              `| ${item.title} | ${item.priceText || 'N/A'} | ${item.ratingNumeric != null ? `${item.ratingNumeric}/${item.ratingMax || 5}` : 'N/A'} | ${item.availability || 'N/A'} |`
          );
          sections.push(
            `### ${catName} (Top ${items.length})\n\n| Product | Price | Rating | Availability |\n| --- | --- | --- | --- |\n${rows.join('\n')}${fewerNote}`
          );
          allSources.push(...items.map((i) => ({ title: i.title, pageUrl: i.sourceUrl })));
        }
      }

      return {
        mode: 'structured_cross_category_compare',
        context: sections.join('\n\n'),
        sources: buildCleanSources(allSources),
        directAnswer: `### Comparison: ${parsed.categories.slice(0, 3).join(' vs ')}\n\n${sections.join('\n\n')}`,
      };
    }

    const allProducts = dedupeStructuredByTitle(
      await StructuredRecord.find({ website: websiteId, recordType: 'product' }).sort({ ratingNumeric: -1, priceNumeric: 1 })
    );
    const byCat = new Map();
    for (const item of allProducts) {
      const cat = item.category || 'Uncategorized';
      if (!byCat.has(cat)) byCat.set(cat, item);
    }
    const distinctCats = [...byCat.entries()].filter(([c]) => c !== 'Uncategorized');
    const chosen = (distinctCats.length >= 2 ? distinctCats : [...byCat.entries()]).slice(0, 6);
    if (chosen.length === 0) return null;

    const tableRows = chosen.map(
      ([cat, item]) =>
        `| ${cat} | ${item.title} | ${item.priceText || 'N/A'} | ${item.ratingNumeric != null ? `${item.ratingNumeric}/${item.ratingMax || 5}` : 'N/A'} | ${item.availability || 'N/A'} |`
    );

    return {
      mode: 'structured_cross_category_compare',
      context: `Cross-category comparison:\n${chosen.map(([c, i]) => `- [${c}] ${i.title} | Price: ${i.priceText || 'N/A'} | Rating: ${i.ratingNumeric ?? 'N/A'}`).join('\n')}`,
      sources: buildCleanSources(chosen.map(([, i]) => ({ title: i.title, pageUrl: i.sourceUrl }))),
      directAnswer:
        `### Product Comparison Across Categories\n\n` +
        `| Category | Product | Price | Rating | Availability |\n` +
        `| --- | --- | --- | --- | --- |\n` +
        `${tableRows.join('\n')}`,
    };
  }

  // 3. Category-filtered product queries (filter FIRST, THEN sort by actual intent, THEN limit!)
  if (isCategoryFilteredProductQuery || isTopNQuery || isPriceQuery || isRatingQuery || isBestQuery) {
    const filter = { website: websiteId, recordType: 'product' };

    // Apply category filter BEFORE ranking, sorting, or limiting
    if (parsed.categories.length === 1) {
      filter.category = new RegExp(`^${escapeRegex(parsed.categories[0])}$`, 'i');
    }

    // Apply price bound filter BEFORE ranking/limiting
    if (parsed.priceBound) {
      filter.priceNumeric = { [parsed.priceBound.op]: parsed.priceBound.value };
    } else if (parsed.sortMode === 'price_asc' || parsed.sortMode === 'price_desc') {
      filter.priceNumeric = { $ne: null };
    }

    if (parsed.sortMode === 'rating_desc' || parsed.sortMode === 'rating_asc') {
      filter.ratingNumeric = { $ne: null };
    }

    let matched = dedupeStructuredByTitle(
      await StructuredRecord.find(filter).sort(parsed.sortObj)
    );

    // If user asked for a category + best/top with no ratings stored in that category, fall back cleanly inside the SAME category ONLY (never other categories!)
    if (matched.length === 0 && (parsed.sortMode === 'rating_desc' || parsed.sortMode === 'rating_asc') && parsed.categories.length === 1) {
      const sameCatFilter = { website: websiteId, recordType: 'product', category: filter.category };
      if (parsed.priceBound) sameCatFilter.priceNumeric = filter.priceNumeric;
      matched = dedupeStructuredByTitle(
        await StructuredRecord.find(sameCatFilter).sort({ priceNumeric: 1, title: 1 })
      );
    }

    const scopeParts = [];
    if (parsed.categories.length === 1) scopeParts.push(`in the **${parsed.categories[0]}** category`);
    if (parsed.priceBound) scopeParts.push(`priced **${parsed.priceBound.label}**`);
    const scopeText = scopeParts.length > 0 ? ` ${scopeParts.join(' ')}` : '';

    // Never fill missing results from unrelated categories!
    if (matched.length === 0) {
      if (parsed.categories.length === 1 || parsed.priceBound) {
        return {
          mode: 'structured_filtered_empty',
          context: `No matching products found${scopeText}.`,
          sources: [],
          directAnswer: `I couldn't find any products${scopeText} on the selected website.`,
        };
      }
      return null;
    }

    const requestedN = parsed.limit;
    const sliced = requestedN != null ? matched.slice(0, requestedN) : matched;
    const fewerNote =
      requestedN != null && sliced.length < requestedN
        ? `\n\n*Note: Only **${sliced.length}** matching product(s) were found${scopeText} (fewer than the requested **${requestedN}**). Results from unrelated categories were not included.*`
        : '';

    const formattedList = sliced
      .map((item, idx) => formatRecordLine(item, idx, { namesOnly: parsed.namesOnly }))
      .join('\n');

    const mode = isBestQuery
      ? 'structured_best_recommendation'
      : parsed.categories.length === 1
        ? 'structured_category_filter'
        : isPriceQuery
          ? 'structured_price'
          : isRatingQuery
            ? 'structured_rating'
            : 'structured_top_n';

    let header;
    if (isBestQuery) {
      const topPick = sliced[0];
      header =
        `Because **"best"** is subjective, here is the top recommendation based on **${parsed.sortDescription}** across **${matched.length}** matching product(s)${scopeText}:\n\n` +
        `🏆 ${formatRecordLine(topPick, 0, { namesOnly: parsed.namesOnly }).replace(/^1\.\s+/, '')}\n\n` +
        `**Top contenders:**`;
    } else if (parsed.namesOnly) {
      const label = requestedN == null ? 'all' : `${sliced.length}`;
      header = `Here are the names of **${label}** product(s)${scopeText}:`;
    } else if (parsed.sortMode === 'default') {
      header = `Here are **${sliced.length}** product(s)${scopeText}:`;
    } else {
      header = `Here are **${sliced.length}** product(s)${scopeText} (${parsed.sortDescription}):`;
    }

    return {
      mode,
      context: `Filtered structured products${scopeText} (${parsed.sortDescription}):\n${sliced.map((i, idx) => formatRecordLine(i, idx)).join('\n')}`,
      sources: buildCleanSources(sliced.map((i) => ({ title: i.title, pageUrl: i.sourceUrl }))),
      directAnswer: `${header}\n\n${formattedList}${fewerNote}`,
    };
  }

  if (isCategoryListOnly && availableCategories.length > 0) {
    return {
      mode: 'structured_categories',
      context: `Available structured categories (${availableCategories.length}): ${availableCategories.join(', ')}`,
      sources: [],
      directAnswer: null,
    };
  }

  return null;
};

/**
 * Complete intelligent RAG workflow:
 * 1. Deterministic structured MongoDB retrieval for count/price/rating/filtering.
 * 2. Legacy structured formatter fallback (preserves existing tested catalog behavior).
 * 3. Hybrid RRF retrieval (semantic + keyword) with multi-page diversity + Gemini API generation.
 */
const askWebsiteWithRag = async (
  website,
  question,
  { topK = 8, temperature, maxTokens, preferDiversity = true, provider, model } = {}
) => {
  const trimmedQuestion = question.trim();
  const llmConfig = getLlmConfig();
  const resolvedProvider = provider ? String(provider).trim().toLowerCase() : llmConfig.provider;
  const resolvedModel = model
    ? String(model).trim()
    : resolvedProvider === 'ollama'
      ? llmConfig.ollamaModel
      : llmConfig.model;
  const configOverride = {
    ...(provider ? { provider: resolvedProvider } : {}),
    ...(model ? { model: resolvedModel } : {}),
  };

  const totalChunks = await TextChunk.countDocuments({ website: website._id });
  if (totalChunks === 0) {
    throw createEmbeddingError(
      'No processed content found for this website yet. Please wait for processing to complete.',
      400,
      'NO_EMBEDDED_CHUNKS'
    );
  }

  // 1. Check MongoDB structured records first (works for any website with JSON-LD/semantic/table records)
  const structuredDb = await executeStructuredRetrieval(website._id, trimmedQuestion);
  if (structuredDb && structuredDb.directAnswer) {
    return {
      question: trimmedQuestion,
      answer: structuredDb.directAnswer,
      provider: 'webmind-structured-rag',
      model: llmConfig.model,
      embeddingModel: getEmbeddingConfig().model,
      retrievalMode: structuredDb.mode,
      usage: null,
      sources: structuredDb.sources,
    };
  }

  // 2. Deterministic catalog/metadata/policy/safety guards
  const allSiteChunks = await TextChunk.find({ website: website._id }).sort({ chunkNumber: 1 }).limit(120);
  const structured = tryStructuredRagAnswer({
    website,
    chunks: allSiteChunks,
    question: trimmedQuestion,
  });

  if (structured) {
    return {
      question: trimmedQuestion,
      answer: structured.answer,
      provider: 'webmind-rag',
      model: llmConfig.model,
      embeddingModel: getEmbeddingConfig().model,
      retrievalMode: 'structured_formatter',
      usage: null,
      sources: structured.sources,
    };
  }

  // 3. Hybrid RRF (semantic + MongoDB keyword) retrieval + multi-page diversity
  const isSummaryQuery = /\b(summarize|summary|overview|what is this website about|about this website)\b/i.test(trimmedQuestion);
  const resolvedTopK = isSummaryQuery ? Math.max(topK, 10) : topK;

  const searchResult = await searchSimilarChunks(website._id, trimmedQuestion, {
    topK: resolvedTopK,
    preferDiversity: preferDiversity || isSummaryQuery,
  });

  const matches = Array.isArray(searchResult.matches) ? searchResult.matches : [];
  if (matches.length === 0 && !structuredDb?.context) {
    return {
      question: trimmedQuestion,
      answer: FRIENDLY_NO_INFO_MESSAGE,
      provider: llmConfig.provider,
      model: llmConfig.model,
      embeddingModel: searchResult.embeddingModel,
      retrievalMode: searchResult.retrievalMode,
      usage: null,
      sources: [],
    };
  }

  const chunkContext = matches
    .map((m) => `[Chunk #${m.chunkNumber}${m.title ? ` | ${m.title}` : ''}${m.pageUrl ? ` | ${m.pageUrl}` : ''}]\n${m.content}`)
    .join('\n\n---\n\n');

  const combinedContext = structuredDb?.context
    ? `${structuredDb.context}\n\n---\n\n${chunkContext}`
    : chunkContext;

  const messages = buildWebsiteQaMessages({
    question: trimmedQuestion,
    websiteTitle: website.title || '',
    websiteUrl: website.url || '',
    context: combinedContext,
    provider: resolvedProvider,
  });

  const llmResult = await generateChatCompletion({
    messages,
    temperature,
    maxTokens,
    configOverride,
  });

  const replyLower = String(llmResult.reply || '').toLowerCase();
  const isNoInfo =
    replyLower.includes("couldn't find this information") ||
    replyLower.includes('could not find this information') ||
    replyLower.includes('do not have enough information') ||
    replyLower.includes("don't have enough information");

  return {
    question: trimmedQuestion,
    answer: isNoInfo ? FRIENDLY_NO_INFO_MESSAGE : llmResult.reply,
    provider: llmResult.provider,
    model: llmResult.model,
    embeddingModel: searchResult.embeddingModel,
    retrievalMode: searchResult.retrievalMode,
    ...(searchResult.embeddingFallbackReason ? { notice: searchResult.embeddingFallbackReason } : {}),
    usage: llmResult.usage,
    sources: isNoInfo ? [] : buildCleanSources(matches),
  };
};

module.exports = {
  getEmbeddingConfig,
  generateEmbeddings,
  cosineSimilarity,
  embedWebsiteChunks,
  keywordSearchChunks,
  fuseAndRerankResults,
  searchSimilarChunks,
  executeStructuredRetrieval,
  askWebsiteWithRag,
};
