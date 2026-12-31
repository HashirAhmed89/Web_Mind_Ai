import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { agentApi, getApiErrorMessage, isSafeExternalUrl, websiteApi } from '../services/api';
import { formatDateTime } from '../utils/formatters';
import Loading from '../components/Loading';
import PageHeader from '../components/PageHeader';
import BackButton from '../components/BackButton';
import StatusBadge, { getWebsiteDisplayStatus, isWebsiteActive } from '../components/StatusBadge';
import Toast from '../components/Toast';
import { ChatIcon, ExternalLinkIcon } from '../components/Icons';

const PIPELINE_STEPS = [
  { key: 'discovering', label: 'Discovering' },
  { key: 'crawling', label: 'Crawling' },
  { key: 'processing', label: 'Processing' },
  { key: 'generating_embeddings', label: 'Embeddings' },
  { key: 'ready', label: 'Ready' },
];

const getStepState = (stage, stepIndex) => {
  if (stage === 'ready' || stage === 'completed' || stage === 'partial_completed') return 'done';
  if (stage === 'failed' || stage === 'interrupted') return 'failed';
  const stageOrder = {
    pending: -1,
    queued: 0,
    discovering: 0,
    crawling: 1,
    extracting: 1,
    extracting_structured: 2,
    processing: 2,
    generating_embeddings: 3,
    ready: 4,
  };
  const currentIdx = stageOrder[stage] ?? -1;
  if (stepIndex < currentIdx) return 'done';
  if (stepIndex === currentIdx) return 'active';
  return 'pending';
};

