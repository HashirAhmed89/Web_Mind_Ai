const mongoose = require('mongoose');
const Website = require('../models/Website');
const AgentWorkflowRun = require('../models/AgentWorkflowRun');
const { runAgentWorkflow, resumeAgentWorkflow } = require('../agents/workflowGraph');

/**
 * Return Phase 8 multi-agent framework and architecture metadata.
 * GET /api/agents/architecture (Private)
 */
const getAgentArchitecture = async (_req, res) => {
  return res.status(200).json({
    success: true,
    framework: '@langchain/langgraph',
    agents: [
      { name: 'website_agent', role: 'Coordinates pipeline, checks DB state, sets skip flags' },
      { name: 'human_approval', role: 'Pauses workflow via LangGraph interrupt() for human approval' },
      { name: 'extraction_agent', role: 'Extracts website content with retry support' },
      { name: 'processing_agent', role: 'Cleans and chunks extracted text with retry support' },
      { name: 'embedding_agent', role: 'Generates and stores nomic-embed-text vectors' },
      { name: 'retrieval_agent', role: 'Retrieves top-K relevant chunks via cosine similarity' },
      { name: 'answer_agent', role: 'Generates grounded answer using configured Ollama LLM' },
      { name: 'evaluation_agent', role: 'Evaluates groundedness, refusal, and pipeline completion' },
    ],
    sequence: [
      'START',
      'website_agent',
      '[human_approval?]',
      'extraction_agent',
      'processing_agent',
      'embedding_agent',
      '[retrieval_agent -> answer_agent?]',
      'evaluation_agent',
      'END',
    ],
  });
};

/**
 * Start an automated multi-agent workflow run.
 * POST /api/agents/workflows/run (Private)
 */
const startAgentWorkflow = async (req, res, next) => {
  try {
    const { websiteId, question = '', options = {} } = req.body || {};

    if (!websiteId || !mongoose.Types.ObjectId.isValid(websiteId)) {
      return res.status(400).json({
        success: false,
        message: 'Valid websiteId is required',
      });
    }

    const website = await Website.findById(websiteId);
    if (!website) {
      return res.status(404).json({
        success: false,
        message: 'Website not found',
      });
    }

    if (String(website.user) !== String(req.user._id)) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not own this website.',
      });
    }

    const result = await runAgentWorkflow({
      userId: req.user._id,
      websiteId: website._id,
      question,
      options,
    });

    const statusCode = result.interrupted ? 202 : result.run.status === 'failed' ? 500 : 200;

    return res.status(statusCode).json({
      success: result.run.status !== 'failed',
      workflowId: result.workflowId,
      status: result.run.status,
      interrupted: result.interrupted,
      interruptPayload: result.interruptPayload,
      run: result.run,
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * Submit human approval or rejection to resume a paused workflow.
 * POST /api/agents/workflows/:workflowId/approve (Private)
 */
const approveAgentWorkflow = async (req, res, next) => {
  try {
    const { workflowId } = req.params;
    const { approved, reason = '' } = req.body || {};

    if (typeof approved !== 'boolean') {
      return res.status(400).json({
        success: false,
        message: 'Boolean field "approved" is required',
      });
    }

    const result = await resumeAgentWorkflow({
      workflowId,
      userId: req.user._id,
      approved,
      reason,
    });

    return res.status(200).json({
      success: result.run.status !== 'failed',
      workflowId: result.workflowId,
      status: result.run.status,
      interrupted: result.interrupted,
      run: result.run,
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * List user's multi-agent workflow runs.
 * GET /api/agents/workflows (Private)
 */
const listAgentWorkflows = async (req, res, next) => {
  try {
    const runs = await AgentWorkflowRun.find({ user: req.user._id })
      .sort({ createdAt: -1 })
      .limit(25);

    return res.status(200).json({
      success: true,
      count: runs.length,
      workflows: runs,
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * Get a single workflow run by workflowId.
 * GET /api/agents/workflows/:workflowId (Private)
 */
const getAgentWorkflowById = async (req, res, next) => {
  try {
    const run = await AgentWorkflowRun.findOne({ workflowId: req.params.workflowId });
    if (!run) {
      return res.status(404).json({
        success: false,
        message: 'Workflow run not found',
      });
    }

    if (String(run.user) !== String(req.user._id)) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not own this workflow run.',
      });
    }

    return res.status(200).json({
      success: true,
      workflow: run,
    });
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  getAgentArchitecture,
  startAgentWorkflow,
  approveAgentWorkflow,
  listAgentWorkflows,
  getAgentWorkflowById,
};
