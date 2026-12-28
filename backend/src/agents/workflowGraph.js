const crypto = require('node:crypto');
const { StateGraph, START, END, MemorySaver, Command, isInterrupted } = require('@langchain/langgraph');
const { WorkflowState } = require('./workflowState');
const { websiteAgentNode, humanApprovalNode } = require('./websiteAgent');
const { extractionAgentNode } = require('./extractionAgent');
const { processingAgentNode } = require('./processingAgent');
const { embeddingAgentNode } = require('./embeddingAgent');
const { retrievalAgentNode } = require('./retrievalAgent');
const { answerAgentNode } = require('./answerAgent');
const { evaluationAgentNode } = require('./evaluationAgent');
const AgentWorkflowRun = require('../models/AgentWorkflowRun');

const checkpointer = new MemorySaver();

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
  if (state.question && state.question.trim()) return 'retrieval_agent';
  return 'evaluation_agent';
};

/**
 * Build and compile the Phase 8 LangGraph multi-agent workflow.
 */
const buildWorkflowGraph = () => {
  const graph = new StateGraph(WorkflowState)
    .addNode('website_agent', websiteAgentNode)
    .addNode('human_approval', humanApprovalNode)
    .addNode('extraction_agent', extractionAgentNode)
    .addNode('processing_agent', processingAgentNode)
    .addNode('embedding_agent', embeddingAgentNode)
    .addNode('retrieval_agent', retrievalAgentNode)
    .addNode('answer_agent', answerAgentNode)
    .addNode('evaluation_agent', evaluationAgentNode)
    .addEdge(START, 'website_agent')
    .addConditionalEdges('website_agent', routeAfterWebsite, ['human_approval', 'extraction_agent', END])
    .addConditionalEdges('human_approval', routeAfterApproval, ['extraction_agent', END])
    .addConditionalEdges('extraction_agent', routeIfNotHalted('processing_agent'), ['processing_agent', END])
    .addConditionalEdges('processing_agent', routeIfNotHalted('embedding_agent'), ['embedding_agent', END])
    .addConditionalEdges('embedding_agent', routeAfterEmbedding, ['retrieval_agent', 'evaluation_agent', END])
    .addConditionalEdges('retrieval_agent', routeIfNotHalted('answer_agent'), ['answer_agent', END])
    .addConditionalEdges('answer_agent', routeIfNotHalted('evaluation_agent'), ['evaluation_agent', END])
    .addEdge('evaluation_agent', END);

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
      retrieval: resultState.retrievalResult || null,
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
 */
const runAgentWorkflow = async ({ userId, websiteId, question = '', options = {} }) => {
  const workflowId = `wf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const config = { configurable: { thread_id: workflowId } };

  const initialInput = {
    workflowId,
    userId: String(userId),
    websiteId: String(websiteId),
    question: String(question || ''),
    options: {
      forceExtract: Boolean(options.forceExtract),
      forceProcess: Boolean(options.forceProcess),
      forceEmbed: Boolean(options.forceEmbed),
      maxPages: Number(options.maxPages) || 5,
      chunkSize: Number(options.chunkSize) || 800,
      chunkOverlap: Number(options.chunkOverlap) || 150,
      topK: Number(options.topK) || 4,
      requireApproval: Boolean(options.requireApproval),
      maxRetries: options.maxRetries !== undefined ? Number(options.maxRetries) : 2,
      model: options.model || undefined,
      temperature: options.temperature,
      maxTokens: options.maxTokens,
      useJsFallback: Boolean(options.useJsFallback),
    },
  };

  const output = await compiledWorkflow.invoke(initialInput, config);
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

  return {
    workflowId,
    interrupted,
    interruptPayload: interrupted ? output.__interrupt__?.[0]?.value || null : null,
    run: runDoc,
  };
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
};
