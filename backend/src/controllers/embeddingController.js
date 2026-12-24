const mongoose = require('mongoose');
const Website = require('../models/Website');
const TextChunk = require('../models/TextChunk');
const {
  embedWebsiteChunks,
  searchSimilarChunks,
  askWebsiteWithRag,
  getEmbeddingConfig,
} = require('../services/embeddingService');

/**
 * Validate website ID, existence, and ownership.
 * Sends the HTTP error response directly and returns null if invalid.
 */
const findOwnedWebsite = async (id, userId, res) => {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    res.status(400).json({ success: false, message: 'Invalid website ID format' });
    return null;
  }

  const website = await Website.findById(id);
  if (!website) {
    res.status(404).json({ success: false, message: 'Website not found' });
    return null;
  }

  if (website.user.toString() !== userId.toString()) {
    res.status(403).json({
      success: false,
      message: 'Access denied. You do not have permission to access this website.',
    });
    return null;
  }

  return website;
};

/**
 * Generate and store real embeddings for a website's text chunks.
 * POST /api/websites/:id/embed (Private)
 */
const embedWebsite = async (req, res, next) => {
  try {
    const website = await findOwnedWebsite(req.params.id, req.user._id, res);
    if (!website) return;

    const force = Boolean(req.body?.force);
    const result = await embedWebsiteChunks(website._id, { force });

    return res.status(200).json({
      success: true,
      message: 'Website chunk embeddings generated successfully',
      websiteId: website._id,
      ...result,
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * Get embedding status summary for a website's chunks.
 * GET /api/websites/:id/embeddings (Private)
 */
const getWebsiteEmbeddingStatus = async (req, res, next) => {
  try {
    const website = await findOwnedWebsite(req.params.id, req.user._id, res);
    if (!website) return;

    const [total, completed, pending, failed, sample] = await Promise.all([
      TextChunk.countDocuments({ website: website._id }),
      TextChunk.countDocuments({ website: website._id, embeddingStatus: 'completed' }),
      TextChunk.countDocuments({ website: website._id, embeddingStatus: 'pending' }),
      TextChunk.countDocuments({ website: website._id, embeddingStatus: 'failed' }),
      TextChunk.findOne({ website: website._id, embeddingStatus: 'completed' }).select(
        'embeddingModel embeddingDimensions embeddedAt'
      ),
    ]);

    return res.status(200).json({
      success: true,
      websiteId: website._id,
      configuredModel: getEmbeddingConfig().model,
      counts: { total, completed, pending, failed },
      activeEmbedding: sample
        ? {
            model: sample.embeddingModel,
            dimensions: sample.embeddingDimensions,
            embeddedAt: sample.embeddedAt,
          }
        : null,
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * Perform semantic similarity search over a website's embedded chunks.
 * POST /api/websites/:id/search (Private)
 */
const searchWebsiteChunks = async (req, res, next) => {
  try {
    const website = await findOwnedWebsite(req.params.id, req.user._id, res);
    if (!website) return;

    const { query, topK, minScore } = req.body || {};
    if (typeof query !== 'string' || !query.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Query is required and must be a non-empty string',
      });
    }

    const result = await searchSimilarChunks(website._id, query.trim(), { topK, minScore });

    return res.status(200).json({
      success: true,
      websiteId: website._id,
      query: query.trim(),
      ...result,
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * Complete RAG endpoint: retrieve relevant chunks + generate answer via Ollama.
 * POST /api/websites/:id/ask (Private)
 */
const askWebsite = async (req, res, next) => {
  try {
    const website = await findOwnedWebsite(req.params.id, req.user._id, res);
    if (!website) return;

    const { question, topK, temperature, maxTokens } = req.body || {};
    if (typeof question !== 'string' || !question.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Question is required and must be a non-empty string',
      });
    }

    const result = await askWebsiteWithRag(website, question, {
      topK,
      temperature,
      maxTokens,
    });

    return res.status(200).json({
      success: true,
      websiteId: website._id,
      ...result,
    });
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  embedWebsite,
  getWebsiteEmbeddingStatus,
  searchWebsiteChunks,
  askWebsite,
};
