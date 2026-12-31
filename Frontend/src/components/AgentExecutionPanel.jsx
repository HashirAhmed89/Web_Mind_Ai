import { useState } from 'react';

const AGENT_LABELS = {
  website_agent: 'Website Coordinator',
  human_approval: 'Human Approval',
  extraction_agent: 'Content Extractor',
  processing_agent: 'Text Processor',
  embedding_agent: 'Vector Embedder',
  question_agent: 'Question Analyzer',
  retrieval_agent: 'Hybrid Retriever',
  answer_agent: 'Answer Generator',
  evaluation_agent: 'Grounding Evaluator',
};

const ORDERED_AGENTS = [
  'website_agent',
  'extraction_agent',
  'processing_agent',
  'embedding_agent',
  'question_agent',
  'retrieval_agent',
  'answer_agent',
  'evaluation_agent',
];

const STATUS_META = {
  running: { label: 'Running', cls: 'running' },
  retrying: { label: 'Retrying', cls: 'retrying' },
  completed: { label: 'Completed', cls: 'completed' },
  skipped: { label: 'Skipped', cls: 'skipped' },
  failed: { label: 'Failed', cls: 'failed' },
  pending: { label: 'Waiting', cls: 'pending' },
};

/**
 * Derive per-agent steps from either live SSE state or a persisted AgentWorkflowRun.
 */
export const buildAgentStepsFromRun = (run) => {
  if (!run) return [];
  const messages = Array.isArray(run.messages) ? run.messages : [];
  const completedSet = new Set(Array.isArray(run.completedSteps) ? run.completedSteps : []);
  const skipFlags = run.skipFlags || {};
  const retryCounts = run.retryCounts || {};
  const evalRes = run.results?.evaluation || null;

  return ORDERED_AGENTS.map((agent) => {
    const agentMsgs = messages.filter((m) => m.from === agent);
    const lastMsg = agentMsgs[agentMsgs.length - 1] || null;
    const retries = Number(retryCounts[agent] || 0);

    let status = 'pending';
    if (lastMsg?.type === 'error' || (agent === 'evaluation_agent' && evalRes && evalRes.passed === false)) {
      status = 'failed';
    } else if (
      lastMsg?.type === 'skipped' ||
      (agent === 'extraction_agent' && skipFlags.skipExtraction) ||
      (agent === 'processing_agent' && skipFlags.skipProcessing) ||
      (agent === 'embedding_agent' && skipFlags.skipEmbedding)
    ) {
      status = 'skipped';
    } else if (completedSet.has(agent) || lastMsg) {
      status = 'completed';
    }

    return {
      agent,
      label: AGENT_LABELS[agent] || agent,
      status,
      retries,
      summary: lastMsg?.summary || '',
    };
  }).filter((s) => s.status !== 'pending');
};

export const AgentExecutionPanel = ({
  steps = [],
  isLive = false,
  workflowId = '',
  evaluation = null,
  defaultExpanded = false,
}) => {
  const [expanded, setExpanded] = useState(defaultExpanded);

  if (!Array.isArray(steps) || steps.length === 0) return null;

  const runningStep = steps.find((s) => s.status === 'running' || s.status === 'retrying');
  const completedCount = steps.filter((s) => s.status === 'completed' || s.status === 'skipped').length;
  const failedCount = steps.filter((s) => s.status === 'failed').length;

  const headerSummary = isLive
    ? runningStep
      ? `Running ${runningStep.label}...`
      : 'Executing LangGraph agent workflow...'
    : failedCount > 0
      ? `Agent workflow finished with ${failedCount} issue(s)`
      : `LangGraph workflow · ${completedCount} agent steps`;

  return (
    <div className={`agent-panel${isLive ? ' live' : ''}`}>
      <button
        type="button"
        className="agent-panel-toggle"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
      >
        <div className="agent-panel-toggle-left">
          <span className={`agent-dot ${isLive ? 'running' : failedCount > 0 ? 'failed' : 'completed'}`} />
          <span className="agent-panel-title">{headerSummary}</span>
          {evaluation && typeof evaluation.groundedOverlap === 'number' && !isLive && (
            <span className={`agent-eval-pill ${evaluation.passed ? 'pass' : 'fail'}`}>
              {evaluation.isRefusal
                ? 'Safe Refusal'
                : evaluation.passed
                  ? `Grounded (${Math.round(evaluation.groundedOverlap * 100)}%)`
                  : 'Low Grounding'}
            </span>
          )}
        </div>
        <span className="agent-panel-chevron">{expanded ? 'Hide details ▲' : 'Show agents ▼'}</span>
      </button>

      {expanded && (
        <div className="agent-panel-body">
          {workflowId && (
            <div className="agent-wf-meta">
              Workflow ID: <code>{workflowId}</code>
            </div>
          )}
          <div className="agent-steps-list">
            {steps.map((step) => {
              const meta = STATUS_META[step.status] || STATUS_META.pending;
              return (
                <div key={step.agent} className={`agent-step-row status-${meta.cls}`}>
                  <div className="agent-step-header">
                    <span className="agent-step-name">{AGENT_LABELS[step.agent] || step.label || step.agent}</span>
                    <div className="agent-step-badges">
                      {step.retries > 0 && (
                        <span className="agent-retry-badge">Retries: {step.retries}</span>
                      )}
                      <span className={`agent-status-badge ${meta.cls}`}>{meta.label}</span>
                    </div>
                  </div>
                  {step.summary && <div className="agent-step-summary">{step.summary}</div>}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

export default AgentExecutionPanel;
