const crypto = require('node:crypto');
const { StateGraph, START, END, Command, isInterrupted } = require('@langchain/langgraph');
const { WorkflowState } = require('./workflowState');
const { MongoCheckpointSaver } = require('./mongoCheckpointer');
const { websiteAgentNode, humanApprovalNode } = require('./websiteAgent');
const { extractionAgentNode } = require('./extractionAgent');
const { processingAgentNode } = require('./processingAgent');
const { embeddingAgentNode } = require('./embeddingAgent');
const { questionAgentNode } = require('./questionAgent');
const { retrievalAgentNode } = require('./retrievalAgent');
const { answerAgentNode } = require('./answerAgent');
const { evaluationAgentNode } = require('./evaluationAgent');
const AgentWorkflowRun = require('../models/AgentWorkflowRun');

const checkpointer = new MongoCheckpointSaver();
const activeWebsiteRuns = new Set();

const isWebsiteProcessing = (websiteId) => activeWebsiteRuns.has(String(websiteId));

const routeAfterWebsite = (state) => {
  if (state.halted) return END;
  if (state.approval?.required) return 'human_approval';
  return 'extraction_agent';
};

const routeAfterApproval = (state) => {
  if (state.halted || state.approval?.approved === false) return END;
  return 'extraction_agent';
};

const routeIfNotHalted = (nextNode) => (state) => {
  if (state.halted) return END;
  return nextNode;
};

const routeAfterEmbedding = (state) => {
  if (state.halted) return END;
  if (state.question && state.question.trim()) return 'question_agent';
  return 'evaluation_agent';
};

const routeAfterQuestion = (state) => {
  if (state.halted) return END;
  if (state.questionAnalysis?.needsRetrieval === false) {
    return state.questionAnalysis.nextAction === 'answer_agent' ? 'answer_agent' : 'evaluation_agent';
  }
  return 'retrieval_agent';
};

const routeAfterRetrieval = (state) => {
  if (state.halted) return END;
  if (
    state.retrievalValidation?.shouldRetry &&
    Number(state.retrievalAttempts || 0) < Number(state.maxRetrievalAttempts || 2)
  ) {
    return 'retrieval_agent';
  }
  return 'answer_agent';
};

const routeAfterEvaluation = (state) => {
  if (state.halted) return END;
  if (state.evaluationRetryRequested && Number(state.evaluationAttempts || 0) < 2) {
    return 'answer_agent';
  }
  return END;
};

/**
 * Build and compile the Phase 8 LangGraph multi-agent workflow with conditional routing.
 */
const buildWorkflowGraph = () => {
  const graph = new StateGraph(WorkflowState)
    .addNode('website_agent', websiteAgentNode)
    .addNode('human_approval', humanApprovalNode)
    .addNode('extraction_agent', extractionAgentNode)
    .addNode('processing_agent', processingAgentNode)
    .addNode('embedding_agent', embeddingAgentNode)
    .addNode('question_agent', questionAgentNode)
    .addNode('retrieval_agent', retrievalAgentNode)
    .addNode('answer_agent', answerAgentNode)
    .addNode('evaluation_agent', evaluationAgentNode)
    .addEdge(START, 'website_agent')
    .addConditionalEdges('website_agent', routeAfterWebsite, ['human_approval', 'extraction_agent', END])
    .addConditionalEdges('human_approval', routeAfterApproval, ['extraction_agent', END])
    .addConditionalEdges('extraction_agent', routeIfNotHalted('processing_agent'), ['processing_agent', END])
    .addConditionalEdges('processing_agent', routeIfNotHalted('embedding_agent'), ['embedding_agent', END])
    .addConditionalEdges('embedding_agent', routeAfterEmbedding, ['question_agent', 'evaluation_agent', END])
    .addConditionalEdges('question_agent', routeAfterQuestion, ['retrieval_agent', 'answer_agent', 'evaluation_agent', END])
    .addConditionalEdges('retrieval_agent', routeAfterRetrieval, ['retrieval_agent', 'answer_agent', END])
    .addConditionalEdges('answer_agent', routeIfNotHalted('evaluation_agent'), ['evaluation_agent', END])
    .addConditionalEdges('evaluation_agent', routeAfterEvaluation, ['answer_agent', END]);

  return graph.compile({ checkpointer });
};

const compiledWorkflow = buildWorkflowGraph();

