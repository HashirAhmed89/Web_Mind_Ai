const crypto = require('node:crypto');
const Website = require('../models/Website');
const CrawlJob = require('../models/CrawlJob');
const ExtractedPage = require('../models/ExtractedPage');
const TextChunk = require('../models/TextChunk');
const StructuredRecord = require('../models/StructuredRecord');
const { extractWebsiteContent } = require('./extractionService');
const { processWebsiteContent } = require('./textProcessingService');
const { embedWebsiteChunks } = require('./embeddingService');

const ACTIVE_JOB_STATUSES = [
  'queued',
  'discovering',
  'crawling',
  'extracting',
  'processing',
  'generating_embeddings',
];

const activeCrawlSiteIds = new Set();

const createJobError = (message, statusCode, code) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
};

/**
 * Mark any in-flight CrawlJobs left over from a previous server process as 'interrupted'
 * and reset website status safely so users can resume/retry without stuck spinners.
 */
const recoverInterruptedJobs = async () => {
  try {
    const staleJobs = await CrawlJob.find({ status: { $in: ACTIVE_JOB_STATUSES } });
    if (staleJobs.length === 0) return 0;

    for (const job of staleJobs) {
      job.status = 'interrupted';
      job.stage = 'interrupted';
      job.errorMessage = 'Job was interrupted by a backend restart. You can resume or retry crawling.';
      job.completedAt = new Date();
      await job.save();

      await Website.findByIdAndUpdate(job.website, {
        $set: {
          status: 'partial_completed',
          processingStage: 'partial_completed',
          activeCrawlJobId: null,
          errorMessage: 'Previous crawl job was interrupted by a restart.',
        },
      });
    }

    console.log(`[CrawlRecovery] Recovered ${staleJobs.length} interrupted crawl job(s).`);
    return staleJobs.length;
  } catch (err) {
    console.error(`[CrawlRecovery] Failed to recover interrupted jobs: ${err.message}`);
    return 0;
  }
};

/**
 * Execute a crawl + incremental process + incremental embed pipeline for a CrawlJob.
 */
