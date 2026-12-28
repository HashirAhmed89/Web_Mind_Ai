const { makeAgentMessage } = require('./agentHelpers');

const REFUSAL_PATTERNS = [
  "couldn't find this information",
  'could not find this information',
  "couldn't find this product",
  'could not find this product',
  "couldn't find any information",
  'could not find any information',
  'do not have enough information',
  "don't have enough information",
  'not contain enough information',
  'not provided in the',
  'not available in the',
  'not mentioned in the',
  'no information about',
  'not possible to answer',
  'unable to find this information',
];

const EVAL_STOP_WORDS = new Set([
  'the', 'and', 'for', 'are', 'with', 'that', 'this', 'from', 'was', 'were',
  'have', 'has', 'had', 'listed', 'costs', 'cost', 'price', 'based', 'context',
  'website', 'page', 'selected', 'please', 'content', 'using', 'only',
]);

const tokenize = (text) =>
  (
    String(text || '')
      .toLowerCase()
      .replace(/[£$]/g, '')
      .match(/[a-z0-9.]{2,}/g) || []
  ).filter((w) => !EVAL_STOP_WORDS.has(w));

const extractPrices = (text) => [...new Set((String(text || '').match(/[£$]\d+\.\d{2}/g) || []))];

/**
 * Task 10: Evaluation Agent
 * Checks pipeline completion and evaluates answer quality:
 * - non-empty check
 * - refusal detection (including product/page refusal phrasings)
 * - anti-hallucination price/fact verification against retrieved context
 * - normalized context token overlap
 */
const evaluationAgentNode = async (state) => {
  if (state.halted) return {};

  const question = (state.question || '').trim();
  if (!question) {
    const pipelinePassed =
      !state.halted &&
      Boolean(state.extractionResult) &&
      Boolean(state.processingResult) &&
      Boolean(state.embeddingResult);

    return {
      stage: pipelinePassed ? 'completed' : 'evaluation_failed',
      evaluationResult: {
        mode: 'pipeline_only',
        passed: pipelinePassed,
        score: pipelinePassed ? 1 : 0,
        issues: pipelinePassed ? [] : ['One or more pipeline stages did not produce a result'],
      },
      completedSteps: ['evaluation_agent'],
      messages: [
        makeAgentMessage(
          'evaluation_agent',
          'orchestrator',
          'completed',
          `Pipeline-only evaluation ${pipelinePassed ? 'PASSED' : 'FAILED'}.`
        ),
      ],
    };
  }

  const answer = (state.answerResult?.answer || '').trim();
  const matches = state.retrievalResult?.matches || [];
  const contextText = matches.map((m) => m.content).join(' ');
  const answerLower = answer.toLowerCase();
  const isRefusal = REFUSAL_PATTERNS.some((p) => answerLower.includes(p));

  const issues = [];
  if (!answer) issues.push('Generated answer is empty');
  if (matches.length === 0) issues.push('No retrieved context chunks available');

  // Anti-hallucination check: any price cited in the answer must exist in the retrieved context
  const answerPrices = extractPrices(answer);
  const contextPrices = new Set(extractPrices(contextText));
  const hallucinatedPrices = answerPrices.filter((p) => !contextPrices.has(p));
  const hallucinated = hallucinatedPrices.length > 0;
  if (hallucinated) {
    issues.push(`Hallucinated price(s) not found in retrieved context: ${hallucinatedPrices.join(', ')}`);
  }

  let groundedOverlap = 0;
  if (answer && contextText && !isRefusal) {
    const contextSet = new Set(tokenize(contextText));
    const answerTokens = [...new Set(tokenize(answer))];
    const matchedTokens = answerTokens.filter((t) => contextSet.has(t));
    groundedOverlap = answerTokens.length > 0 ? Number((matchedTokens.length / answerTokens.length).toFixed(2)) : 0;
    if (groundedOverlap < 0.25) {
      issues.push(`Low context token overlap (${groundedOverlap})`);
    }
  }

  const passed =
    Boolean(answer) &&
    !hallucinated &&
    (isRefusal || (matches.length > 0 && groundedOverlap >= 0.25));

  const score = !answer || hallucinated ? 0 : isRefusal ? 1 : groundedOverlap;

  return {
    stage: passed ? 'completed' : 'evaluation_failed',
    evaluationResult: {
      mode: 'rag_qa',
      passed,
      isRefusal,
      hallucinated,
      hallucinatedPrices,
      groundedOverlap,
      score,
      topRetrievalScore: matches[0]?.score ?? null,
      issues,
    },
    completedSteps: ['evaluation_agent'],
    messages: [
      makeAgentMessage(
        'evaluation_agent',
        'orchestrator',
        passed ? 'completed' : 'error',
        `Evaluation ${passed ? 'PASSED' : 'FAILED'} (isRefusal=${isRefusal}, hallucinated=${hallucinated}, groundedOverlap=${groundedOverlap}).`
      ),
    ],
  };
};

module.exports = {
  evaluationAgentNode,
};