export const WebsiteDetails = () => {
  const { id } = useParams();
  const navigate = useNavigate();

  const [website, setWebsite] = useState(null);
  const [pages, setPages] = useState([]);
  const [chunks, setChunks] = useState([]);
  const [structuredRecords, setStructuredRecords] = useState([]);
  const [progress, setProgress] = useState(null);
  const [embeddings, setEmbeddings] = useState(null);
  const [workflows, setWorkflows] = useState([]);
  const [runningAgent, setRunningAgent] = useState(false);
  const [requireApproval, setRequireApproval] = useState(false);
  const [activeTab, setActiveTab] = useState('pages');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retrying, setRetrying] = useState(false);
  const [toast, setToast] = useState({ message: '', type: 'success' });

  const loadDetails = useCallback(
    async ({ silent = false } = {}) => {
      if (!silent) {
        setLoading(true);
        setError('');
      }
      try {
        const [siteRes, contentRes, chunksRes, embedRes, progressRes, structuredRes, workflowsRes] = await Promise.all([
          websiteApi.getById(id),
          websiteApi.getContent(id).catch(() => ({ pages: [] })),
          websiteApi.getChunks(id).catch(() => ({ chunks: [] })),
          websiteApi.getEmbeddings(id).catch(() => null),
          websiteApi.getProgress(id).catch(() => null),
          websiteApi.getStructured(id, { limit: 100 }).catch(() => ({ records: [] })),
          agentApi.listWorkflows().catch(() => ({ workflows: [] })),
        ]);
        setWebsite(siteRes.website);
        setPages(Array.isArray(contentRes.pages) ? contentRes.pages : []);
        setChunks(Array.isArray(chunksRes.chunks) ? chunksRes.chunks : []);
        setEmbeddings(embedRes);
        setProgress(progressRes);
        setStructuredRecords(Array.isArray(structuredRes.records) ? structuredRes.records : []);
        const siteWorkflows = (Array.isArray(workflowsRes.workflows) ? workflowsRes.workflows : []).filter(
          (w) => String(w.website?._id || w.website) === String(id)
        );
        setWorkflows(siteWorkflows);
      } catch (err) {
        if (!silent) {
          setError(getApiErrorMessage(err, 'Unable to load website details.'));
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [id]
  );

  useEffect(() => {
    loadDetails();
  }, [loadDetails]);

  const currentStage = getWebsiteDisplayStatus(website);
  const activeProcessing =
    isWebsiteActive(website) || (currentStage === 'pending' && website?.status === 'pending');

  useEffect(() => {
    if (!website || !activeProcessing) return undefined;
    const timer = setInterval(() => {
      loadDetails({ silent: true });
    }, 3000);
    return () => clearInterval(timer);
  }, [website, activeProcessing, loadDetails]);

  const handleRetryProcessing = async () => {
    setRetrying(true);
    try {
      await websiteApi.crawl(id, { maxPages: 100, maxDepth: 4, concurrency: 3 });
      setToast({ message: 'Website-wide crawl started in the background.', type: 'success' });
      await loadDetails({ silent: true });
    } catch (err) {
      setToast({
        message: getApiErrorMessage(err, 'Failed to start crawl job.'),
        type: 'error',
      });
      await loadDetails({ silent: true });
    } finally {
      setRetrying(false);
    }
  };

  const handleRetryFailedPages = async () => {
    setRetrying(true);
    try {
      await websiteApi.retryFailed(id);
      setToast({ message: 'Retrying failed pages in the background.', type: 'success' });
      await loadDetails({ silent: true });
    } catch (err) {
      setToast({
        message: getApiErrorMessage(err, 'No failed pages available to retry.'),
        type: 'error',
      });
    } finally {
      setRetrying(false);
    }
  };

  const handleRunAgentWorkflow = async () => {
    setRunningAgent(true);
    setActiveTab('agents');
    try {
      const res = await agentApi.runWorkflow({
        websiteId: id,
        options: { requireApproval },
      });
      setToast({
        message: res.interrupted
          ? 'Agent workflow paused for human approval.'
          : `Agent workflow ${res.status}.`,
        type: res.status === 'failed' ? 'error' : 'success',
      });
      await loadDetails({ silent: true });
    } catch (err) {
      setToast({
        message: getApiErrorMessage(err, 'Failed to run agent workflow.'),
        type: 'error',
      });
    } finally {
      setRunningAgent(false);
    }
  };

  const handleApproveWorkflow = async (workflowId, approved) => {
    setRunningAgent(true);
    try {
      const res = await agentApi.approveWorkflow(workflowId, {
        approved,
        reason: approved ? 'Approved from Website Details UI' : 'Rejected from Website Details UI',
      });
      setToast({
        message: `Workflow ${res.status}.`,
        type: approved ? 'success' : 'warning',
      });
      await loadDetails({ silent: true });
    } catch (err) {
      setToast({
        message: getApiErrorMessage(err, 'Failed to submit workflow decision.'),
        type: 'error',
      });
    } finally {
      setRunningAgent(false);
    }
  };

  if (loading) {
    return (
      <div className="page-container">
        <Loading message="Loading website details..." />
      </div>
    );
  }

  if (error || !website) {
    return (
      <div className="page-container">
        <div className="alert alert-error" role="alert">
          <span>{error || 'Website not found.'}</span>
        </div>
        <button type="button" className="btn btn-secondary" onClick={() => navigate('/websites')}>
          Back to Websites
        </button>
      </div>
    );
  }

  const isReady = currentStage === 'ready' || currentStage === 'completed';
  const failedPagesCount = progress?.counts?.pagesFailed ?? website.pagesFailed ?? 0;
  const discoveredCount = progress?.counts?.pagesDiscovered ?? website.pagesDiscovered ?? pages.length;
  const structuredCount = progress?.counts?.structuredRecords ?? structuredRecords.length;
  const showCrawlBtn = !activeProcessing && !retrying;

  return (
    <div className="page-container">
      <PageHeader
        title={website.title || website.url}
        badge={<StatusBadge status={currentStage} />}
        subtitle={
          isSafeExternalUrl(website.url) ? (
            <a href={website.url} target="_blank" rel="noopener noreferrer">
              {website.url} <ExternalLinkIcon size={13} />
            </a>
          ) : (
            website.url
          )
        }
        back={<BackButton fallbackTo="/websites" label="Back" />}
        breadcrumbs={[
          { label: 'Dashboard', to: '/dashboard' },
          { label: 'Websites', to: '/websites' },
          { label: website.title || 'Details' },
        ]}
        actions={
          <>
            {failedPagesCount > 0 && !activeProcessing && (
              <button
                type="button"
                className="btn btn-secondary"
                disabled={retrying}
                onClick={handleRetryFailedPages}
              >
                Retry Failed ({failedPagesCount})
              </button>
            )}
            {showCrawlBtn && (
              <button
                type="button"
                className="btn btn-secondary"
                disabled={retrying}
                onClick={handleRetryProcessing}
              >
                {retrying ? 'Starting...' : isReady ? 'Re-crawl Website' : 'Start Crawl'}
              </button>
            )}
            <Link to={`/chat?websiteId=${website._id}`} className="btn btn-primary">
              <ChatIcon size={16} />
              Ask AI
            </Link>
          </>
        }
      />

      {website.errorMessage && (
        <div className="alert alert-error" role="alert">
          <span>Processing error: {website.errorMessage}</span>
        </div>
      )}

      <div className="card" style={{ marginBottom: 20 }}>
        <div className="card-header" style={{ marginBottom: 14 }}>
          <h2 className="card-title">Automatic Processing Pipeline</h2>
          <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
            {isReady
              ? 'Ready for AI chat'
              : currentStage === 'failed'
                ? 'Stopped on error — use Retry Processing to resume'
                : 'Processing automatically in the background...'}
          </span>
        </div>

        <div className="pipeline-steps">
          {PIPELINE_STEPS.map((step, idx) => {
            const state = getStepState(currentStage, idx);
            return (
              <div key={step.key} className={`pipeline-step ${state}`}>
                <span className="pipeline-step-dot" aria-hidden="true">
                  {state === 'done' ? '✓' : idx + 1}
                </span>
                <span className="pipeline-step-label">{step.label}</span>
              </div>
            );
          })}
        </div>
      </div>

      <div className="meta-grid">
        <div className="meta-item">
          <div className="meta-label">Discovered / Extracted</div>
          <div className="meta-value">{discoveredCount} / {pages.length}</div>
        </div>
        <div className="meta-item">
          <div className="meta-label">Structured Records</div>
          <div className="meta-value">{structuredCount}</div>
        </div>
        <div className="meta-item">
          <div className="meta-label">Text Chunks</div>
          <div className="meta-value">{chunks.length}</div>
        </div>
        <div className="meta-item">
          <div className="meta-label">Embeddings Ready</div>
          <div className="meta-value">
            {embeddings?.counts
              ? `${embeddings.counts.completed} / ${embeddings.counts.total}`
              : '0 / 0'}
          </div>
        </div>
        <div className="meta-item">
          <div className="meta-label">Last Crawled</div>
          <div className="meta-value" style={{ fontSize: '0.85rem' }}>
            {formatDateTime(website.lastCrawledAt || website.lastExtractedAt)}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'pages'}
            className={`tab-btn${activeTab === 'pages' ? ' active' : ''}`}
            onClick={() => setActiveTab('pages')}
          >
            Extracted Pages ({pages.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'structured'}
            className={`tab-btn${activeTab === 'structured' ? ' active' : ''}`}
            onClick={() => setActiveTab('structured')}
          >
            Structured Data ({structuredRecords.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'chunks'}
            className={`tab-btn${activeTab === 'chunks' ? ' active' : ''}`}
            onClick={() => setActiveTab('chunks')}
          >
            Text Chunks ({chunks.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'agents'}
            className={`tab-btn${activeTab === 'agents' ? ' active' : ''}`}
            onClick={() => setActiveTab('agents')}
          >
            Agent Workflows ({workflows.length})
          </button>
        </div>

        {activeTab === 'agents' ? (
          <div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
                marginBottom: 16,
              }}
            >
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: '0.88rem' }}>
                <input
                  type="checkbox"
                  checked={requireApproval}
                  onChange={(e) => setRequireApproval(e.target.checked)}
                  disabled={runningAgent}
                />
                Require human approval before running agents
              </label>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={runningAgent}
                onClick={handleRunAgentWorkflow}
              >
                {runningAgent ? 'Running Agents...' : 'Run Multi-Agent Workflow'}
              </button>
            </div>

            {workflows.length === 0 ? (
              <div className="empty-state">
                <h3>No agent workflow runs yet</h3>
                <p>Run the 9-node LangGraph multi-agent workflow to coordinate extraction, chunking, embeddings, and evaluation.</p>
              </div>
            ) : (
              workflows.map((wf) => (
                <div key={wf.workflowId} className="content-item">
                  <div className="content-item-header">
                    <div>
                      <div className="content-item-title">
                        {wf.workflowId} {wf.question ? `— "${wf.question}"` : '— Pipeline Run'}
                      </div>
                      <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                        Stage: {wf.stage} &middot; Steps: {(wf.completedSteps || []).join(' → ') || 'none'}
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <StatusBadge status={wf.status} />
                      {wf.status === 'awaiting_approval' && (
                        <>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={runningAgent}
                            onClick={() => handleApproveWorkflow(wf.workflowId, true)}
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={runningAgent}
                            onClick={() => handleApproveWorkflow(wf.workflowId, false)}
                          >
                            Reject
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  {Array.isArray(wf.messages) && wf.messages.length > 0 && (
                    <div className="content-item-body" style={{ fontSize: '0.82rem' }}>
                      {wf.messages.map((m, idx) => (
                        <div key={idx}>
                          <strong>{m.from}</strong> → {m.to}: {m.summary}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        ) : activeTab === 'structured' ? (
          structuredRecords.length === 0 ? (
            <div className="empty-state">
              <h3>No structured records extracted yet</h3>
              <p>Products, articles, documentation sections, tables, and policies appear here after crawling.</p>
            </div>
          ) : (
            structuredRecords.map((rec) => (
              <div key={rec._id} className="content-item">
                <div className="content-item-header">
                  <div>
                    <div className="content-item-title">{rec.title}</div>
                    <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>{rec.sourceUrl}</div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                    <span>{rec.recordType}</span>
                    {rec.priceText && (
                      <>
                        <span>&middot;</span>
                        <span>{rec.priceText}</span>
                      </>
                    )}
                    {rec.ratingNumeric != null && (
                      <>
                        <span>&middot;</span>
                        <span>{rec.ratingNumeric}/{rec.ratingMax || 5}</span>
                      </>
                    )}
                  </div>
                </div>
                {rec.description && <div className="content-item-body">{rec.description}</div>}
              </div>
            ))
          )
        ) : activeTab === 'pages' ? (
          pages.length === 0 ? (
            <div className="empty-state">
              <h3>{activeProcessing ? 'Extracting website content...' : 'No extracted pages yet'}</h3>
              <p>
                {activeProcessing
                  ? 'This page updates automatically as content extraction finishes.'
                  : 'Use Retry Processing above to run the automatic pipeline for this website.'}
              </p>
            </div>
          ) : (
            pages.map((page) => (
              <div key={page._id} className="content-item">
                <div className="content-item-header">
                  <div>
                    <div className="content-item-title">{page.title || 'Untitled page'}</div>
                    <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>{page.url}</div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                    <span>{page.wordCount ?? 0} words</span>
                    <span>&middot;</span>
                    <span>{page.renderMethod}</span>
                    {page.httpStatus && (
                      <>
                        <span>&middot;</span>
                        <span>HTTP {page.httpStatus}</span>
                      </>
                    )}
                  </div>
                </div>
                <div className="content-item-body">{page.rawText || 'No readable text extracted.'}</div>
              </div>
            ))
          )
        ) : chunks.length === 0 ? (
          <div className="empty-state">
            <h3>{activeProcessing ? 'Cleaning and chunking content...' : 'No text chunks available'}</h3>
            <p>
              {activeProcessing
                ? 'Chunks will appear here automatically once processing completes.'
                : 'Chunks are generated automatically after extraction succeeds.'}
            </p>
          </div>
        ) : (
          chunks.map((chunk) => (
            <div key={chunk._id} className="content-item">
              <div className="content-item-header">
                <div className="content-item-title">
                  Chunk #{chunk.chunkNumber}
                  {chunk.metadata?.title ? ` — ${chunk.metadata.title}` : ''}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                    {chunk.wordCount} words &middot; {chunk.charCount} chars
                  </span>
                  <StatusBadge status={chunk.embeddingStatus} />
                </div>
              </div>
              <div className="content-item-body">{chunk.content}</div>
            </div>
          ))
        )}
      </div>

      <Toast
        message={toast.message}
        type={toast.type}
        onClose={() => setToast({ message: '', type: 'success' })}
      />
    </div>
  );
};

export default WebsiteDetails;