const executeCrawlJob = async (jobDoc, options = {}) => {
  const siteKey = String(jobDoc.website);
  try {
    jobDoc.status = 'discovering';
    jobDoc.stage = 'discovering';
    jobDoc.startedAt = new Date();
    jobDoc.heartbeatAt = new Date();
    await jobDoc.save();

    const updateProgress = async ({ stage, stats, pageErrors }) => {
      await CrawlJob.findByIdAndUpdate(jobDoc._id, {
        $set: {
          status: stage === 'extracted' ? 'processing' : 'crawling',
          stage,
          heartbeatAt: new Date(),
          'progress.pagesDiscovered': stats.pagesDiscovered,
          'progress.pagesQueued': stats.pagesQueued,
          'progress.pagesCrawled': stats.pagesCrawled,
          'progress.pagesNew': stats.pagesNew,
          'progress.pagesUpdated': stats.pagesUpdated,
          'progress.pagesUnchanged': stats.pagesUnchanged,
          'progress.pagesRemoved': stats.pagesRemoved,
          'progress.pagesFailed': stats.pagesFailed,
          'progress.pagesSkippedRobots': stats.pagesSkippedRobots,
          'progress.sitemapsFound': stats.sitemapsFound,
          'progress.structuredRecordsCount': stats.structuredRecordsCount,
          failedPages: pageErrors.slice(0, 100),
        },
      });
    };

    // Stage 1: Website-wide discovery, crawling, and generic structured extraction
    const extractResult = await extractWebsiteContent(jobDoc.website, {
      ...jobDoc.options.toObject?.() || jobDoc.options,
      ...options,
      onProgress: updateProgress,
    });

    // Stage 2: Incremental cleaning & chunking (unchanged pages keep existing embeddings!)
    await CrawlJob.findByIdAndUpdate(jobDoc._id, {
      $set: {
        status: 'processing',
        stage: 'processing',
        heartbeatAt: new Date(),
      },
    });
    await Website.findByIdAndUpdate(jobDoc.website, {
      $set: { processingStage: 'processing' },
    });

    const procResult = await processWebsiteContent(jobDoc.website, {
      force: Boolean(options.forceRecrawl),
    });

    // Stage 3: Incremental embedding generation (only pending/failed chunks!)
    await CrawlJob.findByIdAndUpdate(jobDoc._id, {
      $set: {
        status: 'generating_embeddings',
        stage: 'generating_embeddings',
        heartbeatAt: new Date(),
        'progress.chunksCreated': procResult.stats.chunksCreated,
        'progress.chunksUnchanged': procResult.stats.chunksUnchanged,
      },
    });
    await Website.findByIdAndUpdate(jobDoc.website, {
      $set: { processingStage: 'generating_embeddings' },
    });

    let embedResult = { newlyEmbedded: 0, skippedUnchanged: 0, completedTotal: 0 };
    let embedError = null;
    try {
      embedResult = await embedWebsiteChunks(jobDoc.website, {
        force: false,
        onProgress: async ({ newlyEmbedded }) => {
          await CrawlJob.findByIdAndUpdate(jobDoc._id, {
            $set: {
              heartbeatAt: new Date(),
              'progress.chunksEmbedded': newlyEmbedded,
            },
          });
        },
      });
    } catch (err) {
      embedError = err;
    }

    const hasFailures = extractResult.stats.pagesFailed > 0 || Boolean(embedError);
    const finalStatus = hasFailures ? 'partial_completed' : 'completed';
    const finalStage = hasFailures ? 'partial_completed' : 'ready';

    const structuredCount = await StructuredRecord.countDocuments({ website: jobDoc.website });
    const chunksCount = await TextChunk.countDocuments({ website: jobDoc.website });
    const completedEmbeddedCount = await TextChunk.countDocuments({
      website: jobDoc.website,
      embeddingStatus: 'completed',
    });
    const pagesCount = await ExtractedPage.countDocuments({ website: jobDoc.website });

    await CrawlJob.findByIdAndUpdate(jobDoc._id, {
      $set: {
        status: finalStatus,
        stage: finalStage,
        completedAt: new Date(),
        heartbeatAt: new Date(),
        errorMessage: embedError
          ? `Crawled ${pagesCount} page(s), but embedding generation had an error: ${embedError.message}`
          : extractResult.stats.pagesFailed > 0
            ? `${extractResult.stats.pagesFailed} page(s) failed to crawl.`
            : null,
        'progress.pagesDiscovered': extractResult.stats.pagesDiscovered,
        'progress.pagesCrawled': extractResult.stats.pagesCrawled,
        'progress.pagesNew': extractResult.stats.pagesNew,
        'progress.pagesUpdated': extractResult.stats.pagesUpdated,
        'progress.pagesUnchanged': extractResult.stats.pagesUnchanged,
        'progress.pagesRemoved': extractResult.stats.pagesRemoved,
        'progress.pagesFailed': extractResult.stats.pagesFailed,
        'progress.pagesSkippedRobots': extractResult.stats.pagesSkippedRobots,
        'progress.sitemapsFound': extractResult.stats.sitemapsFound,
        'progress.chunksCreated': procResult.stats.chunksCreated,
        'progress.chunksEmbedded': completedEmbeddedCount,
        'progress.chunksUnchanged': embedResult.skippedUnchanged,
        'progress.structuredRecordsCount': structuredCount,
        failedPages: extractResult.pageErrors.slice(0, 100),
      },
    });

    await Website.findByIdAndUpdate(jobDoc.website, {
      $set: {
        status: hasFailures ? 'partial_completed' : 'completed',
        processingStage: finalStage,
        activeCrawlJobId: null,
        pagesExtracted: pagesCount,
        chunksCount,
        structuredRecordsCount: structuredCount,
        errorMessage: embedError
          ? `Embedding error: ${embedError.message}`
          : extractResult.stats.pagesFailed > 0
            ? `${extractResult.stats.pagesFailed} page(s) failed to crawl.`
            : null,
      },
    });
  } catch (err) {
    await CrawlJob.findByIdAndUpdate(jobDoc._id, {
      $set: {
        status: 'failed',
        stage: 'failed',
        completedAt: new Date(),
        heartbeatAt: new Date(),
        errorMessage: err.message || 'Crawl job failed',
      },
    });
    await Website.findByIdAndUpdate(jobDoc.website, {
      $set: {
        status: 'failed',
        processingStage: 'failed',
        activeCrawlJobId: null,
        errorMessage: err.message || 'Crawl job failed',
      },
    });
  } finally {
    activeCrawlSiteIds.delete(siteKey);
  }
};

