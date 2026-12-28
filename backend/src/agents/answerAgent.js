const { buildWebsiteQaMessages, generateChatCompletion } = require('../services/llmService');
const { makeAgentMessage, runWithRetry } = require('./agentHelpers');

/**
 * Task 9: Answer Agent
 * Generates a grounded answer from retrieved chunks using the configured Ollama LLM
 * (webmind-qwen-finetuned by default, or optional model override).
 */
const answerAgentNode = async (state) => {
  if (state.halted) return {};

  const question = (state.question || '').trim();
  if (!question) {
    return {
      stage: 'answering_skipped',
      answerResult: {
        skipped: true,
        reason: 'No question provided',
      },
      completedSteps: ['answer_agent'],
      messages: [
        makeAgentMessage('answer_agent', 'evaluation_agent', 'skipped', 'No question provided; skipping answer generation.'),
      ],
    };
  }

  const matches = state.retrievalResult?.matches || [];
  const context = matches
    .map((m) => `[Chunk ${m.chunkNumber}${m.title ? ` - ${m.title}` : ''}]\n${m.content}`)
    .join('\n\n');

  const messages = buildWebsiteQaMessages({
    question,
    websiteTitle: state.websiteTitle || '',
    websiteUrl: state.websiteUrl || '',
    context,
  });

  const opts = state.options || {};
  const configOverride = opts.model ? { model: opts.model } : {};

  const exec = await runWithRetry(
    'answer_agent',
    async () =>
      generateChatCompletion({
        messages,
        temperature: opts.temperature,
        maxTokens: opts.maxTokens,
        configOverride,
      }),
    { maxRetries: opts.maxRetries ?? 2 }
  );

  if (!exec.ok) {
    return {
      stage: 'failed',
      halted: true,
      retryCounts: { answer_agent: exec.retriesUsed },
      errors: exec.errors,
      messages: [
        makeAgentMessage(
          'answer_agent',
          'orchestrator',
          'error',
          `Answer generation failed after ${exec.attempts} attempt(s): ${exec.errors[exec.errors.length - 1]?.message}`
        ),
      ],
    };
  }

  return {
    stage: 'answered',
    retryCounts: { answer_agent: exec.retriesUsed },
    errors: exec.errors,
    answerResult: {
      skipped: false,
      question,
      answer: exec.result.reply,
      provider: exec.result.provider,
      model: exec.result.model,
      usage: exec.result.usage,
      sourcesCount: matches.length,
    },
    completedSteps: ['answer_agent'],
    messages: [
      makeAgentMessage(
        'answer_agent',
        'evaluation_agent',
        'completed',
        `Generated answer using ${exec.result.model} (${matches.length} source chunk(s)).`
      ),
    ],
  };
};

module.exports = {
  answerAgentNode,
};
