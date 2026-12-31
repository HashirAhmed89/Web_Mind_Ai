const mongoose = require('mongoose');

const structuredRecordSchema = new mongoose.Schema(
  {
    website: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Website',
      required: true,
      index: true,
    },
    page: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ExtractedPage',
      required: true,
      index: true,
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    recordType: {
      type: String,
      enum: ['product', 'article', 'doc_section', 'policy', 'faq', 'listing', 'other'],
      default: 'other',
      index: true,
    },
    title: {
      type: String,
      trim: true,
      required: true,
    },
    description: {
      type: String,
      default: '',
    },
    category: {
      type: String,
      trim: true,
      default: '',
      index: true,
    },
    priceText: {
      type: String,
      default: '',
    },
    priceNumeric: {
      type: Number,
      default: null,
      index: true,
    },
    currency: {
      type: String,
      default: '',
    },
    ratingNumeric: {
      type: Number,
      default: null,
      index: true,
    },
    ratingMax: {
      type: Number,
      default: 5,
    },
    availability: {
      type: String,
      default: '',
    },
    author: {
      type: String,
      default: '',
    },
    publishedAt: {
      type: String,
      default: '',
    },
    tags: {
      type: [String],
      default: [],
    },
    imageUrl: {
      type: String,
      default: '',
    },
    sourceUrl: {
      type: String,
      required: true,
    },
    attributes: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    contentHash: {
      type: String,
      default: '',
      index: true,
    },
    identityKey: {
      type: String,
      default: '',
      index: true,
    },
    extractionMethod: {
      type: String,
      enum: ['json_ld', 'semantic_html', 'meta', 'table', 'heuristic'],
      default: 'heuristic',
    },
  },
  {
    timestamps: true,
  }
);

structuredRecordSchema.index({ website: 1, recordType: 1, priceNumeric: 1 });
structuredRecordSchema.index({ website: 1, recordType: 1, ratingNumeric: -1 });
structuredRecordSchema.index({ website: 1, category: 1 });
structuredRecordSchema.index({ title: 'text', description: 'text', category: 'text' });

structuredRecordSchema.set('toJSON', {
  transform: (_doc, ret) => {
    delete ret.__v;
    return ret;
  },
});

module.exports = mongoose.model('StructuredRecord', structuredRecordSchema);
