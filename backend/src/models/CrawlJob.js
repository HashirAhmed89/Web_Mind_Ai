const mongoose = require('mongoose');

const failedPageSchema = new mongoose.Schema(
  {
    url: { type: String, required: true },
    statusCode: { type: Number, default: null },
    code: { type: String, default: 'CRAWL_ERROR' },
    message: { type: String, default: '' },
    retries: { type: Number, default: 0 },
    failedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const crawlJobSchema = new mongoose.Schema(
  {
    jobId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    website: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Website',
      required: true,
      index: true,
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: [
        'queued',
        'discovering',
        'crawling',
        'extracting',
        'processing',
        'generating_embeddings',
        'completed',
        'partial_completed',
        'failed',
        'interrupted',
      ],
      default: 'queued',
      index: true,
    },
    stage: {
      type: String,
      default: 'queued',
    },
    options: {
      maxPages: { type: Number, default: 100 },
      maxDepth: { type: Number, default: 4 },
      concurrency: { type: Number, default: 3 },
      requestDelayMs: { type: Number, default: 600 },
      timeoutMs: { type: Number, default: 15000 },
      respectRobotsTxt: { type: Boolean, default: true },
      useSitemaps: { type: Boolean, default: true },
      useJsFallback: { type: Boolean, default: true },
      forceRecrawl: { type: Boolean, default: false },
      retryFailedOnly: { type: Boolean, default: false },
    },
    progress: {
      pagesDiscovered: { type: Number, default: 0 },
      pagesQueued: { type: Number, default: 0 },
      pagesCrawled: { type: Number, default: 0 },
      pagesNew: { type: Number, default: 0 },
      pagesUpdated: { type: Number, default: 0 },
      pagesUnchanged: { type: Number, default: 0 },
      pagesRemoved: { type: Number, default: 0 },
      pagesFailed: { type: Number, default: 0 },
      pagesSkippedRobots: { type: Number, default: 0 },
      chunksCreated: { type: Number, default: 0 },
      chunksEmbedded: { type: Number, default: 0 },
      chunksUnchanged: { type: Number, default: 0 },
      structuredRecordsCount: { type: Number, default: 0 },
      sitemapsFound: { type: Number, default: 0 },
    },
    failedPages: {
      type: [failedPageSchema],
      default: [],
    },
    discoveredUrls: {
      type: [String],
      default: [],
      select: false,
    },
    errorMessage: {
      type: String,
      default: null,
    },
    startedAt: {
      type: Date,
      default: null,
    },
    completedAt: {
      type: Date,
      default: null,
    },
    heartbeatAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: true,
  }
);

crawlJobSchema.index({ website: 1, createdAt: -1 });
crawlJobSchema.index({ user: 1, status: 1 });

crawlJobSchema.set('toJSON', {
  transform: (_doc, ret) => {
    delete ret.__v;
    return ret;
  },
});

module.exports = mongoose.model('CrawlJob', crawlJobSchema);
