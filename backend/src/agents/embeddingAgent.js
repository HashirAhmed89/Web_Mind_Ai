const { embedWebsiteChunks } = require('../services/embeddingService');
const { makeAgentMessage, runWithRetry, updateWebsiteStage } = require('./agentHelpers');

/**
 * Task 7: Embedding Agent
 * Generates and stores vector embeddings via embeddingService (Google Gemini gemini-embedding-001, 768-d).
 */
const embeddingAgentNode = async (state) => {
  if (state.halted) return {};

  if (state.skipFlags?.skipEmbedding) {
    return {
      stage: 'embedding_skipped',
      embeddingResult: {
        skipped: true,
        reason: 'All chunks already have completed embeddings and forceEmbed is false',
        completedTotal: state.websiteStatus?.embeddedCount || 0,
      },
      completedSteps: ['embedding_agent'],
      messages: [
        makeAgentMessage(
          'embedding_agent',
          state.question ? 'retrieval_agent' : 'evaluation_agent',
          'skipped',
          `Skipped embedding (${state.websiteStatus?.embeddedCount || 0} chunks already embedded).`
        ),
      ],
    };
  }

  await updateWebsiteStage(state.websiteId, {
    status: 'processing',
    processingStage: 'generating_embeddings',
    errorMessage: null,
  });

  const opts = state.options || {};
  const exec = await runWithRetry(
    'embedding_agent',
    async () => embedWebsiteChunks(state.websiteId, { force: Boolean(opts.forceEmbed) }),
    { maxRetries: opts.maxRetries ?? 2 }
  );

  if (!exec.ok) {
    const errMsg = exec.errors[exec.errors.length - 1]?.message || 'Embedding generation failed';
    await updateWebsiteStage(state.websiteId, {
      status: 'failed',
      processingStage: 'failed',
      errorMessage: errMsg.slice(0, 500),
    });
    return {
      stage: 'failed',
      halted: true,
      retryCounts: { embedding_agent: exec.retriesUsed },
      errors: exec.errors,
      messages: [
        makeAgentMessage(
          'embedding_agent',
          'orchestrator',
          'error',
          `Embedding failed after ${exec.attempts} attempt(s): ${errMsg}`
        ),
      ],
    };
  }

  const nextTarget = state.question && state.question.trim() ? 'retrieval_agent' : 'evaluation_agent';
  return {
    stage: 'embedded',
    retryCounts: { embedding_agent: exec.retriesUsed },
    errors: exec.errors,
    embeddingResult: {
      skipped: false,
      ...exec.result,
    },
    completedSteps: ['embedding_agent'],
    messages: [
      makeAgentMessage(
        'embedding_agent',
        nextTarget,
        'completed',
        `Embedded ${exec.result?.newlyEmbedded || 0} new chunk(s) (total: ${exec.result?.completedTotal || 0}, model: ${exec.result?.model}).`
      ),
    ],
  };
};

module.exports = {
  embeddingAgentNode,
};
