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
    rawText: {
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
