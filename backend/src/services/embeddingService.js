const axios = require('axios');
const TextChunk = require('../models/TextChunk');
const { buildWebsiteQaMessages, generateChatCompletion } = require('./llmService');

const DEFAULT_EMBEDDING_MODEL = 'nomic-embed-text';
const DEFAULT_EMBEDDING_TIMEOUT_MS = 60000;
const EMBED_BATCH_SIZE = 10;

const getEmbeddingConfig = () => {
  const model = (process.env.EMBEDDING_MODEL || DEFAULT_EMBEDDING_MODEL).trim();
  const ollamaBaseUrl = (process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434')
    .trim()
    .replace(/\/+$/, '');
  const timeoutMs = Number(process.env.EMBEDDING_TIMEOUT_MS) || DEFAULT_EMBEDDING_TIMEOUT_MS;

  return { model, ollamaBaseUrl, timeoutMs };
};

const createEmbeddingError = (message, statusCode, code) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
};

/**
 * Generate real vector embeddings using Ollama's /api/embed endpoint.
 * Accepts a single string or an array of strings.
 */
const generateEmbeddings = async (input) => {
  const config = getEmbeddingConfig();
  const isSingle = typeof input === 'string';
  const texts = isSingle ? [input] : input;

  if (!Array.isArray(texts) || texts.length === 0 || texts.some((t) => typeof t !== 'string' || !t.trim())) {
    throw createEmbeddingError('Non-empty text input is required for embedding generation', 400, 'INVALID_EMBED_INPUT');
  }

  try {
    const response = await axios.post(
      `${config.ollamaBaseUrl}/api/embed`,
      {
        model: config.model,
        input: texts,
      },
      {
        timeout: config.timeoutMs,
        headers: { 'Content-Type': 'application/json' },
      }
    );

    const embeddings = response.data?.embeddings;
    if (!Array.isArray(embeddings) || embeddings.length !== texts.length) {
      throw createEmbeddingError('Ollama returned malformed embeddings', 502, 'EMBEDDING_INVALID_RESPONSE');
    }

    return {
      model: response.data?.model || config.model,
      embeddings,
    };
  } catch (error) {
    if (error.statusCode && error.code) {
      throw error;
    }
    if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
      throw createEmbeddingError(`Embedding request timed out after ${config.timeoutMs}ms`, 504, 'EMBEDDING_TIMEOUT');
    }
    if (error.code === 'ECONNREFUSED' || error.code === 'ENOTFOUND' || error.code === 'EAI_AGAIN') {
      throw createEmbeddingError(
        `Ollama service is unavailable at ${config.ollamaBaseUrl}`,
        503,
        'EMBEDDING_UNAVAILABLE'
      );
    }
    const upstreamMsg = error.response?.data?.error || error.message || 'Embedding generation failed';
    throw createEmbeddingError(`Embedding service error: ${upstreamMsg}`, 502, 'EMBEDDING_API_ERROR');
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
 * Generate and store embeddings in MongoDB for a website's text chunks.
 */
const embedWebsiteChunks = async (websiteId, { force = false } = {}) => {
  const totalChunks = await TextChunk.countDocuments({ website: websiteId });
  if (totalChunks === 0) {
    throw createEmbeddingError(
      'No processed text chunks found for this website. Run processing first.',
      400,
      'NO_CHUNKS_FOUND'
    );
  }

  const filter = force
    ? { website: websiteId }
    : { website: websiteId, embeddingStatus: { $in: ['pending', 'failed'] } };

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
    } catch (error) {
      await TextChunk.updateMany(
        { _id: { $in: batch.map((c) => c._id) } },
        { $set: { embeddingStatus: 'failed', embeddingError: error.message } }
      );
      throw error;
    }
  }

  const completedTotal = await TextChunk.countDocuments({ website: websiteId, embeddingStatus: 'completed' });

  return {
    totalChunks,
    newlyEmbedded: embeddedCount,
    completedTotal,
    model: modelUsed,
    dimensions,
  };
};

/**
 * Retrieve the top-K most relevant chunks for a query using cosine similarity.
 */
const searchSimilarChunks = async (websiteId, query, { topK = 4, minScore = 0 } = {}) => {
  const { embeddings, model } = await generateEmbeddings(query);
  const queryVector = embeddings[0];

  const chunks = await TextChunk.find({
    website: websiteId,
    embeddingStatus: 'completed',
  })
    .select('+embedding')
    .sort({ chunkNumber: 1 });

  if (chunks.length === 0) {
    throw createEmbeddingError(
      'No embedded chunks found for this website. Generate embeddings first.',
      400,
      'NO_EMBEDDED_CHUNKS'
    );
  }

  const limit = Math.min(Math.max(Number(topK) || 4, 1), 20);
  const threshold = Number(minScore) || 0;

  const scored = chunks
    .map((chunk) => ({
      chunkId: chunk._id,
      chunkNumber: chunk.chunkNumber,
      content: chunk.content,
      pageUrl: chunk.metadata?.pageUrl || '',
      title: chunk.metadata?.title || '',
      score: Number(cosineSimilarity(queryVector, chunk.embedding).toFixed(4)),
    }))
    .filter((item) => item.score >= threshold)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  return {
    embeddingModel: model,
    totalSearched: chunks.length,
    matches: scored,
  };
};

/**
 * Complete RAG workflow: embed query -> similarity search -> build grounded prompt -> Ollama chat answer.
 */
const askWebsiteWithRag = async (website, question, { topK = 4, temperature, maxTokens } = {}) => {
  const searchResult = await searchSimilarChunks(website._id, question, { topK });

  const context = searchResult.matches
    .map((m) => `[Chunk ${m.chunkNumber}${m.title ? ` - ${m.title}` : ''}]\n${m.content}`)
    .join('\n\n');

  const messages = buildWebsiteQaMessages({
    question,
    websiteTitle: website.title || '',
    websiteUrl: website.url || '',
    context,
  });

  const llmResult = await generateChatCompletion({
    messages,
    temperature,
    maxTokens,
  });

  return {
    question: question.trim(),
    answer: llmResult.reply,
    provider: llmResult.provider,
    model: llmResult.model,
    embeddingModel: searchResult.embeddingModel,
    usage: llmResult.usage,
    sources: searchResult.matches.map((m) => ({
      chunkId: m.chunkId,
      chunkNumber: m.chunkNumber,
      pageUrl: m.pageUrl,
      title: m.title,
      score: m.score,
      excerpt: m.content.length > 200 ? `${m.content.slice(0, 200)}...` : m.content,
    })),
  };
};

module.exports = {
  getEmbeddingConfig,
  generateEmbeddings,
  cosineSimilarity,
  embedWebsiteChunks,
  searchSimilarChunks,
  askWebsiteWithRag,
};
