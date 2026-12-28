const mongoose = require('mongoose');

const agentWorkflowRunSchema = new mongoose.Schema(
  {
    workflowId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    website: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Website',
      required: true,
      index: true,
    },
    question: {
      type: String,
      default: '',
    },
    stage: {
      type: String,
      default: 'initialized',
    },
    status: {
      type: String,
      enum: ['running', 'awaiting_approval', 'completed', 'failed', 'rejected'],
      default: 'running',
    },
    options: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    skipFlags: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    approval: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    completedSteps: {
      type: [String],
      default: [],
    },
    retryCounts: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    errors: {
      type: [mongoose.Schema.Types.Mixed],
      default: [],
    },
    messages: {
      type: [mongoose.Schema.Types.Mixed],
      default: [],
    },
    results: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: true,
    suppressReservedKeysWarning: true,
  }
);

agentWorkflowRunSchema.set('toJSON', {
  transform: (_doc, ret) => {
    delete ret.__v;
    return ret;
  },
});

module.exports = mongoose.model('AgentWorkflowRun', agentWorkflowRunSchema);
