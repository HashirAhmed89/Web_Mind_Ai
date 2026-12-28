const mongoose = require('mongoose');
const Website = require('../models/Website');
const ExtractedPage = require('../models/ExtractedPage');
const { extractWebsiteContent } = require('../services/extractionService');

/**
 * Trigger content extraction for a user's website.
 * POST /api/websites/:id/extract (Private)
 */
const extractWebsite = async (req, res, next) => {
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
        message: 'Access denied. You do not have permission to extract this website.',
      });
    }

    const { maxPages, timeoutMs, useJsFallback } = req.body || {};

    try {
      const result = await extractWebsiteContent(website._id, {
        maxPages,
        timeoutMs,
        useJsFallback,
      });

      return res.status(200).json({
        success: true,
        message: 'Website content extracted successfully',
        website: result.website,
        pagesCount: result.pages.length,
        pages: result.pages,
        pageErrors: result.pageErrors,
      });
    } catch (extractErr) {
      const statusCode =
        extractErr.code === 'EXTRACTION_TIMEOUT'
          ? 504
          : extractErr.statusCode && extractErr.statusCode >= 400 && extractErr.statusCode < 500
            ? extractErr.statusCode
            : 502;
      const updatedWebsite = await Website.findById(website._id);

      return res.status(statusCode).json({
        success: false,
        message: extractErr.message || 'Failed to extract website content',
        website: updatedWebsite,
      });
    }
  } catch (error) {
    return next(error);
  }
};

/**
 * Retrieve all extracted pages for a user's website.
 * GET /api/websites/:id/content (Private)
 */
const getWebsiteContent = async (req, res, next) => {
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
        message: 'Access denied. You do not have permission to view this website content.',
      });
    }

    const pages = await ExtractedPage.find({ website: website._id }).sort({ createdAt: 1 });

    return res.status(200).json({
      success: true,
      website,
      pagesCount: pages.length,
      pages,
    });
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  extractWebsite,
  getWebsiteContent,
};
