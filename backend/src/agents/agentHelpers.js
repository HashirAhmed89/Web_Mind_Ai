const Website = require('../models/Website');

const nowIso = () => new Date().toISOString();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Safely update a Website's status/processingStage/errorMessage without throwing
 * if the website document was deleted concurrently.
 */
const updateWebsiteStage = async (websiteId, updates = {}) => {
  if (!websiteId) return;
  try {
    await Website.findByIdAndUpdate(websiteId, { $set: updates });
  } catch {
    // Ignore transient stage-tracking errors or concurrently deleted documents
  }
};

/**
 * Create a structured agent-to-agent communication message.
 */
const makeAgentMessage = (from, to, type, summary, data = null) => ({
  from,
  to,
  type,
  summary,
  data,
  timestamp: nowIso(),
});

/**
 * Execute an async agent operation with error detection and exponential-backoff retries.
 * Returns { ok, result, attempts, errors }.
 */
const runWithRetry = async (agentName, fn, { maxRetries = 2, baseDelayMs = 200 } = {}) => {
  const attemptsLimit = Math.max(1, Number(maxRetries) + 1);
  const errors = [];

  for (let attempt = 1; attempt <= attemptsLimit; attempt += 1) {
    try {
      const result = await fn(attempt);
      return {
        ok: true,
        result,
        attempts: attempt,
        retriesUsed: attempt - 1,
        errors,
      };
    } catch (err) {
      errors.push({
        agent: agentName,
        attempt,
        code: err.code || 'AGENT_STEP_ERROR',
        message: err.message || 'Unknown agent error',
        timestamp: nowIso(),
      });

      if (attempt < attemptsLimit) {
        await sleep(baseDelayMs * attempt);
      }
    }
  }

  return {
    ok: false,
    result: null,
    attempts: attemptsLimit,
    retriesUsed: attemptsLimit - 1,
    errors,
  };
};

module.exports = {
  nowIso,
  makeAgentMessage,
  runWithRetry,
  updateWebsiteStage,
};
