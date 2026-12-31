const mongoose = require('mongoose');

const websiteSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User ID is required'],
      index: true,
    },
    url: {
      type: String,
      required: [true, 'Website URL is required'],
      trim: true,
    },
    normalizedUrl: {
      type: String,
      required: true,
      trim: true,
    },
    title: {
      type: String,
      trim: true,
      maxlength: [200, 'Title cannot exceed 200 characters'],
      default: '',
    },
    status: {
      type: String,
      enum: ['pending', 'processing', 'completed', 'partial_completed', 'failed'],
      default: 'pending',
    },
    processingStage: {
      type: String,
      enum: [
        'pending',
        'discovering',
        'crawling',
        'extracting',
        'extracting_structured',
        'processing',
        'generating_embeddings',
        'ready',
        'partial_completed',
        'failed',
      ],
      default: 'pending',
    },
    errorMessage: {
      type: String,
      default: null,
    },
    pagesDiscovered: {
      type: Number,
      default: 0,
    },
    pagesExtracted: {
      type: Number,
      default: 0,
    },
    pagesFailed: {
      type: Number,
      default: 0,
    },
    structuredRecordsCount: {
      type: Number,
      default: 0,
    },
    activeCrawlJobId: {
      type: String,
      default: null,
    },
    lastExtractedAt: {
      type: Date,
      default: null,
    },
    lastCrawledAt: {
      type: Date,
      default: null,
    },
    chunksCount: {
      type: Number,
      default: 0,
    },
    lastProcessedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// Prevent the same user from submitting the same normalized URL twice
websiteSchema.index({ user: 1, normalizedUrl: 1 }, { unique: true });

websiteSchema.set('toJSON', {
  transform: (_doc, ret) => {
    delete ret.__v;
    return ret;
  },
});

module.exports = mongoose.model('Website', websiteSchema);
