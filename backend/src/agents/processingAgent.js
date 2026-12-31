const { processWebsiteContent } = require('../services/textProcessingService');
const { makeAgentMessage, runWithRetry, updateWebsiteStage } = require('./agentHelpers');

/**
 * Task 6: Processing Agent
 * Cleans, normalizes, and chunks extracted pages via textProcessingService.
 */
const processingAgentNode = async (state) => {
  if (state.halted) return {};

  if (state.skipFlags?.skipProcessing) {
    return {
      stage: 'processing_skipped',
      processingResult: {
        skipped: true,
        reason: 'Website already has processed chunks and forceProcess is false',
        chunksCount: state.websiteStatus?.chunksCount || 0,
      },
      completedSteps: ['processing_agent'],
      messages: [
        makeAgentMessage(
          'processing_agent',
          'embedding_agent',
          'skipped',
          `Skipped processing (${state.websiteStatus?.chunksCount || 0} chunks already stored).`
        ),
      ],
    };
  }

  await updateWebsiteStage(state.websiteId, {
    status: 'processing',
    processingStage: 'processing',
    errorMessage: null,
  });

  const opts = state.options || {};
  const exec = await runWithRetry(
    'processing_agent',
    async () =>
      processWebsiteContent(state.websiteId, {
        chunkSize: opts.chunkSize || 800,
        chunkOverlap: opts.chunkOverlap || 150,
      }),
    { maxRetries: opts.maxRetries ?? 2 }
  );

  if (!exec.ok) {
    const errMsg = exec.errors[exec.errors.length - 1]?.message || 'Text processing failed';
    await updateWebsiteStage(state.websiteId, {
      status: 'failed',
      processingStage: 'failed',
      errorMessage: errMsg.slice(0, 500),
    });
    return {
      stage: 'failed',
      halted: true,
      retryCounts: { processing_agent: exec.retriesUsed },
      errors: exec.errors,
      messages: [
        makeAgentMessage(
          'processing_agent',
          'orchestrator',
          'error',
          `Processing failed after ${exec.attempts} attempt(s): ${errMsg}`
        ),
      ],
    };
  }

  const chunksCount = exec.result?.chunks?.length || 0;
  return {
    stage: 'processed',
    retryCounts: { processing_agent: exec.retriesUsed },
    errors: exec.errors,
    processingResult: {
      skipped: false,
      chunksCount,
      config: exec.result?.config || null,
    },
    completedSteps: ['processing_agent'],
    messages: [
      makeAgentMessage(
        'processing_agent',
        'embedding_agent',
        'completed',
        `Processed ${chunksCount} chunk(s) in ${exec.attempts} attempt(s).`
      ),
    ],
  };
};

module.exports = {
  processingAgentNode,
};
