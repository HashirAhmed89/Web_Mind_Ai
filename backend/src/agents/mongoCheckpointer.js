const { BaseCheckpointSaver, WRITES_IDX_MAP } = require('@langchain/langgraph-checkpoint');
const WorkflowCheckpoint = require('../models/WorkflowCheckpoint');

/**
 * MongoDB-backed LangGraph checkpointer so interrupted human-approval workflows
 * survive server restarts and can be resumed via POST /api/agents/workflows/:workflowId/approve.
 */
class MongoCheckpointSaver extends BaseCheckpointSaver {
  async getTuple(config) {
    const threadId = config?.configurable?.thread_id;
    const checkpointNs = config?.configurable?.checkpoint_ns ?? '';
    const checkpointId = config?.configurable?.checkpoint_id;

    if (!threadId) return undefined;

    const query = checkpointId
      ? { threadId, checkpointNs, checkpointId }
      : { threadId, checkpointNs };

    const doc = await WorkflowCheckpoint.findOne(query).sort({ checkpointId: -1 }).lean();
    if (!doc) return undefined;

    const checkpoint = await this.serde.loadsTyped(doc.checkpointType, doc.checkpointData);
    const metadata = await this.serde.loadsTyped(doc.metadataType, doc.metadataData);

    const pendingWrites = await Promise.all(
      (doc.writes || []).map(async (w) => [
        w.taskId,
        w.channel,
        await this.serde.loadsTyped(w.valueType, w.valueData),
      ])
    );

    return {
      config: {
        configurable: {
          thread_id: threadId,
          checkpoint_ns: checkpointNs,
          checkpoint_id: doc.checkpointId,
        },
      },
      checkpoint,
      metadata,
      parentConfig: doc.parentCheckpointId
        ? {
            configurable: {
              thread_id: threadId,
              checkpoint_ns: checkpointNs,
              checkpoint_id: doc.parentCheckpointId,
            },
          }
        : undefined,
      pendingWrites,
    };
  }

  async *list(config, options = {}) {
    const threadId = config?.configurable?.thread_id;
    if (!threadId) return;

    const query = { threadId };
    if (config?.configurable?.checkpoint_ns !== undefined) {
      query.checkpointNs = config.configurable.checkpoint_ns;
    }
    if (options.before?.configurable?.checkpoint_id) {
      query.checkpointId = { $lt: options.before.configurable.checkpoint_id };
    }

    const cursor = WorkflowCheckpoint.find(query)
      .sort({ checkpointId: -1 })
      .limit(options.limit || 20)
      .lean();

    const docs = await cursor;
    for (const doc of docs) {
      const checkpoint = await this.serde.loadsTyped(doc.checkpointType, doc.checkpointData);
      const metadata = await this.serde.loadsTyped(doc.metadataType, doc.metadataData);
      yield {
        config: {
          configurable: {
            thread_id: doc.threadId,
            checkpoint_ns: doc.checkpointNs,
            checkpoint_id: doc.checkpointId,
          },
        },
        checkpoint,
        metadata,
        parentConfig: doc.parentCheckpointId
          ? {
              configurable: {
                thread_id: doc.threadId,
                checkpoint_ns: doc.checkpointNs,
                checkpoint_id: doc.parentCheckpointId,
              },
            }
          : undefined,
      };
    }
  }

  async put(config, checkpoint, metadata) {
    const threadId = config?.configurable?.thread_id;
    const checkpointNs = config?.configurable?.checkpoint_ns ?? '';
    const parentCheckpointId = config?.configurable?.checkpoint_id || null;

    const [checkpointType, rawCheckpointData] = await this.serde.dumpsTyped(checkpoint);
    const [metadataType, rawMetadataData] = await this.serde.dumpsTyped(metadata);

    const checkpointData =
      typeof rawCheckpointData === 'string'
        ? rawCheckpointData
        : Buffer.from(rawCheckpointData).toString('utf8');
    const metadataData =
      typeof rawMetadataData === 'string'
        ? rawMetadataData
        : Buffer.from(rawMetadataData).toString('utf8');

    await WorkflowCheckpoint.findOneAndUpdate(
      { threadId, checkpointNs, checkpointId: checkpoint.id },
      {
        threadId,
        checkpointNs,
        checkpointId: checkpoint.id,
        parentCheckpointId,
        checkpointType,
        checkpointData,
        metadataType,
        metadataData,
      },
      { upsert: true, returnDocument: 'after' }
    );

    return {
      configurable: {
        thread_id: threadId,
        checkpoint_ns: checkpointNs,
        checkpoint_id: checkpoint.id,
      },
    };
  }

  async putWrites(config, writes, taskId) {
    const threadId = config?.configurable?.thread_id;
    const checkpointNs = config?.configurable?.checkpoint_ns ?? '';
    const checkpointId = config?.configurable?.checkpoint_id;
    if (!threadId || !checkpointId || !Array.isArray(writes) || writes.length === 0) return;

    const serializedWrites = await Promise.all(
      writes.map(async ([channel, value], idx) => {
        const [valueType, rawVal] = await this.serde.dumpsTyped(value);
        const valueData = typeof rawVal === 'string' ? rawVal : Buffer.from(rawVal).toString('utf8');
        const resolvedIdx = WRITES_IDX_MAP[channel] ?? idx;
        return {
          taskId,
          idx: resolvedIdx,
          channel,
          valueType,
          valueData,
        };
      })
    );

    await WorkflowCheckpoint.updateOne(
      { threadId, checkpointNs, checkpointId },
      { $push: { writes: { $each: serializedWrites } } }
    );
  }

  async deleteThread(threadId) {
    await WorkflowCheckpoint.deleteMany({ threadId });
  }
}

module.exports = {
  MongoCheckpointSaver,
};
