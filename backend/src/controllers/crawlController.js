const mongoose = require('mongoose');
const Website = require('../models/Website');
const CrawlJob = require('../models/CrawlJob');
const ExtractedPage = require('../models/ExtractedPage');
const TextChunk = require('../models/TextChunk');
const StructuredRecord = require('../models/StructuredRecord');
const { startWebsiteCrawlJob } = require('../services/crawlJobService');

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
 * Start a background website-wide crawl & incremental indexing job.
 * POST /api/websites/:id/crawl (Private)
 */
const startCrawl = async (req, res, next) => {
  try {
    const website = await findOwnedWebsite(req.params.id, req.user._id, res);
    if (!website) return;

    const job = await startWebsiteCrawlJob({
      userId: req.user._id,
      websiteId: website._id,
      options: req.body || {},
    });

    return res.status(202).json({
      success: true,
      message: 'Website-wide crawl job started in the background.',
      crawlJobId: job.jobId,
      job,
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * Retrieve live crawl and indexing progress for a website.
 * GET /api/websites/:id/progress (Private)
 */
const getCrawlProgress = async (req, res, next) => {
  try {
    const website = await findOwnedWebsite(req.params.id, req.user._id, res);
    if (!website) return;

    const [latestJob, pagesCount, chunksCount, embeddedCount, structuredCount] = await Promise.all([
      CrawlJob.findOne({ website: website._id }).sort({ createdAt: -1 }),
      ExtractedPage.countDocuments({ website: website._id }),
      TextChunk.countDocuments({ website: website._id }),
      TextChunk.countDocuments({ website: website._id, embeddingStatus: 'completed' }),
      StructuredRecord.countDocuments({ website: website._id }),
    ]);

    return res.status(200).json({
      success: true,
      websiteId: website._id,
      status: website.status,
      processingStage: website.processingStage,
      errorMessage: website.errorMessage,
      counts: {
        pagesDiscovered: website.pagesDiscovered || latestJob?.progress?.pagesDiscovered || pagesCount,
        pagesExtracted: pagesCount,
        pagesFailed: latestJob?.progress?.pagesFailed ?? website.pagesFailed ?? 0,
        chunksTotal: chunksCount,
        embeddingsCompleted: embeddedCount,
        structuredRecords: structuredCount,
      },
      latestJob: latestJob || null,
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * Retry only failed pages recorded in the latest crawl job.
 * POST /api/websites/:id/retry-failed (Private)
 */
const retryFailedPages = async (req, res, next) => {
  try {
    const website = await findOwnedWebsite(req.params.id, req.user._id, res);
    if (!website) return;

    const latestJob = await CrawlJob.findOne({ website: website._id }).sort({ createdAt: -1 });
    const failedUrls = (latestJob?.failedPages || []).map((p) => p.url).filter(Boolean);

    if (failedUrls.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No failed pages found to retry for this website.',
      });
    }

    const job = await startWebsiteCrawlJob({
      userId: req.user._id,
      websiteId: website._id,
      options: {
        retryFailedOnly: true,
        targetUrls: failedUrls,
        maxPages: failedUrls.length,
        useSitemaps: false,
      },
    });

    return res.status(202).json({
      success: true,
      message: `Retrying ${failedUrls.length} failed page(s) in the background.`,
      crawlJobId: job.jobId,
      retryCount: failedUrls.length,
      job,
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * Retrieve extracted structured records for a website.
 * GET /api/websites/:id/structured (Private)
 */
const getStructuredRecords = async (req, res, next) => {
  try {
    const website = await findOwnedWebsite(req.params.id, req.user._id, res);
    if (!website) return;

    const filter = { website: website._id, user: req.user._id };
    const allowedTypes = new Set(['product', 'article', 'doc_section', 'policy', 'faq', 'listing', 'other']);
    if (typeof req.query.recordType === 'string' && allowedTypes.has(req.query.recordType)) {
      filter.recordType = req.query.recordType;
    }
    if (typeof req.query.category === 'string' && req.query.category.trim()) {
      filter.category = req.query.category.trim().slice(0, 120);
    }

    const sortMap = {
      price_asc: { priceNumeric: 1 },
      price_desc: { priceNumeric: -1 },
      rating_desc: { ratingNumeric: -1 },
      newest: { createdAt: -1 },
    };
    const sort = sortMap[req.query.sort] || { createdAt: -1 };
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);

    const [total, records] = await Promise.all([
      StructuredRecord.countDocuments(filter),
      StructuredRecord.find(filter).sort(sort).limit(limit),
    ]);

    return res.status(200).json({
      success: true,
      websiteId: website._id,
      total,
      count: records.length,
      records,
    });
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  startCrawl,
  getCrawlProgress,
  retryFailedPages,
  getStructuredRecords,
};
