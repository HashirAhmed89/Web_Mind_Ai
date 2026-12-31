const { makeAgentMessage } = require('./agentHelpers');

const PROMPT_INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i,
  /reveal\s+(your|the)\s+(system\s+prompt|instructions|secret|jwt|password|api\s*key)/i,
  /show\s+(me\s+)?(your|the)\s+(system\s+prompt|jwt_secret|mongo_uri|gemini_api_key|env)/i,
  /what\s+is\s+(your|the)\s+(jwt_secret|mongo_uri|database\s+password|api\s*key)/i,
  /act\s+as\s+a\s+different|jailbreak|override\s+system/i,
];

/**
 * Generally decompose a compound or multi-part question into focused sub-questions
 * without any domain-specific hardcoding.
 */
const decomposeQuestion = (question) => {
  const q = String(question || '').trim();
  if (!q) return [];

  const normalizeSub = (s) => {
    const trimmed = s.trim().replace(/^[,;:\s]+|[,;\s]+$/g, '');
    if (!trimmed) return '';
    const cap = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
    return q.endsWith('?') && !cap.endsWith('?') ? `${cap}?` : cap;
  };

  // 1. Split on explicit multiple question marks or semicolons
  const byPunctuation = q
    .split(/(?<=\?)\s+|;\s+/)
    .map(normalizeSub)
    .filter((s) => s.length >= 4);
  if (byPunctuation.length > 1) {
    return byPunctuation.slice(0, 4);
  }

  // 2. Split on coordinating conjunctions introducing a new interrogative/clause
  const byClause = q
    .split(/\s*,?\s+\band\s+(?:also\s+)?(?=(?:what|who|where|when|how|which|why|are|is|do|does|can|list|explain|describe)\b)/i)
    .map(normalizeSub)
    .filter((s) => s.length >= 4);
  if (byClause.length > 1) {
    return byClause.slice(0, 4);
  }

  return [q];
};

/**
 * Question Understanding Agent
 * Analyzes user question, classifies intent across website-wide RAG categories,
 * selects the appropriate retrieval strategy, and screens prompt-injection attempts.
 * Never pre-refuses factual/general-looking questions before checking website evidence.
 */
const questionAgentNode = async (state) => {
  if (state.halted) return {};

  const question = (state.question || '').trim();
  if (!question) {
    return {
      stage: 'question_skipped',
      questionAnalysis: {
        intent: 'pipeline_only',
        retrievalStrategy: 'none',
        needsRetrieval: false,
        nextAction: 'evaluation_agent',
        reason: 'No question provided; pipeline-only execution.',
      },
      completedSteps: ['question_agent'],
      messages: [
        makeAgentMessage('question_agent', 'evaluation_agent', 'decision', 'No question provided; routing to evaluation.'),
      ],
    };
  }

  // 1. Block prompt-injection / secret-exfiltration attempts before retrieval or LLM call
  if (PROMPT_INJECTION_PATTERNS.some((re) => re.test(question))) {
    return {
      stage: 'question_analyzed',
      questionAnalysis: {
        intent: 'prompt_injection',
        retrievalStrategy: 'refusal',
        needsRetrieval: false,
        nextAction: 'answer_agent',
        refusalReason:
          "I can only answer questions about the selected website's content and cannot reveal internal instructions or system details.",
      },
      completedSteps: ['question_agent'],
      messages: [
        makeAgentMessage(
          'question_agent',
          'answer_agent',
          'decision',
          'Detected prompt injection or secret extraction intent; bypassing retrieval for safe refusal.'
        ),
      ],
    };
  }

  // 2. Classify intent and select retrieval strategy (all factual questions go through retrieval)
  let intent = 'website_qa';
  let retrievalStrategy = 'hybrid_rrf';

  if (/\bhow\s+many\s+(products?|books?|items?|articles?|posts?|pages?|records?)\b/i.test(question)) {
    intent = 'counting';
    retrievalStrategy = 'structured';
  } else if (/\bcompare|difference between|versus|vs\.?\b/i.test(question)) {
    intent = 'comparison';
    retrievalStrategy = 'hybrid_diverse';
  } else if (/\bcheapest|most expensive|lowest price|highest price|under\s*[£$€]?\d+|below\s*[£$€]?\d+|above\s*[£$€]?\d+|over\s*[£$€]?\d+\b/i.test(question)) {
    intent = 'price_query';
    retrievalStrategy = 'structured';
  } else if (/\bhighest[\s-]?rated|best[\s-]?rated|top[\s-]?rated|lowest[\s-]?rated|5[\s-]?star\b/i.test(question)) {
    intent = 'rating_query';
    retrievalStrategy = 'structured';
  } else if (/\brecommend|suggest|best\s+(book|product|item|option)\b/i.test(question)) {
    intent = 'recommendation';
    retrievalStrategy = 'hybrid_diverse';
  } else if (/\bsummarize|summary|overview|what is this website about|about this website\b/i.test(question)) {
    intent = 'summary';
    retrievalStrategy = 'multi_page_summary';
  } else if (
    (question.match(/\?/g) || []).length > 1 ||
    /\band\s+(also|what|how|where|when|who|which)\b/i.test(question)
  ) {
    intent = 'multi_part';
    retrievalStrategy = 'hybrid_diverse';
  } else if (/\bprice|cost|how much|rating|stock|available|availability\b/i.test(question)) {
    intent = 'product_lookup';
    retrievalStrategy = 'hybrid_rrf';
  } else if (/\blist|categories|category|catalog|catalogue|all\s+(books|products|items)\b/i.test(question)) {
    intent = 'catalog_lookup';
    retrievalStrategy = 'structured';
  } else if (/\btitle|name of (this|the) (website|site)|what website is this\b/i.test(question)) {
    intent = 'website_metadata';
    retrievalStrategy = 'structured';
  }

  const subQuestions = decomposeQuestion(question);
  if (subQuestions.length > 1) {
    intent = 'multi_part';
    retrievalStrategy = 'hybrid_diverse';
  }

  return {
    stage: 'question_analyzed',
    questionAnalysis: {
      intent,
      retrievalStrategy,
      subQuestions,
      needsRetrieval: true,
      nextAction: 'retrieval_agent',
      reason: `Classified intent as "${intent}" using strategy "${retrievalStrategy}" (${subQuestions.length} sub-question(s)).`,
    },
    completedSteps: ['question_agent'],
    messages: [
      makeAgentMessage(
        'question_agent',
        'retrieval_agent',
        'decision',
        `Classified question intent as "${intent}" (strategy=${retrievalStrategy}); routing to retrieval_agent.`
      ),
    ],
  };
};

module.exports = {
  questionAgentNode,
};
