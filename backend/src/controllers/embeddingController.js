const mongoose = require('mongoose');
const Website = require('../models/Website');
const TextChunk = require('../models/TextChunk');
const {
  embedWebsiteChunks,
  searchSimilarChunks,
  getEmbeddingConfig,
} = require('../services/embeddingService');
const { runAgentWorkflow } = require('../agents/workflowGraph');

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

    if (query.trim().length > 1000) {
      return res.status(400).json({
        success: false,
        message: 'Query cannot exceed 1000 characters',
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
 * Complete RAG endpoint: ALWAYS executes through the mandatory LangGraph multi-agent workflow.
 * POST /api/websites/:id/ask (Private)
 */
const askWebsite = async (req, res, next) => {
  try {
    const website = await findOwnedWebsite(req.params.id, req.user._id, res);
    if (!website) return;

    const { question, topK, temperature, maxTokens, provider, model } = req.body || {};
    if (typeof question !== 'string' || !question.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Question is required and must be a non-empty string',
      });
    }

    if (question.trim().length > 1000) {
      return res.status(400).json({
        success: false,
        message: 'Question cannot exceed 1000 characters',
      });
    }

    if (provider !== undefined && !['gemini', 'ollama'].includes(String(provider).trim().toLowerCase())) {
      return res.status(400).json({
        success: false,
        message: 'Invalid provider. Supported providers are "gemini" and "ollama".',
      });
    }

    if (model !== undefined && (typeof model !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,100}$/.test(model.trim()))) {
      return res.status(400).json({
        success: false,
        message: 'Invalid model name format',
      });
    }

    const wfResult = await runAgentWorkflow({
      userId: req.user._id,
      websiteId: website._id,
      question: question.trim(),
      options: {
        topK,
        temperature,
        maxTokens,
        provider,
        model,
      },
    });

    const run = wfResult.run;
    if (run.status === 'failed' && !run.results?.answer?.answer) {
      const lastErr = run.errors?.[run.errors.length - 1]?.message || 'Agent workflow failed';
      return res.status(502).json({
        success: false,
        message: lastErr,
        workflowId: wfResult.workflowId,
        run,
      });
    }

    const answerData = run.results?.answer || {};
    return res.status(200).json({
      success: true,
      websiteId: website._id,
      workflowId: wfResult.workflowId,
      question: question.trim(),
      answer: answerData.answer || '',
      provider: answerData.provider || provider || 'ollama',
      model: answerData.model || model || '',
      embeddingModel: run.results?.retrieval?.embeddingModel || getEmbeddingConfig().model,
      retrievalMode: run.results?.retrieval?.strategy || 'hybrid_rrf',
      usage: answerData.usage || null,
      sources: Array.isArray(answerData.sources) ? answerData.sources : [],
      workflow: {
        workflowId: wfResult.workflowId,
        status: run.status,
        completedSteps: run.completedSteps || [],
        retryCounts: run.retryCounts || {},
        evaluation: run.results?.evaluation || null,
        retrievalValidation: run.results?.retrievalValidation || null,
        messages: run.messages || [],
      },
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
