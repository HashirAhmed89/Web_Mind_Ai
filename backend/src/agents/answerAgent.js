const { buildWebsiteQaMessages, generateChatCompletion, getLlmConfig } = require('../services/llmService');
const { FRIENDLY_NO_INFO_MESSAGE, buildCleanSources } = require('../services/ragFormatter');
const { makeAgentMessage, runWithRetry } = require('./agentHelpers');

const isNoInfoReply = (text) => {
  const lower = String(text || '').toLowerCase();
  return (
    lower.includes("couldn't find this information") ||
    lower.includes('could not find this information') ||
    lower.includes('do not have enough information') ||
    lower.includes("don't have enough information") ||
    lower.includes('not contain enough information') ||
    lower.includes('does not explicitly state') ||
    lower.includes('does not contain') ||
    lower.includes('cannot be answered') ||
    lower.includes('cannot be determined')
  );
};

const formatChunkForContext = (m) => {
  // Strip generic interactive-widget noise lines while preserving and clarifying compact summary lines
  const cleanedLines = String(m.content || '')
    .split('\n')
    .filter((line) => {
      const t = line.trim();
      if (!t) return true;
      if (/^No\s+\w+\s+match\s+that\s+search/i.test(t)) return false;
      if (/^Open\s+the\s+flag\s+generator$/i.test(t)) return false;
      return true;
    })
    .map((line) => {
      const t = line.trim();
      // Clarify compact "A · B" classification/breadcrumb lines (e.g. "Asia · Southern Asia")
      if (/^[A-Za-z][A-Za-z\s-]{1,35}\s+·\s+[A-Za-z][A-Za-z\s-]{1,40}$/.test(t)) {
        return `Region / Subregion: ${t}`;
      }
      return line;
    })
    .join('\n')
    .trim();

  return cleanedLines;
};