/**
 * Create and launch a persistent background website crawl job (non-blocking).
 * Prevents duplicate concurrent jobs for the same website.
 */
const startWebsiteCrawlJob = async ({ userId, websiteId, options = {} }) => {
  const siteKey = String(websiteId);
  if (activeCrawlSiteIds.has(siteKey)) {
    throw createJobError(
      'A crawl job is already running for this website.',
      409,
      'CRAWL_ALREADY_RUNNING'
    );
  }

  const existingActive = await CrawlJob.findOne({
    website: websiteId,
    status: { $in: ACTIVE_JOB_STATUSES },
  });
  if (existingActive) {
    throw createJobError(
      'A crawl job is already active for this website.',
      409,
      'CRAWL_ALREADY_RUNNING'
    );
  }

  const jobId = `crawl_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const safeOptions = {
    maxPages: Math.min(Math.max(Number(options.maxPages) || 100, 1), 500),
    maxDepth: Math.min(Math.max(Number(options.maxDepth) || 4, 0), 8),
    concurrency: Math.min(Math.max(Number(options.concurrency) || 3, 1), 6),
    requestDelayMs:
      options.requestDelayMs !== undefined && Number.isFinite(Number(options.requestDelayMs))
        ? Math.min(Math.max(Number(options.requestDelayMs), 0), 5000)
        : 600,
    timeoutMs: Math.min(Math.max(Number(options.timeoutMs) || 15000, 2000), 60000),
    respectRobotsTxt: options.respectRobotsTxt !== false,
    useSitemaps: options.useSitemaps !== false,
    useJsFallback: options.useJsFallback !== false,
    forceRecrawl: Boolean(options.forceRecrawl),
    retryFailedOnly: Boolean(options.retryFailedOnly),
  };

  const jobDoc = await CrawlJob.create({
    jobId,
    website: websiteId,
    user: userId,
    status: 'queued',
    stage: 'queued',
    options: safeOptions,
    heartbeatAt: new Date(),
  });

  activeCrawlSiteIds.add(siteKey);
  await Website.findByIdAndUpdate(websiteId, {
    $set: {
      status: 'processing',
      processingStage: 'discovering',
      activeCrawlJobId: jobId,
      errorMessage: null,
    },
  });

  setImmediate(() => {
    executeCrawlJob(jobDoc, options).catch((err) => {
      console.error(`[CrawlJob ${jobId}] Unexpected failure: ${err.message}`);
    });
  });

  return jobDoc;
};

/**
 * Trigger a background website-wide crawl safely without throwing HTTP errors.
 */
const triggerBackgroundCrawl = (userId, websiteId, options = {}) => {
  if (process.env.DISABLE_AUTO_PROCESS === 'true') {
    return false;
  }
  const siteKey = String(websiteId);
  if (activeCrawlSiteIds.has(siteKey)) {
    return false;
  }

  startWebsiteCrawlJob({ userId, websiteId, options }).catch((err) => {
    if (err.code !== 'CRAWL_ALREADY_RUNNING') {
      console.error(`[BackgroundCrawl] Website ${siteKey} failed to start: ${err.message}`);
    }
  });
  return true;
};

module.exports = {
  ACTIVE_JOB_STATUSES,
  recoverInterruptedJobs,
  startWebsiteCrawlJob,
  triggerBackgroundCrawl,
};
