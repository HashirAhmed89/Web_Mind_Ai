const mongoose = require('mongoose');
const Website = require('../models/Website');
const TextChunk = require('../models/TextChunk');
const { processWebsiteContent } = require('../services/textProcessingService');

/**
 * Clean, normalize, chunk, and store processed text chunks for a website.
 * POST /api/websites/:id/process (Private)
 */
const processWebsite = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid website ID format',
      });
    }

    const website = await Website.findById(id);
    if (!website) {
      return res.status(404).json({
        success: false,
        message: 'Website not found',
      });
    }

    if (website.user.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not have permission to process this website.',
      });
    }

    const { chunkSize, chunkOverlap, deduplicateAcrossPages } = req.body || {};

    const result = await processWebsiteContent(website._id, {
      chunkSize,
      chunkOverlap,
      deduplicateAcrossPages,
    });

    return res.status(200).json({
      success: true,
      message: 'Website content cleaned and chunked successfully',
      website: result.website,
      config: result.config,
      chunksCount: result.chunks.length,
      chunks: result.chunks,
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * Retrieve all processed text chunks for a user's website.
 * GET /api/websites/:id/chunks (Private)
 */
const getWebsiteChunks = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid website ID format',
      });
    }

    const website = await Website.findById(id);
    if (!website) {
      return res.status(404).json({
        success: false,
        message: 'Website not found',
      });
    }

    if (website.user.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not have permission to view these chunks.',
      });
    }

    const chunks = await TextChunk.find({ website: website._id }).sort({ chunkNumber: 1 });

    return res.status(200).json({
      success: true,
      website,
      chunksCount: chunks.length,
      chunks,
    });
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  processWebsite,
  getWebsiteChunks,
};
