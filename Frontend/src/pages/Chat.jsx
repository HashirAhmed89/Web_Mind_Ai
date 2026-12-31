import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { agentApi, getApiErrorMessage, isSafeExternalUrl, llmApi, websiteApi } from '../services/api';
import Loading from '../components/Loading';
import BackButton from '../components/BackButton';
import MarkdownMessage from '../components/MarkdownMessage';
import AgentExecutionPanel, { buildAgentStepsFromRun } from '../components/AgentExecutionPanel';
import { getWebsiteDisplayStatus } from '../components/StatusBadge';
import { ExternalLinkIcon, PlusIcon, SendIcon, SparkIcon } from '../components/Icons';

const isInsufficientInfoAnswer = (text) => {
  const lower = String(text || '').toLowerCase();
  return (
    lower.includes("couldn't find this information") ||
    lower.includes('could not find this information') ||
    lower.includes('do not have enough information') ||
    lower.includes("don't have enough information") ||
    lower.includes('not contain enough information')
  );
};

const STARTER_PROMPTS = [
  'What is this website about?',
  'Summarize the main topics or items on this website.',
  'List key products, services, or facts available here.',
];

export const Chat = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialWebsiteId = searchParams.get('websiteId') || '';

  const [websites, setWebsites] = useState([]);
  const [selectedWebsiteId, setSelectedWebsiteId] = useState(initialWebsiteId);
  const [loadingSites, setLoadingSites] = useState(true);
  const [sitesError, setSitesError] = useState('');

  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [validationError, setValidationError] = useState('');
  const [sending, setSending] = useState(false);
  const [liveWorkflowId, setLiveWorkflowId] = useState('');
  const [liveAgentSteps, setLiveAgentSteps] = useState([]);
  const [copiedId, setCopiedId] = useState(null);
  const [selectedProvider, setSelectedProvider] = useState('ollama');
  const [llmModels, setLlmModels] = useState({
    defaultProvider: 'ollama',
    gemini: 'gemini-3.5-flash-lite',
    geminiConfigured: false,
    ollama: 'webmind-qwen-finetuned',
    ollamaAvailable: false,
  });

  const submittingRef = useRef(false);
  const messagesEndRef = useRef(null);

  useEffect(() => {
    let active = true;
    llmApi
      .status()
      .then((res) => {
        if (!active || !res?.llm) return;
        const providers = res.llm.providers || {};
        const defaultProvider = res.llm.provider === 'gemini' ? 'gemini' : 'ollama';
        setLlmModels({
          defaultProvider,
          gemini: providers.gemini?.model || 'gemini-3.5-flash-lite',
          geminiConfigured: Boolean(providers.gemini?.configured),
          ollama: providers.ollama?.model || 'webmind-qwen-finetuned',
          ollamaAvailable: Boolean(providers.ollama?.configured),
        });
        setSelectedProvider(defaultProvider);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const loadWebsites = async () => {
      try {
        const data = await websiteApi.list();
        const list = Array.isArray(data.websites) ? data.websites : [];
        if (!active) return;
        setWebsites(list);

        if (initialWebsiteId && list.some((w) => w._id === initialWebsiteId)) {
          setSelectedWebsiteId(initialWebsiteId);
        } else if (!initialWebsiteId && list.length > 0) {
          setSelectedWebsiteId(list[0]._id);
        }
      } catch (err) {
        if (active) {
          setSitesError(getApiErrorMessage(err, 'Failed to load websites for chat.'));
        }
      } finally {
        if (active) setLoadingSites(false);
      }
    };
    loadWebsites();
    return () => {
      active = false;
    };
  }, [initialWebsiteId]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending, liveAgentSteps]);

  const selectedWebsite = websites.find((w) => w._id === selectedWebsiteId) || null;
  const activeModelName = selectedProvider === 'ollama' ? llmModels.ollama : llmModels.gemini;
  const activeProviderReady =
    selectedProvider === 'ollama' ? llmModels.ollamaAvailable : llmModels.geminiConfigured;

  const handleWebsiteChange = (e) => {
    const nextId = e.target.value;
    setSelectedWebsiteId(nextId);
    setValidationError('');
    if (nextId) {
      setSearchParams({ websiteId: nextId }, { replace: true });
    } else {
      setSearchParams({}, { replace: true });
    }
    setMessages([]);
  };

  const handleNewConversation = () => {
    setMessages([]);
    setInput('');
    setValidationError('');
    setLiveAgentSteps([]);
    setLiveWorkflowId('');
  };

  const handleCopy = async (msgId, text) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(msgId);
      setTimeout(() => {
        setCopiedId((prev) => (prev === msgId ? null : prev));
      }, 2000);
    } catch {
      // Clipboard API unavailable in some non-HTTPS contexts
    }
  };

  const upsertLiveStep = (agent, patch) => {
    setLiveAgentSteps((prev) => {
      const idx = prev.findIndex((s) => s.agent === agent);
      if (idx === -1) {
        return [...prev, { agent, label: agent, status: 'running', retries: 0, summary: '', ...patch }];
      }
      const next = [...prev];
      const existing = next[idx];
      const retries =
        patch.status === 'retrying' ? (existing.retries || 0) + 1 : existing.retries || 0;
      next[idx] = { ...existing, ...patch, retries };
      return next;
    });
  };

  const sendQuestion = async (rawQuestion) => {
    if (submittingRef.current) return;
    const question = String(rawQuestion || '').trim();

    if (!selectedWebsiteId) {
      setValidationError('Please select a website before asking a question.');
      return;
    }

    if (!question) {
      setValidationError('Please enter a question to send.');
      return;
    }

    if (question.length > 1000) {
      setValidationError('Question cannot exceed 1000 characters.');
      return;
    }

    submittingRef.current = true;
    setValidationError('');
    setInput('');
    setLiveAgentSteps([]);
    setLiveWorkflowId('');

    const userMsg = {
      id: `u_${Date.now()}`,
      role: 'user',
      text: question,
    };
    setMessages((prev) => [...prev, userMsg]);
    setSending(true);

    try {
      const targetModel = selectedProvider === 'ollama' ? llmModels.ollama : llmModels.gemini;

      const wfRes = await agentApi.streamWorkflow(
        {
          websiteId: selectedWebsiteId,
          question,
          options: {
            provider: selectedProvider,
            model: targetModel,
          },
        },
        (evt) => {
          if (evt.workflowId) setLiveWorkflowId(evt.workflowId);
          if (evt.type === 'agent_started' && evt.agent) {
            upsertLiveStep(evt.agent, { status: 'running' });
          } else if (evt.type === 'agent_update' && evt.agent) {
            upsertLiveStep(evt.agent, {
              status: evt.status || 'completed',
              summary: evt.summary || '',
            });
          }
        }
      );

      const run = wfRes?.run || {};
      const ans = run?.results?.answer || {};
      const rawAnswer = typeof ans.answer === 'string' ? ans.answer.trim() : '';
      const sources = Array.isArray(ans.sources) ? ans.sources : [];
      const usedProvider = ans.provider || selectedProvider;
      const usedModel = ans.model || targetModel;
      const finalSteps = buildAgentStepsFromRun(run);
      const evaluation = run?.results?.evaluation || null;

      if (!rawAnswer) {
        const errSummary =
          run?.errors?.[run.errors.length - 1]?.message ||
          'The LangGraph workflow completed without an answer. Please try again.';
        setMessages((prev) => [
          ...prev,
          {
            id: `e_${Date.now()}`,
            role: 'assistant',
            text: errSummary,
            isError: true,
            workflowId: wfRes?.workflowId || '',
            agentSteps: finalSteps,
            evaluation,
          },
        ]);
        return;
      }

      const insufficient = isInsufficientInfoAnswer(rawAnswer);
      const assistantMsg = {
        id: `a_${Date.now()}`,
        role: 'assistant',
        text: rawAnswer,
        sources,
        insufficient,
        provider: usedProvider,
        model: usedModel,
        workflowId: wfRes?.workflowId || '',
        agentSteps: finalSteps,
        evaluation,
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err) {
      const errorText = getApiErrorMessage(err, 'Unable to generate an answer right now. Please try again.');
      setMessages((prev) => [
        ...prev,
        {
          id: `e_${Date.now()}`,
          role: 'assistant',
          text: errorText,
          isError: true,
        },
      ]);
    } finally {
      submittingRef.current = false;
      setSending(false);
    }
  };

  const handleSend = (e) => {
    e.preventDefault();
    sendQuestion(input);
  };

  if (loadingSites) {
    return (
      <div className="page-container">
        <Loading message="Loading your websites..." />
      </div>
    );
  }

  return (
    <div className="chat-layout">
      <div className="chat-topbar">
        <div className="chat-topbar-left">
          <BackButton fallbackTo="/dashboard" label="Back" />
          <div className="chat-selector-wrap">
            <label htmlFor="chat-website-select">Website</label>
            <select
              id="chat-website-select"
              className="form-select"
              value={selectedWebsiteId}
              onChange={handleWebsiteChange}
              disabled={websites.length === 0 || sending}
            >
              {websites.length === 0 ? (
                <option value="">No websites available</option>
              ) : (
                <>
                  <option value="">Select a website...</option>
                  {websites.map((site) => {
                    const stage = getWebsiteDisplayStatus(site);
                    const displayStatus = stage === 'completed' ? 'ready' : stage.replace(/_/g, ' ');
                    return (
                      <option key={site._id} value={site._id}>
                        {site.title || site.url} ({displayStatus})
                      </option>
                    );
                  })}
                </>
              )}
            </select>
          </div>
        </div>

        <div className="chat-topbar-right">
          <div className="chat-selector-wrap chat-model-wrap">
            <label htmlFor="chat-model-select">Model</label>
            <select
              id="chat-model-select"
              className="form-select"
              value={selectedProvider}
              onChange={(e) => setSelectedProvider(e.target.value)}
              disabled={sending}
            >
              <option value="ollama">
                Fine-Tuned Qwen ({llmModels.ollama}){llmModels.ollamaAvailable ? '' : ' [Offline]'}
              </option>
              <option value="gemini">
                Gemini Fallback ({llmModels.gemini}){llmModels.geminiConfigured ? '' : ' [Not configured]'}
              </option>
            </select>
          </div>

          <span
            className={`model-status-pill ${activeProviderReady ? 'online' : 'offline'}`}
            title={`Provider: ${selectedProvider} | Model: ${activeModelName}`}
          >
            <span className="status-dot" />
            {selectedProvider === 'ollama' ? 'Ollama' : 'Gemini'} · {activeModelName}
          </span>

          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={handleNewConversation}
            disabled={messages.length === 0 || sending}
          >
            <PlusIcon size={15} />
            New Chat
          </button>
        </div>
      </div>

      {sitesError && (
        <div className="alert alert-error" role="alert">
          <span>{sitesError}</span>
        </div>
      )}

      {validationError && (
        <div className="alert alert-warning" role="alert">
          <span>{validationError}</span>
        </div>
      )}

      <div className="chat-messages" aria-live="polite">
        {websites.length === 0 ? (
          <div className="empty-state" style={{ margin: 'auto' }}>
            <h3>No websites found</h3>
            <p>Add a website URL and wait for automatic processing to complete before chatting.</p>
            <Link to="/websites" className="btn btn-primary">
              Go to Websites
            </Link>
          </div>
        ) : !selectedWebsite ? (
          <div className="empty-state" style={{ margin: 'auto' }}>
            <h3>Select a website to start chatting</h3>
            <p>Choose a website from the dropdown above to ask questions grounded in its content.</p>
          </div>
        ) : messages.length === 0 ? (
          <div className="chat-welcome">
            <div className="feature-icon" style={{ margin: '0 auto 14px' }}>
              <SparkIcon size={22} />
            </div>
            <h3>Ask anything about {selectedWebsite.title || selectedWebsite.url}</h3>
            <p>
              Every question runs through the mandatory LangGraph multi-agent workflow: intent analysis,
              hybrid retrieval, fine-tuned <strong>{activeModelName}</strong> answer generation, and
              grounding evaluation.
            </p>
            <div className="chat-starter-grid">
              {STARTER_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  className="chat-starter-chip"
                  onClick={() => sendQuestion(prompt)}
                  disabled={sending}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <div key={msg.id} className={`chat-bubble-row ${msg.role}`}>
              <div className="chat-role-row">
                <span className="chat-role">
                  {msg.role === 'user' ? (
                    'You'
                  ) : (
                    <>
                      <span>WebMind AI</span>
                      {msg.model && (
                        <span className="chat-model-badge">
                          {msg.provider ? `${msg.provider} · ` : ''}
                          {msg.model}
                        </span>
                      )}
                    </>
                  )}
                </span>
                {msg.role === 'assistant' && !msg.isError && (
                  <button
                    type="button"
                    className="chat-copy-btn"
                    onClick={() => handleCopy(msg.id, msg.text)}
                    aria-label="Copy answer"
                  >
                    {copiedId === msg.id ? 'Copied!' : 'Copy'}
                  </button>
                )}
              </div>

              <div
                className={`chat-bubble ${msg.role}${msg.isError ? ' error' : ''}${msg.insufficient ? ' insufficient' : ''}`}
              >
                {msg.role === 'assistant' && !msg.isError ? (
                  <MarkdownMessage content={msg.text} />
                ) : (
                  msg.text
                )}
              </div>

              {msg.role === 'assistant' && msg.insufficient && (
                <div className="insufficient-hint">
                  Tip: Try asking a question related to the indexed content, or inspect indexed pages on{' '}
                  <Link to={`/websites/${selectedWebsiteId}`}>Website Details</Link>.
                </div>
              )}

              {msg.role === 'assistant' && Array.isArray(msg.sources) && msg.sources.length > 0 && (
                <div className="sources-box">
                  <div className="sources-title">Retrieved Sources ({msg.sources.length})</div>
                  <ul className="sources-list">
                    {msg.sources.map((src, idx) => (
                      <li key={`${src.pageUrl || src.title || idx}-${idx}`} className="source-link-item">
                        {src.pageUrl && isSafeExternalUrl(src.pageUrl) ? (
                          <a href={src.pageUrl} target="_blank" rel="noopener noreferrer">
                            {src.title || src.pageUrl} <ExternalLinkIcon size={12} />
                          </a>
                        ) : (
                          <span>{src.title || 'Website Page'}</span>
                        )}
                        {src.chunkNumber != null && (
                          <span className="source-meta-inline">Chunk #{src.chunkNumber}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {msg.role === 'assistant' && Array.isArray(msg.agentSteps) && msg.agentSteps.length > 0 && (
                <AgentExecutionPanel
                  steps={msg.agentSteps}
                  workflowId={msg.workflowId}
                  evaluation={msg.evaluation}
                  defaultExpanded={false}
                />
              )}
            </div>
          ))
        )}

        {sending && (
          <div className="chat-bubble-row assistant live-processing">
            <div className="chat-role-row">
              <span className="chat-role">
                <span>WebMind AI</span>
                <span className="chat-model-badge">LangGraph Active · {activeModelName}</span>
              </span>
            </div>
            <div className="chat-bubble assistant chat-loading-bubble">
              <span className="spinner spinner-sm" aria-hidden="true" />
              <span>Agents are analyzing, retrieving evidence, and generating a grounded answer...</span>
            </div>
            <AgentExecutionPanel
              steps={liveAgentSteps}
              isLive={true}
              workflowId={liveWorkflowId}
              defaultExpanded={true}
            />
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      <form onSubmit={handleSend} className="chat-composer">
        <label htmlFor="chat-input" className="form-label" style={{ display: 'none' }}>
          Ask a question
        </label>
        <input
          id="chat-input"
          type="text"
          className="form-input"
          placeholder={
            selectedWebsite
              ? `Ask a question about ${selectedWebsite.title || 'this website'}...`
              : 'Select a website first...'
          }
          value={input}
          onChange={(e) => {
            setInput(e.target.value);
            if (validationError) setValidationError('');
          }}
          disabled={sending || websites.length === 0}
          maxLength={1000}
        />
        <button
          type="submit"
          className="btn btn-primary"
          disabled={sending || websites.length === 0 || !input.trim()}
        >
          <SendIcon size={16} />
          <span>{sending ? 'Processing...' : 'Send'}</span>
        </button>
      </form>
    </div>
  );
};

export default Chat;