/**
 * Task 9: Response / Answer Agent
 * Generates a grounded, user-friendly answer from validated retrieved chunks
 * using the configured fine-tuned Ollama model by default (with Gemini as configurable fallback
 * and safe refusals when evidence is missing).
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

  const config = getLlmConfig();
  const opts = state.options || {};
  const resolvedProvider = opts.provider || config.provider;
  const resolvedModel = opts.model || (resolvedProvider === 'ollama' ? config.ollamaModel : config.model);

  // Direct safe refusal when question_agent bypassed retrieval (e.g., prompt injection or out-of-scope)
  if (state.questionAnalysis && state.questionAnalysis.needsRetrieval === false && state.questionAnalysis.refusalReason) {
    return {
      stage: 'answered',
      answerResult: {
        skipped: false,
        question,
        answer: state.questionAnalysis.refusalReason,
        provider: resolvedProvider,
        model: resolvedModel,
        usage: null,
        sourcesCount: 0,
        sources: [],
      },
      completedSteps: ['answer_agent'],
      messages: [
        makeAgentMessage(
          'answer_agent',
          'evaluation_agent',
          'completed',
          `Returned safe refusal without LLM call (intent=${state.questionAnalysis.intent}).`
        ),
      ],
    };
  }

  const matches = state.retrievalResult?.matches || [];
  const subQuestionResults = Array.isArray(state.retrievalResult?.subQuestionResults)
    ? state.retrievalResult.subQuestionResults
    : [];
  const structuredContext = state.retrievalResult?.structuredContext || '';
  const structuredSources = state.retrievalResult?.structuredSources || [];
  const validation = state.retrievalValidation;

  // Return clean refusal without hallucinating if retrieval exhausted retries with no valid evidence
  if ((matches.length === 0 && !structuredContext) || (validation && validation.sufficient === false)) {
    return {
      stage: 'answered',
      answerResult: {
        skipped: false,
        question,
        answer: FRIENDLY_NO_INFO_MESSAGE,
        provider: resolvedProvider,
        model: resolvedModel,
        usage: null,
        sourcesCount: 0,
        sources: [],
      },
      completedSteps: ['answer_agent'],
      messages: [
        makeAgentMessage(
          'answer_agent',
          'evaluation_agent',
          'completed',
          'Insufficient validated evidence; returned safe refusal without fabricating an answer.'
        ),
      ],
    };
  }

  const isEvalRetry = Boolean(state.evaluationRetryRequested);
  const evalIssues = state.evaluationResult?.issues || [];
  const evalReasonText = evalIssues.join('; ');
  const isFalseRefusalRetry = isEvalRetry && state.evaluationResult?.isRefusal;

  const configOverride = {
    ...(opts.provider ? { provider: opts.provider } : {}),
    ...(opts.model ? { model: opts.model } : {}),
  };

  // Multi-part decomposed answering: answer each sub-question against its focused evidence
  if (subQuestionResults.length > 1) {
    const subAnswers = [];
    let totalUsage = null;
    let finalProvider = resolvedProvider;
    let finalModel = resolvedModel;

    const execMulti = await runWithRetry(
      'answer_agent',
      async () => {
        for (const sub of subQuestionResults) {
          const rawSubMatches = Array.isArray(sub.matches) ? sub.matches : [];
          const hasClearWinner =
            rawSubMatches.length >= 2 &&
            Number(rawSubMatches[0]?.score || 0) - Number(rawSubMatches[1]?.score || 0) >= 0.25;
          const subMatches =
            isEvalRetry || hasClearWinner ? rawSubMatches.slice(0, 1) : rawSubMatches.slice(0, 2);
          const subStruct = hasClearWinner ? '' : sub.structuredContext || '';
          if (subMatches.length === 0 && !subStruct) {
            subAnswers.push({ subQuestion: sub.subQuestion, answer: FRIENDLY_NO_INFO_MESSAGE, hasEvidence: false });
            continue;
          }
          const subChunkCtx = subMatches.map(formatChunkForContext).join('\n\n---\n\n');
          const subCtx = subStruct
            ? subChunkCtx
              ? `${subChunkCtx}\n\n---\n\n${subStruct}`
              : subStruct
            : subChunkCtx;
          const subMsgs = buildWebsiteQaMessages({
            question: sub.subQuestion,
            websiteTitle: state.websiteTitle || '',
            websiteUrl: state.websiteUrl || '',
            context: subCtx,
            provider: resolvedProvider,
          });
          let res = await generateChatCompletion({
            messages: subMsgs,
            temperature: opts.temperature ?? (resolvedProvider === 'ollama' ? 0.05 : undefined),
            maxTokens: opts.maxTokens,
            configOverride,
          });
          // If a sub-question with strong evidence refused on the first pass, retry once with focused single-chunk context
          if (isNoInfoReply(res.reply) && rawSubMatches.length > 0 && Number(rawSubMatches[0]?.score || 0) >= 0.7) {
            const tryOrder = rawSubMatches.slice(0, 2);
            for (const candidate of tryOrder) {
              const focusedCtx = formatChunkForContext(candidate);
              const retryMsgs = buildWebsiteQaMessages({
                question: sub.subQuestion,
                websiteTitle: '',
                websiteUrl: '',
                context: focusedCtx,
                provider: resolvedProvider,
              });
              const retryRes = await generateChatCompletion({
                messages: retryMsgs,
                temperature: 0.05,
                maxTokens: opts.maxTokens,
                configOverride,
              });
              if (!isNoInfoReply(retryRes.reply)) {
                res = retryRes;
                break;
              }
            }
          }
          finalProvider = res.provider;
          finalModel = res.model;
          if (res.usage) {
            totalUsage = totalUsage || { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
            totalUsage.promptTokens += res.usage.promptTokens || 0;
            totalUsage.completionTokens += res.usage.completionTokens || 0;
            totalUsage.totalTokens += res.usage.totalTokens || 0;
          }
          subAnswers.push({ subQuestion: sub.subQuestion, answer: res.reply.trim(), hasEvidence: true });
        }
        return {
          provider: finalProvider,
          model: finalModel,
          usage: totalUsage,
          reply: subAnswers.map((s) => s.answer).join('\n\n'),
        };
      },
      { maxRetries: opts.maxRetries ?? 2 }
    );

    if (!execMulti.ok) {
      return {
        stage: 'failed',
        halted: true,
        retryCounts: { answer_agent: execMulti.retriesUsed },
        errors: execMulti.errors,
        messages: [
          makeAgentMessage(
            'answer_agent',
            'orchestrator',
            'error',
            `Multi-part answer generation failed: ${execMulti.errors[execMulti.errors.length - 1]?.message}`
          ),
        ],
      };
    }

    const allRefused = subAnswers.every((s) => isNoInfoReply(s.answer));
    const cleanSources = allRefused
      ? []
      : buildCleanSources([
          ...matches,
          ...structuredSources.map((s) => ({ title: s.title, pageUrl: s.pageUrl })),
        ]);

    return {
      stage: 'answered',
      evaluationRetryRequested: false,
      retryCounts: { answer_agent: (state.retryCounts?.answer_agent || 0) + execMulti.retriesUsed },
      errors: execMulti.errors,
      answerResult: {
        skipped: false,
        question,
        answer: allRefused ? FRIENDLY_NO_INFO_MESSAGE : execMulti.result.reply,
        provider: execMulti.result.provider,
        model: execMulti.result.model,
        usage: execMulti.result.usage,
        sourcesCount: cleanSources.length,
        sources: cleanSources,
      },
      completedSteps: ['answer_agent'],
      messages: [
        makeAgentMessage(
          'answer_agent',
          'evaluation_agent',
          'completed',
          `Generated decomposed multi-part answer (${subAnswers.length} parts) using ${execMulti.result.provider}/${execMulti.result.model}.`
        ),
      ],
    };
  }

  // On evaluation retry, focus on the top 1-2 chunks (keep at least 2 for multi-part queries)
  const activeMatches = isEvalRetry
    ? matches.slice(0, isFalseRefusalRetry && subQuestionResults.length <= 1 ? 1 : 2)
    : matches.slice(0, 3);
  const chunkContext = activeMatches.map(formatChunkForContext).join('\n\n---\n\n');

  const isStructuredStrategy = state.questionAnalysis?.retrievalStrategy === 'structured';
  const combinedContext = structuredContext
    ? chunkContext
      ? isStructuredStrategy || (isEvalRetry && !isFalseRefusalRetry)
        ? `${structuredContext}\n\n---\n\n${chunkContext}`
        : `${chunkContext}\n\n---\n\n${structuredContext}`
      : structuredContext
    : chunkContext;

  const groundedQuestion = question;

  const messages = buildWebsiteQaMessages({
    question: groundedQuestion,
    websiteTitle: isEvalRetry ? '' : state.websiteTitle || '',
    websiteUrl: isEvalRetry ? '' : state.websiteUrl || '',
    context: combinedContext,
    provider: resolvedProvider,
  });

  const exec = await runWithRetry(
    'answer_agent',
    async () =>
      generateChatCompletion({
        messages,
        temperature: opts.temperature ?? (resolvedProvider === 'ollama' ? 0.05 : undefined),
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

  const isNoInfo = isNoInfoReply(exec.result.reply);

  const cleanSources = isNoInfo
    ? []
    : buildCleanSources([
        ...matches,
        ...structuredSources.map((s) => ({ title: s.title, pageUrl: s.pageUrl })),
      ]);

  return {
    stage: 'answered',
    evaluationRetryRequested: false,
    retryCounts: { answer_agent: (state.retryCounts?.answer_agent || 0) + exec.retriesUsed + (isEvalRetry ? 1 : 0) },
    errors: exec.errors,
    answerResult: {
      skipped: false,
      question,
      answer: isNoInfo ? FRIENDLY_NO_INFO_MESSAGE : exec.result.reply,
      provider: exec.result.provider,
      model: exec.result.model,
      usage: exec.result.usage,
      sourcesCount: cleanSources.length,
      sources: cleanSources,
    },
    completedSteps: isEvalRetry ? [] : ['answer_agent'],
    messages: [
      makeAgentMessage(
        'answer_agent',
        'evaluation_agent',
        isEvalRetry ? 'retry' : 'completed',
        `${isEvalRetry ? 'Regenerated' : 'Generated'} answer using ${exec.result.provider}/${exec.result.model} (${cleanSources.length} source reference(s)).`
      ),
    ],
  };
};

module.exports = {
  answerAgentNode,
};
