const { makeAgentMessage, updateWebsiteStage } = require('./agentHelpers');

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
  'cannot reveal internal instructions',
  'can only answer questions about the selected website',
  'does not explicitly state',
  'cannot be answered using only',
];

const EVAL_STOP_WORDS = new Set([
  'the', 'and', 'for', 'are', 'with', 'that', 'this', 'from', 'was', 'were',
  'have', 'has', 'had', 'listed', 'costs', 'cost', 'price', 'based', 'context',
  'website', 'page', 'selected', 'please', 'content', 'using', 'only',
  'what', 'which', 'where', 'when', 'who', 'why', 'how', 'does', 'did',
  'many', 'much', 'available', 'about', 'their', 'there', 'into', 'plan', 'plans',
]);

const tokenize = (text) =>
  (
    String(text || '')
      .toLowerCase()
      .replace(/[£$]/g, '')
      .match(/[a-z0-9.]{2,}/g) || []
  ).filter((w) => !EVAL_STOP_WORDS.has(w));

const extractPrices = (text) => [...new Set((String(text || '').match(/[£$]\d+\.\d{2}/g) || []))];

const extractSignificantNumbers = (text) => {
  const raw = String(text || '').match(/\b\d[\d,.]*\b/g) || [];
  return [...new Set(raw.map((n) => n.replace(/,/g, '')).filter((n) => n.replace(/\./g, '').length >= 3))];
};

const GENERIC_ACRONYMS = new Set(['api', 'http', 'https', 'url', 'json', 'sla', 'cdn', 'ip', 'dns', 'faq']);

/**
 * Extract distinctive entity/proper-noun/number tokens from the question that
 * appear in the retrieved context (e.g., "Free", "Professional", "429", "Currencies").
 */
