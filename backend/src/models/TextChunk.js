const mongoose = require('mongoose');

const chunkMetadataSchema = new mongoose.Schema(
  {
    websiteId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Website',
      required: true,
    },
    pageUrl: {
      type: String,
      required: true,
    },
    title: {
      type: String,
      default: '',
    },
    chunkNumber: {
      type: Number,
      required: true,
    },
    headings: {
      type: [String],
      default: [],
    },
  },
  { _id: false }
);

const textChunkSchema = new mongoose.Schema(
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
    chunkNumber: {
      type: Number,
      required: true,
    },
    content: {
      type: String,
      required: true,
    },
    charCount: {
      type: Number,
      required: true,
    },
    wordCount: {
      type: Number,
      required: true,
    },
    contentHash: {
      type: String,
      default: '',
      index: true,
    },
    metadata: {
      type: chunkMetadataSchema,
      required: true,
    },
    embeddingStatus: {
      type: String,
      enum: ['pending', 'completed', 'failed'],
      default: 'pending',
    },
    embedding: {
      type: [Number],
      default: undefined,
      select: false,
    },
    embeddingModel: {
      type: String,
      default: '',
    },
    embeddingDimensions: {
      type: Number,
      default: 0,
    },
    embeddedAt: {
      type: Date,
      default: null,
    },
    embeddingError: {
      type: String,
      default: '',
    },
  },
  {
    timestamps: true,
  }
);

textChunkSchema.index({ website: 1, chunkNumber: 1 }, { unique: true });
textChunkSchema.index({ website: 1, page: 1 });
textChunkSchema.index(
  { content: 'text', 'metadata.title': 'text' },
  { weights: { 'metadata.title': 3, content: 1 }, name: 'text_chunk_search_idx' }
);

textChunkSchema.set('toJSON', {
  transform: (_doc, ret) => {
    delete ret.__v;
    return ret;
  },
});

module.exports = mongoose.model('TextChunk', textChunkSchema);
