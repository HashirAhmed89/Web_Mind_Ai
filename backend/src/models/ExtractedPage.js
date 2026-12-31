const mongoose = require('mongoose');

const headingSchema = new mongoose.Schema(
  {
    level: {
      type: String,
      required: true,
    },
    text: {
      type: String,
      required: true,
    },
  },
  { _id: false }
);

const tableSchema = new mongoose.Schema(
  {
    headers: { type: [String], default: [] },
    rows: { type: [[String]], default: [] },
    caption: { type: String, default: '' },
  },
  { _id: false }
);

const extractedPageSchema = new mongoose.Schema(
  {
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
    url: {
      type: String,
      required: true,
      trim: true,
    },
    normalizedUrl: {
      type: String,
      required: true,
      trim: true,
    },
    canonicalUrl: {
      type: String,
      trim: true,
      default: '',
    },
    parentUrl: {
      type: String,
      trim: true,
      default: '',
    },
    depth: {
      type: Number,
      default: 0,
    },
    pageType: {
      type: String,
      enum: ['homepage', 'category', 'product', 'article', 'documentation', 'policy', 'pagination', 'other'],
      default: 'other',
    },
    title: {
      type: String,
      trim: true,
      default: '',
    },
    headings: {
      type: [headingSchema],
      default: [],
    },
    paragraphs: {
      type: [String],
      default: [],
    },
    lists: {
      type: [[String]],
      default: [],
    },
    tables: {
      type: [tableSchema],
      default: [],
    },
    metadata: {
      description: { type: String, default: '' },
      author: { type: String, default: '' },
      publishedAt: { type: String, default: '' },
      keywords: { type: [String], default: [] },
      ogTitle: { type: String, default: '' },
      ogDescription: { type: String, default: '' },
      ogImage: { type: String, default: '' },
      ogType: { type: String, default: '' },
      jsonLd: { type: [mongoose.Schema.Types.Mixed], default: [] },
    },
    rawText: {
      type: String,
      default: '',
    },
    contentHash: {
      type: String,
      default: '',
      index: true,
    },
    structuredHash: {
      type: String,
      default: '',
    },
    wordCount: {
      type: Number,
      default: 0,
    },
    renderMethod: {
      type: String,
      enum: ['static', 'playwright'],
      default: 'static',
    },
    httpStatus: {
      type: Number,
      default: null,
    },
    indexingStatus: {
      type: String,
      enum: ['extracted', 'processed', 'indexed', 'failed'],
      default: 'extracted',
    },
    lastError: {
      type: String,
      default: '',
    },
    retryCount: {
      type: Number,
      default: 0,
    },
    extractedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: true,
  }
);

// Prevent duplicate page extraction for the same website
extractedPageSchema.index({ website: 1, normalizedUrl: 1 }, { unique: true });

extractedPageSchema.set('toJSON', {
  transform: (_doc, ret) => {
    delete ret.__v;
    return ret;
  },
});

module.exports = mongoose.model('ExtractedPage', extractedPageSchema);