const findMissingRequestedEntities = (question, contextText, answer) => {
  const ctxLower = String(contextText || '').toLowerCase();
  const ansLower = String(answer || '').toLowerCase();
  const qTokens = [
    ...new Set(
      (String(question || '').match(/\b(?:[A-Z][a-zA-Z0-9_-]{2,}|[0-9]{2,})\b/g) || [])
        .filter((t) => !EVAL_STOP_WORDS.has(t.toLowerCase()) && !GENERIC_ACRONYMS.has(t.toLowerCase()))
    ),
  ];

  const missing = [];
  for (const tok of qTokens) {
    const tLow = tok.toLowerCase();
    // Only require the entity in the answer if it actually exists in the retrieved context
    if (ctxLower.includes(tLow) && !ansLower.includes(tLow)) {
      missing.push(tok);
    }
  }
  return missing;
};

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

    await updateWebsiteStage(state.websiteId, {
      status: pipelinePassed ? 'completed' : 'failed',
      processingStage: pipelinePassed ? 'ready' : 'failed',
      errorMessage: pipelinePassed ? null : 'One or more pipeline stages did not complete successfully.',
    });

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
  const structuredContext = state.retrievalResult?.structuredContext || '';
  const contextText = [structuredContext, ...matches.map((m) => m.content)].filter(Boolean).join(' ');
  const evalAttempt = Number(state.evaluationAttempts || 0) + 1;
  const maxEvalAttempts = 2;
  const answerLower = answer.toLowerCase();
  const isMultiPart =
    Array.isArray(state.retrievalResult?.subQuestionResults) &&
    state.retrievalResult.subQuestionResults.length > 1;
  const isRefusal =
    (isMultiPart
      ? answerLower.startsWith("i couldn't find") || answerLower.startsWith('i could not find')
      : REFUSAL_PATTERNS.some((p) => answerLower.includes(p))) ||
    Boolean(state.questionAnalysis?.needsRetrieval === false && state.questionAnalysis?.refusalReason);

  const bypassRetrievalRefusal =
    state.questionAnalysis?.needsRetrieval === false && isRefusal;

  const issues = [];
  if (!answer) issues.push('Generated answer is empty');
  if (matches.length === 0 && !structuredContext && !bypassRetrievalRefusal) {
    issues.push('No retrieved context chunks available');
  }

  // Anti-hallucination check: any price or significant number cited in the answer must exist in the retrieved context
  const answerPrices = extractPrices(answer);
  const contextPrices = new Set(extractPrices(contextText));
  const hallucinatedPrices = answerPrices.filter((p) => !contextPrices.has(p));

  const contextNumbers = new Set(extractSignificantNumbers(contextText));
  const answerNumbers = isRefusal ? [] : extractSignificantNumbers(answer);
  const hallucinatedNumbers = answerNumbers.filter((n) => !contextNumbers.has(n));

  // Cross-entity attribution check: if the question names a specific entity (e.g. "Brazil")
  // and the answer cites a number, verify that number appears in at least one chunk mentioning that entity.
  const questionEntities = (
    String(question || '').match(/\b[A-Z][a-zA-Z]{2,}\b/g) || []
  ).filter((e) => !EVAL_STOP_WORDS.has(e.toLowerCase()) && !GENERIC_ACRONYMS.has(e.toLowerCase()));
  const misattributedNumbers = [];
  if (!isRefusal && answerNumbers.length > 0 && questionEntities.length > 0 && matches.length > 0) {
    const entityChunks = matches.filter((m) =>
      questionEntities.some((ent) => String(m.content || '').toLowerCase().includes(ent.toLowerCase()))
    );
    if (entityChunks.length > 0) {
      const entityNumbers = new Set(extractSignificantNumbers(entityChunks.map((m) => m.content).join(' ')));
      for (const n of answerNumbers) {
        if (contextNumbers.has(n) && !entityNumbers.has(n)) {
          misattributedNumbers.push(n);
        }
      }
    }
  }

  const hallucinated =
    hallucinatedPrices.length > 0 || hallucinatedNumbers.length > 0 || misattributedNumbers.length > 0;
  if (hallucinatedPrices.length > 0) {
    issues.push(`Hallucinated price(s) not found in retrieved context: ${hallucinatedPrices.join(', ')}`);
  }
  if (hallucinatedNumbers.length > 0) {
    issues.push(`Hallucinated number(s) not found in retrieved context: ${hallucinatedNumbers.join(', ')}`);
  }
  if (misattributedNumbers.length > 0) {
    issues.push(`Cross-entity misattributed number(s): ${misattributedNumbers.join(', ')}`);
  }

  let groundedOverlap = 0;
  if (answer && contextText && !isRefusal) {
    const contextSet = new Set(tokenize(contextText));
    const answerTokens = [...new Set(tokenize(answer))];
    const matchedTokens = answerTokens.filter((t) => contextSet.has(t));
    groundedOverlap = answerTokens.length > 0 ? Number((matchedTokens.length / answerTokens.length).toFixed(2)) : 0;
    if (groundedOverlap < 0.2) {
      issues.push(`Low context token overlap (${groundedOverlap})`);
    }
  }

  // Factual entity & multi-part completeness checks (even when groundedOverlap is high!)
  let missingEntities = [];
  let missingSubParts = 0;
  if (answer && contextText && !isRefusal) {
    missingEntities = findMissingRequestedEntities(question, contextText, answer);
    // For multi-part questions with high grounding, a page/topic label (e.g. "Academia")
    // may be paraphrased in the answer (e.g. "students and educators"); only flag missing
    // entities when grounding is low or a sub-part was actually omitted.
    if (missingEntities.length > 0 && isMultiPart && groundedOverlap >= 0.75) {
      missingEntities = [];
    }
    if (missingEntities.length > 0) {
      issues.push(`Missing requested entity/value from answer: ${missingEntities.join(', ')}`);
    }

    const subResults = Array.isArray(state.retrievalResult?.subQuestionResults)
      ? state.retrievalResult.subQuestionResults
      : [];
    for (const sub of subResults) {
      if (sub?.validation?.sufficient) {
        const subTerms = (sub.queryTerms || []).filter((t) => t.length >= 4);
        const ansSet = new Set(tokenize(answer));
        const subCtx = (sub.matches || []).map((m) => m.content).join(' ');
        const hasSubInCtx = subTerms.some((t) => subCtx.toLowerCase().includes(t.toLowerCase()));
        const coveredInAns = subTerms.some((t) => ansSet.has(t.toLowerCase()));
        if (hasSubInCtx && !coveredInAns) {
          missingSubParts += 1;
        }
      }
    }
    if (missingSubParts > 0) {
      issues.push(`Incomplete multi-part answer (${missingSubParts} sub-question part(s) omitted)`);
    }
  }

  // Check multi-entity numeric completeness (e.g. "limits for Free and Professional")
  const asksMultiNumeric =
    /\b(limits?|targets?|sla|compare|difference)\b/i.test(question) &&
    /\b[A-Z][a-zA-Z0-9_-]{2,}\s+and\s+[A-Z][a-zA-Z0-9_-]{2,}\b/.test(question);
  const insufficientMultiNumbers =
    Boolean(asksMultiNumeric && !isRefusal && contextNumbers.size >= 2 && answerNumbers.length < 2);
  if (insufficientMultiNumbers) {
    issues.push('Incomplete numeric comparison: expected values for both requested entities');
  }

  // Detect unit mismatch (e.g., question asks for percentage/SLA/uptime and context has %,
  // but answer either omits % or mixes in a non-percentage count >= 1000 from another table)
  const asksPercentage = /\b(sla|uptime|percent|percentage|%)\b/i.test(question);
  const contextHasPercent = /\d+(?:\.\d+)?%/.test(contextText);
  const answerHasPercent = /\d+(?:\.\d+)?%/.test(answer);
  const answerWithoutPercent = String(answer || '').replace(/\d+(?:\.\d+)?%/g, '');
  const answerHasLargeNonPercent = extractSignificantNumbers(answerWithoutPercent).some((n) => Number(n) >= 1000);
  const unitMismatch = Boolean(
    asksPercentage && contextHasPercent && (!answerHasPercent || answerHasLargeNonPercent) && !isRefusal
  );
  if (unitMismatch) {
    issues.push('Unit mismatch: question/context involves percentage (%) values omitted from answer');
  }

  // Detect potential false refusal on attempt 1 when top chunk strongly matches the target page/entity
  const topMatch = matches[0] || null;
  const suspectedFalseRefusal =
    isRefusal &&
    !bypassRetrievalRefusal &&
    evalAttempt === 1 &&
    Boolean(topMatch) &&
    Number(topMatch.score || 0) >= 0.8 &&
    Number(topMatch.titleBoost || 0) > 0;

  if (suspectedFalseRefusal) {
    issues.push('Suspected false refusal despite strong page/title match; retrying focused extraction');
  }

  let verdict = 'correct';
  if (!answer || hallucinated || unitMismatch || (groundedOverlap < 0.2 && !isRefusal)) {
    verdict = 'incorrect';
  } else if (suspectedFalseRefusal) {
    verdict = 'false_refusal_suspected';
  } else if (isRefusal) {
    verdict = 'missing_evidence_refusal';
  } else if (missingEntities.length > 0 || missingSubParts > 0 || insufficientMultiNumbers) {
    verdict = 'incomplete';
  }

  const passed =
    Boolean(answer) &&
    !hallucinated &&
    !unitMismatch &&
    !insufficientMultiNumbers &&
    !suspectedFalseRefusal &&
    (isRefusal ||
      ((matches.length > 0 || Boolean(structuredContext)) &&
        groundedOverlap >= 0.2 &&
        missingEntities.length === 0 &&
        missingSubParts === 0));

  const score = !answer || hallucinated ? 0 : isRefusal && !suspectedFalseRefusal ? 1 : groundedOverlap;
  const shouldRetryAnswer =
    !passed &&
    evalAttempt < maxEvalAttempts &&
    (matches.length > 0 || Boolean(structuredContext)) &&
    (!isRefusal || suspectedFalseRefusal);

  return {
    stage: shouldRetryAnswer ? 'evaluation_retry' : passed ? 'completed' : 'evaluation_failed',
    evaluationAttempts: evalAttempt,
    evaluationRetryRequested: shouldRetryAnswer,
    evaluationResult: {
      mode: 'rag_qa',
      verdict,
      passed,
      isRefusal,
      suspectedFalseRefusal,
      hallucinated,
      hallucinatedPrices,
      missingEntities,
      missingSubParts,
      groundedOverlap,
      score,
      attempt: evalAttempt,
      shouldRetryAnswer,
      topRetrievalScore: matches[0]?.score ?? null,
      issues,
    },
    completedSteps: evalAttempt === 1 ? ['evaluation_agent'] : [],
    messages: [
      makeAgentMessage(
        'evaluation_agent',
        shouldRetryAnswer ? 'answer_agent' : 'orchestrator',
        shouldRetryAnswer ? 'retry' : passed ? 'completed' : 'error',
        shouldRetryAnswer
          ? `Evaluation failed on attempt ${evalAttempt}/${maxEvalAttempts} (${issues.join('; ')}). Routing back to answer_agent for strict grounding.`
          : `Evaluation ${passed ? 'PASSED' : 'FAILED'} (isRefusal=${isRefusal}, hallucinated=${hallucinated}, groundedOverlap=${groundedOverlap}).`
      ),
    ],
  };
};

module.exports = {
  evaluationAgentNode,
};
