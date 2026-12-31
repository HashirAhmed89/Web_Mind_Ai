const { Annotation } = require('@langchain/langgraph');

const appendArrayReducer = (prev = [], next = []) => {
  const prevArr = Array.isArray(prev) ? prev : [];
  const nextArr = Array.isArray(next) ? next : [next];
  return [...prevArr, ...nextArr];
};

const mergeObjectReducer = (prev = {}, next = {}) => ({
  ...(prev || {}),
  ...(next || {}),
});

/**
 * Shared LangGraph Workflow State for Phase 8 Multi-Agent Coordination.
 */
const WorkflowState = Annotation.Root({
  workflowId: Annotation({ reducer: (_p, n) => n, default: () => '' }),
  userId: Annotation({ reducer: (_p, n) => n, default: () => '' }),
  websiteId: Annotation({ reducer: (_p, n) => n, default: () => '' }),
  websiteUrl: Annotation({ reducer: (_p, n) => n, default: () => '' }),
  websiteTitle: Annotation({ reducer: (_p, n) => n, default: () => '' }),
  question: Annotation({ reducer: (_p, n) => n, default: () => '' }),

  options: Annotation({
    reducer: mergeObjectReducer,
    default: () => ({
      forceExtract: false,
      forceProcess: false,
      forceEmbed: false,
      maxPages: 5,
      chunkSize: 800,
      chunkOverlap: 150,
      topK: 4,
      requireApproval: false,
      maxRetries: 2,
    }),
  }),

  stage: Annotation({ reducer: (_p, n) => n, default: () => 'initialized' }),
  halted: Annotation({ reducer: (_p, n) => Boolean(n), default: () => false }),

  websiteStatus: Annotation({
    reducer: mergeObjectReducer,
    default: () => ({
      exists: false,
      pagesExtracted: 0,
      chunksCount: 0,
      embeddedCount: 0,
      pendingEmbeddings: 0,
    }),
  }),

  skipFlags: Annotation({
    reducer: mergeObjectReducer,
    default: () => ({
      skipExtraction: false,
      skipProcessing: false,
      skipEmbedding: false,
    }),
  }),

  approval: Annotation({
    reducer: mergeObjectReducer,
    default: () => ({
      required: false,
      approved: null,
      reason: '',
      reviewedBy: null,
      reviewedAt: null,
    }),
  }),

  extractionResult: Annotation({ reducer: (_p, n) => n, default: () => null }),
  processingResult: Annotation({ reducer: (_p, n) => n, default: () => null }),
  embeddingResult: Annotation({ reducer: (_p, n) => n, default: () => null }),
  questionAnalysis: Annotation({ reducer: (_p, n) => n, default: () => null }),
  retrievalAttempts: Annotation({ reducer: (_p, n) => (typeof n === 'number' ? n : _p), default: () => 0 }),
  maxRetrievalAttempts: Annotation({ reducer: (_p, n) => (typeof n === 'number' ? n : _p), default: () => 2 }),
  retrievalValidation: Annotation({ reducer: (_p, n) => n, default: () => null }),
  retrievalResult: Annotation({ reducer: (_p, n) => n, default: () => null }),
  answerResult: Annotation({ reducer: (_p, n) => n, default: () => null }),
  evaluationAttempts: Annotation({ reducer: (_p, n) => (typeof n === 'number' ? n : _p), default: () => 0 }),
  evaluationRetryRequested: Annotation({ reducer: (_p, n) => Boolean(n), default: () => false }),
  evaluationResult: Annotation({ reducer: (_p, n) => n, default: () => null }),

  messages: Annotation({ reducer: appendArrayReducer, default: () => [] }),
  errors: Annotation({ reducer: appendArrayReducer, default: () => [] }),
  retryCounts: Annotation({ reducer: mergeObjectReducer, default: () => ({}) }),
  completedSteps: Annotation({ reducer: appendArrayReducer, default: () => [] }),
});

module.exports = {
  WorkflowState,
};
