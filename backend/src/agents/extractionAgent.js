const { extractWebsiteContent } = require('../services/extractionService');
const { makeAgentMessage, runWithRetry, updateWebsiteStage } = require('./agentHelpers');

/**
 * Task 5: Extraction Agent
 * Extracts website content via extractionService, skipping if already extracted (Task 15)
 * and retrying on transient errors (Task 14).
 */
const extractionAgentNode = async (state) => {
  if (state.halted) return {};

  if (state.skipFlags?.skipExtraction) {
    return {
      stage: 'extracting_skipped',
      extractionResult: {
        skipped: true,
        reason: 'Website already has extracted pages and forceExtract is false',
        pagesCount: state.websiteStatus?.pagesExtracted || 0,
      },
      completedSteps: ['extraction_agent'],
      messages: [
        makeAgentMessage(
          'extraction_agent',
          'processing_agent',
          'skipped',
          `Skipped extraction (${state.websiteStatus?.pagesExtracted || 0} pages already stored).`
        ),
      ],
    };
  }

  await updateWebsiteStage(state.websiteId, {
    status: 'processing',
    processingStage: 'extracting',
    errorMessage: null,
  });

  const opts = state.options || {};
  const exec = await runWithRetry(
    'extraction_agent',
    async () =>
      extractWebsiteContent(state.websiteId, {
        maxPages: opts.maxPages || 5,
        timeoutMs: opts.timeoutMs || 15000,
        useJsFallback: Boolean(opts.useJsFallback),
      }),
    { maxRetries: opts.maxRetries ?? 2 }
  );

  if (!exec.ok) {
    const errMsg = exec.errors[exec.errors.length - 1]?.message || 'Extraction failed';
    await updateWebsiteStage(state.websiteId, {
      status: 'failed',
      processingStage: 'failed',
      errorMessage: errMsg.slice(0, 500),
    });
    return {
      stage: 'failed',
      halted: true,
      retryCounts: { extraction_agent: exec.retriesUsed },
      errors: exec.errors,
      messages: [
        makeAgentMessage(
          'extraction_agent',
          'orchestrator',
          'error',
          `Extraction failed after ${exec.attempts} attempt(s): ${errMsg}`
        ),
      ],
    };
  }

  const pagesCount = exec.result?.pages?.length || 0;
  return {
    stage: 'extracted',
    retryCounts: { extraction_agent: exec.retriesUsed },
    errors: exec.errors,
    extractionResult: {
      skipped: false,
      pagesCount,
      pageErrors: exec.result?.pageErrors || [],
    },
    completedSteps: ['extraction_agent'],
    messages: [
      makeAgentMessage(
        'extraction_agent',
        'processing_agent',
        'completed',
        `Extracted ${pagesCount} page(s) in ${exec.attempts} attempt(s).`
      ),
    ],
  };
};

module.exports = {
  extractionAgentNode,
};
