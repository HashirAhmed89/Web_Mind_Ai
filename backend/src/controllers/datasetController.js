const mongoose = require('mongoose');
const Website = require('../models/Website');
const {
  exportWebsiteDataset,
  createAdaptedOllamaModel,
  evaluateModelsOnValidation,
} = require('../services/datasetService');

const MODEL_NAME_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,100}$/;
const PROTECTED_MODELS = new Set(['webmind-qwen-finetuned']);

const isSafeModelName = (name) => typeof name === 'string' && MODEL_NAME_REGEX.test(name.trim());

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
 * Export custom train/validation JSONL dataset from a website's chunks.
 * POST /api/websites/:id/dataset (Private)
 */
const generateWebsiteDataset = async (req, res, next) => {
  try {
    const website = await findOwnedWebsite(req.params.id, req.user._id, res);
    if (!website) return;

    const { validationRatio, writeFiles } = req.body || {};
    const result = await exportWebsiteDataset(website, {
      validationRatio,
      writeFiles: writeFiles !== false,
    });

    return res.status(200).json({
      success: true,
      message: 'Custom dataset generated successfully',
      websiteId: website._id,
      totalChunks: result.totalChunks,
      totalExamples: result.totalExamples,
      trainCount: result.trainCount,
      validationCount: result.validationCount,
      trainFile: result.trainFile,
      valFile: result.valFile,
      sample: result.trainItems[0] || null,
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * Create a domain-adapted Ollama model using the website's dataset.
 * POST /api/websites/:id/adapt (Private)
 */
const adaptWebsiteModel = async (req, res, next) => {
  try {
    const website = await findOwnedWebsite(req.params.id, req.user._id, res);
    if (!website) return;

    const { modelName, baseModel } = req.body || {};
    const targetModel = typeof modelName === 'string' && modelName.trim() ? modelName.trim() : 'webmind-qwen2.5:0.5b';
    const configuredPrimary = (process.env.LLM_MODEL || '').trim().toLowerCase();

    if (!isSafeModelName(targetModel)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid modelName format',
      });
    }

    if (
      PROTECTED_MODELS.has(targetModel.toLowerCase()) ||
      (configuredPrimary && targetModel.toLowerCase() === configuredPrimary)
    ) {
      return res.status(403).json({
        success: false,
        message: 'Overwriting the protected primary fine-tuned model is not allowed',
      });
    }

    if (baseModel !== undefined && !isSafeModelName(baseModel)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid baseModel format',
      });
    }

    const dataset = await exportWebsiteDataset(website, { writeFiles: false });
    const adapted = await createAdaptedOllamaModel({
      modelName: targetModel,
      baseModel: baseModel ? baseModel.trim() : undefined,
      trainItems: dataset.trainItems,
    });

    return res.status(200).json({
      success: true,
      message: 'Domain-adapted Ollama model created successfully',
      websiteId: website._id,
      ...adapted,
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * Evaluate base model vs adapted model on the website's validation set.
 * POST /api/websites/:id/evaluate (Private)
 */
const evaluateWebsiteModels = async (req, res, next) => {
  try {
    const website = await findOwnedWebsite(req.params.id, req.user._id, res);
    if (!website) return;

    const { baseModel, adaptedModel, validationRatio } = req.body || {};
    if (baseModel !== undefined && !isSafeModelName(baseModel)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid baseModel format',
      });
    }
    if (adaptedModel !== undefined && !isSafeModelName(adaptedModel)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid adaptedModel format',
      });
    }

    const dataset = await exportWebsiteDataset(website, {
      validationRatio,
      writeFiles: false,
    });

    const evaluation = await evaluateModelsOnValidation({
      valItems: dataset.valItems,
      baseModel: baseModel ? baseModel.trim() : 'qwen2.5:0.5b',
      adaptedModel: adaptedModel ? adaptedModel.trim() : 'webmind-qwen2.5:0.5b',
    });

    return res.status(200).json({
      success: true,
      websiteId: website._id,
      validationCount: dataset.validationCount,
      ...evaluation,
    });
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  generateWebsiteDataset,
  adaptWebsiteModel,
  evaluateWebsiteModels,
};
