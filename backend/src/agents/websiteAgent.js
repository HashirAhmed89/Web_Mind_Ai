const { interrupt } = require('@langchain/langgraph');
const Website = require('../models/Website');
const ExtractedPage = require('../models/ExtractedPage');
const TextChunk = require('../models/TextChunk');
const { makeAgentMessage, nowIso } = require('./agentHelpers');

/**
 * Task 4: Website Agent
 * Inspects website & DB state, prevents unnecessary repeated operations (Task 15),
 * and coordinates the multi-agent pipeline.
 */
const websiteAgentNode = async (state) => {
  const website = await Website.findById(state.websiteId);
  if (!website) {
    return {
      stage: 'failed',
      halted: true,
      errors: [
        {
          agent: 'website_agent',
          attempt: 1,
          code: 'WEBSITE_NOT_FOUND',
          message: `Website ${state.websiteId} not found`,
          timestamp: nowIso(),
        },
      ],
      messages: [
        makeAgentMessage('website_agent', 'orchestrator', 'error', 'Website not found; halting workflow.'),
      ],
    };
  }

  if (String(website.user) !== String(state.userId)) {
    return {
      stage: 'failed',
      halted: true,
      errors: [
        {
          agent: 'website_agent',
          attempt: 1,
          code: 'FORBIDDEN_WEBSITE',
          message: 'User does not own the requested website',
          timestamp: nowIso(),
        },
      ],
      messages: [
        makeAgentMessage('website_agent', 'orchestrator', 'error', 'Ownership check failed.'),
      ],
    };
  }

  const [pagesCount, chunksCount, completedEmbeddings, pendingEmbeddings] = await Promise.all([
    ExtractedPage.countDocuments({ website: website._id }),
    TextChunk.countDocuments({ website: website._id }),
    TextChunk.countDocuments({ website: website._id, embeddingStatus: 'completed' }),
    TextChunk.countDocuments({ website: website._id, embeddingStatus: { $ne: 'completed' } }),
  ]);

  const opts = state.options || {};
  const skipExtraction = pagesCount > 0 && !opts.forceExtract;
  const skipProcessing = !opts.forceProcess && !opts.forceExtract && chunksCount > 0;
  const skipEmbedding =
    !opts.forceEmbed &&
    !opts.forceProcess &&
    !opts.forceExtract &&
    chunksCount > 0 &&
    pendingEmbeddings === 0;

  const requireApproval = Boolean(opts.requireApproval);

  return {
    stage: requireApproval ? 'awaiting_approval' : 'coordinating',
    websiteUrl: website.url,
    websiteTitle: website.title || website.url,
    websiteStatus: {
      exists: true,
      pagesExtracted: pagesCount,
      chunksCount,
      embeddedCount: completedEmbeddings,
      pendingEmbeddings,
    },
    skipFlags: {
      skipExtraction,
      skipProcessing,
      skipEmbedding,
    },
    approval: {
      required: requireApproval,
      approved: requireApproval ? null : true,
      reason: requireApproval ? 'Awaiting human approval before executing pipeline' : 'Auto-approved',
      reviewedBy: null,
      reviewedAt: null,
    },
    completedSteps: ['website_agent'],
    messages: [
      makeAgentMessage(
        'website_agent',
        requireApproval ? 'human_approval' : 'extraction_agent',
        'coordination_plan',
        `Coordinated ${website.url}: pages=${pagesCount}, chunks=${chunksCount}, embedded=${completedEmbeddings}. ` +
          `Skips => extract:${skipExtraction}, process:${skipProcessing}, embed:${skipEmbedding}.`,
        { skipExtraction, skipProcessing, skipEmbedding, requireApproval }
      ),
    ],
  };
};

/**
 * Task 16: Human Approval Gate using LangGraph interrupt()
 */
const humanApprovalNode = async (state) => {
  const decision = interrupt({
    type: 'human_approval_required',
    workflowId: state.workflowId,
    websiteId: state.websiteId,
    websiteUrl: state.websiteUrl,
    skipFlags: state.skipFlags,
    question: state.question || null,
    prompt: 'Approve execution of the WebMind AI multi-agent workflow?',
  });

  const approved = Boolean(decision && decision.approved === true);
  const reason =
    (decision && typeof decision.reason === 'string' && decision.reason.trim()) ||
    (approved ? 'Approved by user' : 'Rejected by user');

  if (!approved) {
    return {
      stage: 'rejected',
      halted: true,
      approval: {
        required: true,
        approved: false,
        reason,
        reviewedBy: decision?.reviewedBy || state.userId,
        reviewedAt: nowIso(),
      },
      completedSteps: ['human_approval'],
      messages: [
        makeAgentMessage('human_approval', 'orchestrator', 'rejected', `Workflow rejected: ${reason}`),
      ],
    };
  }

  return {
    stage: 'approved',
    halted: false,
    approval: {
      required: true,
      approved: true,
      reason,
      reviewedBy: decision?.reviewedBy || state.userId,
      reviewedAt: nowIso(),
    },
    completedSteps: ['human_approval'],
    messages: [
      makeAgentMessage('human_approval', 'extraction_agent', 'approved', `Human approval granted: ${reason}`),
    ],
  };
};

module.exports = {
  websiteAgentNode,
  humanApprovalNode,
};
