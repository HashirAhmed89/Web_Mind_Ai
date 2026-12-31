const mongoose = require('mongoose');

const workflowCheckpointSchema = new mongoose.Schema(
  {
    threadId: { type: String, required: true, index: true },
    checkpointNs: { type: String, default: '' },
    checkpointId: { type: String, required: true },
    parentCheckpointId: { type: String, default: null },
    checkpointType: { type: String, required: true },
    checkpointData: { type: String, required: true },
    metadataType: { type: String, required: true },
    metadataData: { type: String, required: true },
    writes: {
      type: [
        {
          taskId: String,
          idx: Number,
          channel: String,
          valueType: String,
          valueData: String,
        },
      ],
      default: [],
    },
  },
  { timestamps: true }
);

workflowCheckpointSchema.index({ threadId: 1, checkpointNs: 1, checkpointId: 1 }, { unique: true });

module.exports = mongoose.model('WorkflowCheckpoint', workflowCheckpointSchema);
