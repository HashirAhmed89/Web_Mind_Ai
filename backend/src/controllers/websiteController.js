const mongoose = require('mongoose');
const Website = require('../models/Website');
const ExtractedPage = require('../models/ExtractedPage');
const TextChunk = require('../models/TextChunk');
const StructuredRecord = require('../models/StructuredRecord');
const CrawlJob = require('../models/CrawlJob');
const { validateAndNormalizeUrl } = require('../utils/urlValidator');
const { triggerBackgroundCrawl } = require('../services/crawlJobService');

/**
 * Submit a new website URL for the authenticated user.
 * POST /api/websites (Private)
 */
const createWebsite = async (req, res, next) => {
  try {
    const { url, title } = req.body || {};

    const validation = validateAndNormalizeUrl(url);
    if (!validation.isValid) {
      return res.status(400).json({
        success: false,
        message: validation.error,
      });
    }

    if (title !== undefined && typeof title !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'Title must be a string',
      });
    }

    const trimmedTitle = typeof title === 'string' ? title.trim() : '';
    if (trimmedTitle.length > 200) {
      return res.status(400).json({
        success: false,
        message: 'Title cannot exceed 200 characters',
      });
    }

    const existingWebsite = await Website.findOne({
      user: req.user._id,
      normalizedUrl: validation.normalizedUrl,
    });

    if (existingWebsite) {
      return res.status(409).json({
        success: false,
        message: 'You have already submitted this website URL',
      });
    }

    const website = await Website.create({
      user: req.user._id,
      url: validation.url,
      normalizedUrl: validation.normalizedUrl,
      title: trimmedTitle || validation.hostname,
      status: 'pending',
      processingStage: 'pending',
    });

    // Kick off website-wide background crawl, structured extraction, and incremental indexing
    const autoProcessingStarted = triggerBackgroundCrawl(req.user._id, website._id);

    return res.status(201).json({
      success: true,
      message: autoProcessingStarted
        ? 'Website submitted successfully. Automatic processing has started.'
        : 'Website submitted successfully',
      autoProcessingStarted,
      website,
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * Retrieve all websites submitted by the authenticated user.
 * GET /api/websites (Private)
 */
const getUserWebsites = async (req, res, next) => {
  try {
    const websites = await Website.find({ user: req.user._id }).sort({ createdAt: -1 });

    return res.status(200).json({
      success: true,
      count: websites.length,
      websites,
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * Retrieve a single website's details (owned by the authenticated user).
 * GET /api/websites/:id (Private)
 */
const getWebsiteById = async (req, res, next) => {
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
        message: 'Access denied. You do not have permission to view this website.',
      });
    }

    return res.status(200).json({
      success: true,
      website,
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * Delete a website owned by the authenticated user.
 * DELETE /api/websites/:id (Private)
 */
const deleteWebsite = async (req, res, next) => {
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
        message: 'Access denied. You do not have permission to delete this website.',
      });
    }

    await TextChunk.deleteMany({ website: website._id });
    await StructuredRecord.deleteMany({ website: website._id });
    await CrawlJob.deleteMany({ website: website._id });
    await ExtractedPage.deleteMany({ website: website._id });
    await website.deleteOne();

    return res.status(200).json({
      success: true,
      message: 'Website deleted successfully',
      id: website._id,
    });
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  createWebsite,
  getUserWebsites,
  getWebsiteById,
  deleteWebsite,
};