const persistWorkflowState = async ({ workflowId, userId, websiteId, question, options, resultState, interrupted }) => {
  const evalFailed = Boolean(resultState.evaluationResult && resultState.evaluationResult.passed === false);
  const status = interrupted
    ? 'awaiting_approval'
    : resultState.stage === 'rejected'
      ? 'rejected'
      : resultState.stage === 'failed' || resultState.halted || evalFailed
        ? 'failed'
        : 'completed';

  const payload = {
    workflowId,
    user: userId,
    website: websiteId,
    question: question || '',
    stage: interrupted ? 'awaiting_approval' : resultState.stage || status,
    status,
    options: options || {},
    skipFlags: resultState.skipFlags || {},
    approval: resultState.approval || {},
    completedSteps: resultState.completedSteps || [],
    retryCounts: resultState.retryCounts || {},
    errors: resultState.errors || [],
    messages: resultState.messages || [],
    results: {
      websiteStatus: resultState.websiteStatus || null,
      extraction: resultState.extractionResult || null,
      processing: resultState.processingResult || null,
      embedding: resultState.embeddingResult || null,
      questionAnalysis: resultState.questionAnalysis || null,
      retrieval: resultState.retrievalResult || null,
      retrievalValidation: resultState.retrievalValidation || null,
      answer: resultState.answerResult || null,
      evaluation: resultState.evaluationResult || null,
    },
  };

  return AgentWorkflowRun.findOneAndUpdate({ workflowId }, payload, {
    upsert: true,
    returnDocument: 'after',
    setDefaultsOnInsert: true,
  });
};

/**
 * Start a new automated multi-agent workflow run.
 * Optionally accepts `onEvent(event)` to stream real-time LangGraph node transitions.
 */
const prepareWorkflowExecution = ({ userId, websiteId, question = '', options = {} }) => {
  const workflowId = `wf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const config = { configurable: { thread_id: workflowId } };

  const MODEL_NAME_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,100}$/;
  const safeMaxPages = Math.min(Math.max(Number(options.maxPages) || 5, 1), 20);
  const safeChunkSize = Math.min(Math.max(Number(options.chunkSize) || 800, 100), 4000);
  const rawOverlap = options.chunkOverlap !== undefined ? Number(options.chunkOverlap) : 150;
  const safeChunkOverlap = Number.isFinite(rawOverlap)
    ? Math.min(Math.max(rawOverlap, 0), safeChunkSize - 1)
    : 150;
  const safeTopK = Math.min(Math.max(Number(options.topK) || 6, 1), 20);
  const rawRetries = options.maxRetries !== undefined ? Number(options.maxRetries) : 2;
  const safeMaxRetries = Number.isFinite(rawRetries) ? Math.min(Math.max(Math.round(rawRetries), 0), 3) : 2;
  const safeModel =
    typeof options.model === 'string' && MODEL_NAME_REGEX.test(options.model.trim())
      ? options.model.trim()
      : undefined;
  const rawProvider = typeof options.provider === 'string' ? options.provider.trim().toLowerCase() : '';
  const safeProvider = rawProvider === 'gemini' || rawProvider === 'ollama' ? rawProvider : undefined;

  const initialInput = {
    workflowId,
    userId: String(userId),
    websiteId: String(websiteId),
    question: String(question || '').trim().slice(0, 1000),
    options: {
      forceExtract: Boolean(options.forceExtract),
      forceProcess: Boolean(options.forceProcess),
      forceEmbed: Boolean(options.forceEmbed),
      maxPages: safeMaxPages,
      chunkSize: safeChunkSize,
      chunkOverlap: safeChunkOverlap,
      topK: safeTopK,
      requireApproval: Boolean(options.requireApproval),
      maxRetries: safeMaxRetries,
      provider: safeProvider,
      model: safeModel,
      temperature: options.temperature,
      maxTokens: options.maxTokens,
      useJsFallback: Boolean(options.useJsFallback),
    },
  };

  return { workflowId, config, initialInput };
};

const deriveNodeStatus = (nodeName, update) => {
  if (!update || typeof update !== 'object') return 'completed';
  if (update.halted || update.stage === 'failed' || update.stage === 'evaluation_failed') return 'failed';
  if (update.stage && String(update.stage).endsWith('_skipped')) return 'skipped';
  const resultMap = {
    extraction_agent: update.extractionResult,
    processing_agent: update.processingResult,
    embedding_agent: update.embeddingResult,
    retrieval_agent: update.retrievalResult,
    answer_agent: update.answerResult,
  };
  if (resultMap[nodeName]?.skipped) return 'skipped';
  if (update.stage === 'retrieval_retry' || update.stage === 'evaluation_retry') return 'retrying';
  return 'completed';
};

const runAgentWorkflow = async ({ userId, websiteId, question = '', options = {}, onEvent = null }) => {
  const siteKey = String(websiteId);
  const isPipelineRun = !String(question || '').trim();
  if (isPipelineRun && activeWebsiteRuns.has(siteKey)) {
    const err = new Error('A processing workflow is already running for this website');
    err.statusCode = 409;
    err.code = 'WORKFLOW_ALREADY_RUNNING';
    throw err;
  }

  if (isPipelineRun) {
    activeWebsiteRuns.add(siteKey);
  }

  const { workflowId, config, initialInput } = prepareWorkflowExecution({ userId, websiteId, question, options });

  try {
    let output;
    if (typeof onEvent === 'function') {
      onEvent({ type: 'workflow_started', workflowId, question: initialInput.question });
      onEvent({ type: 'agent_started', workflowId, agent: 'website_agent' });

      const stream = await compiledWorkflow.stream(initialInput, { ...config, streamMode: 'updates' });
      for await (const chunk of stream) {
        if (!chunk || typeof chunk !== 'object') continue;
        for (const [nodeName, update] of Object.entries(chunk)) {
          if (nodeName === '__interrupt__') continue;
          const status = deriveNodeStatus(nodeName, update);
          const lastMsg = Array.isArray(update?.messages) ? update.messages[update.messages.length - 1] : null;
          onEvent({
            type: 'agent_update',
            workflowId,
            agent: nodeName,
            status,
            stage: update?.stage || null,
            summary: lastMsg?.summary || '',
            nextAgent: lastMsg?.to && lastMsg.to !== 'orchestrator' ? lastMsg.to : null,
            timestamp: new Date().toISOString(),
          });
          if (lastMsg?.to && lastMsg.to !== 'orchestrator' && !update?.halted) {
            onEvent({ type: 'agent_started', workflowId, agent: lastMsg.to });
          }
        }
      }
      const snapshot = await compiledWorkflow.getState(config);
      output = snapshot?.values || {};
    } else {
      output = await compiledWorkflow.invoke(initialInput, config);
    }

    const interrupted = isInterrupted(output);
    const runDoc = await persistWorkflowState({
      workflowId,
      userId,
      websiteId,
      question,
      options: initialInput.options,
      resultState: output,
      interrupted,
    });

    const resultPayload = {
      workflowId,
      interrupted,
      interruptPayload: interrupted ? output.__interrupt__?.[0]?.value || null : null,
      run: runDoc,
    };

    if (typeof onEvent === 'function') {
      onEvent({
        type: 'workflow_completed',
        workflowId,
        status: runDoc.status,
        interrupted,
        run: runDoc,
      });
    }

    return resultPayload;
  } finally {
    if (isPipelineRun) {
      activeWebsiteRuns.delete(siteKey);
    }
  }
};

/**
 * Trigger the existing LangGraph processing pipeline asynchronously in the background
 * without blocking the HTTP response. Duplicate concurrent runs are skipped safely.
 */
const triggerAutoProcessing = (userId, websiteId, options = {}) => {
  if (process.env.DISABLE_AUTO_PROCESS === 'true') {
    return false;
  }

  const siteKey = String(websiteId);
  if (activeWebsiteRuns.has(siteKey)) {
    return false;
  }

  setImmediate(() => {
    runAgentWorkflow({
      userId,
      websiteId,
      question: '',
      options: {
        maxPages: 5,
        maxRetries: 2,
        ...options,
      },
    }).catch((err) => {
      if (err.code !== 'WORKFLOW_ALREADY_RUNNING') {
        console.error(`[AutoProcess] Website ${siteKey} failed: ${err.message}`);
      }
    });
  });

  return true;
};

/**
 * Resume an interrupted workflow after human approval/rejection.
 */
const resumeAgentWorkflow = async ({ workflowId, userId, approved, reason = '' }) => {
  const existing = await AgentWorkflowRun.findOne({ workflowId });
  if (!existing) {
    const err = new Error('Workflow run not found');
    err.statusCode = 404;
    err.code = 'WORKFLOW_NOT_FOUND';
    throw err;
  }

  if (String(existing.user) !== String(userId)) {
    const err = new Error('Access denied. You do not own this workflow run.');
    err.statusCode = 403;
    err.code = 'FORBIDDEN_WORKFLOW';
    throw err;
  }

  if (existing.status !== 'awaiting_approval') {
    const err = new Error(`Workflow is not awaiting approval (current status: ${existing.status})`);
    err.statusCode = 400;
    err.code = 'WORKFLOW_NOT_AWAITING_APPROVAL';
    throw err;
  }

  const config = { configurable: { thread_id: workflowId } };
  const output = await compiledWorkflow.invoke(
    new Command({
      resume: {
        approved: Boolean(approved),
        reason: String(reason || ''),
        reviewedBy: String(userId),
      },
    }),
    config
  );

  const interrupted = isInterrupted(output);
  const runDoc = await persistWorkflowState({
    workflowId,
    userId: existing.user,
    websiteId: existing.website,
    question: existing.question,
    options: existing.options,
    resultState: output,
    interrupted,
  });

  return {
    workflowId,
    interrupted,
    run: runDoc,
  };
};

module.exports = {
  buildWorkflowGraph,
  runAgentWorkflow,
  resumeAgentWorkflow,
  triggerAutoProcessing,
  isWebsiteProcessing,
};
