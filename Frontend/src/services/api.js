import axios from 'axios';

export const TOKEN_STORAGE_KEY = 'webmind_auth_token';

const rawApiBase = import.meta.env.VITE_API_BASE_URL;
const API_BASE_URL = (rawApiBase !== undefined ? rawApiBase : 'http://localhost:3000').replace(/\/+$/, '');

let unauthorizedHandler = null;

export const setUnauthorizedHandler = (handler) => {
  unauthorizedHandler = handler;
};

export const getStoredToken = () => {
  try {
    return window.localStorage.getItem(TOKEN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
};

export const setStoredToken = (token) => {
  try {
    if (token) {
      window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      window.localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors (e.g., private browsing restrictions)
  }
};

/**
 * Only allow http/https external links to prevent javascript: or data: URI injection.
 */
export const isSafeExternalUrl = (rawUrl) => {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
};

export const getApiErrorMessage = (error, fallback = 'Something went wrong. Please try again.') => {
  if (error?.response?.data?.message) {
    return error.response.data.message;
  }
  if (error?.code === 'ECONNABORTED') {
    return 'Request timed out. The server took too long to respond.';
  }
  if (error?.message === 'Network Error') {
    return 'Unable to reach the WebMind AI backend server. Please verify it is running.';
  }
  return error?.message || fallback;
};

const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 60000,
  headers: {
    'Content-Type': 'application/json',
  },
});

api.interceptors.request.use((config) => {
  const token = getStoredToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

api.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error?.response?.status;
    const requestUrl = String(error?.config?.url || '');
    const isAuthAttempt =
      requestUrl.includes('/api/auth/login') || requestUrl.includes('/api/auth/register');

    if (status === 401 && !isAuthAttempt) {
      setStoredToken('');
      if (typeof unauthorizedHandler === 'function') {
        unauthorizedHandler();
      }
    }
    return Promise.reject(error);
  }
);

export const authApi = {
  register: (payload) => api.post('/api/auth/register', payload).then((r) => r.data),
  login: (payload) => api.post('/api/auth/login', payload).then((r) => r.data),
  me: () => api.get('/api/auth/me').then((r) => r.data),
};

export const websiteApi = {
  list: () => api.get('/api/websites').then((r) => r.data),
  getById: (id) => api.get(`/api/websites/${id}`).then((r) => r.data),
  create: (payload) => api.post('/api/websites', payload).then((r) => r.data),
  remove: (id) => api.delete(`/api/websites/${id}`).then((r) => r.data),
  extract: (id, options = {}) => api.post(`/api/websites/${id}/extract`, options, { timeout: 120000 }).then((r) => r.data),
  getContent: (id) => api.get(`/api/websites/${id}/content`).then((r) => r.data),
  crawl: (id, options = {}) => api.post(`/api/websites/${id}/crawl`, options).then((r) => r.data),
  getProgress: (id) => api.get(`/api/websites/${id}/progress`).then((r) => r.data),
  retryFailed: (id) => api.post(`/api/websites/${id}/retry-failed`).then((r) => r.data),
  getStructured: (id, params = {}) => api.get(`/api/websites/${id}/structured`, { params }).then((r) => r.data),
  process: (id, options = {}) => api.post(`/api/websites/${id}/process`, options).then((r) => r.data),
  getChunks: (id) => api.get(`/api/websites/${id}/chunks`).then((r) => r.data),
  embed: (id, options = {}) => api.post(`/api/websites/${id}/embed`, options, { timeout: 180000 }).then((r) => r.data),
  getEmbeddings: (id) => api.get(`/api/websites/${id}/embeddings`).then((r) => r.data),
  ask: (id, payload) => api.post(`/api/websites/${id}/ask`, payload, { timeout: 120000 }).then((r) => r.data),
};

export const llmApi = {
  status: () => api.get('/api/llm/status').then((r) => r.data),
};

export const agentApi = {
  architecture: () => api.get('/api/agents/architecture').then((r) => r.data),
  runWorkflow: (payload) => api.post('/api/agents/workflows/run', payload, { timeout: 180000 }).then((r) => r.data),
  streamWorkflow: async (payload, onEvent) => {
    const token = getStoredToken();
    const res = await fetch(`${API_BASE_URL}/api/agents/workflows/stream`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(payload),
    });

    if (res.status === 401) {
      setStoredToken('');
      if (typeof unauthorizedHandler === 'function') {
        unauthorizedHandler();
      }
      throw new Error('Your session has expired. Please sign in again.');
    }

    if (!res.ok) {
      let msg = 'Unable to run agent workflow.';
      try {
        const errBody = await res.json();
        if (errBody?.message) msg = errBody.message;
      } catch {
        // ignore JSON parse error
      }
      throw new Error(msg);
    }

    if (!res.body) {
      throw new Error('Streaming response is not supported by this browser.');
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finalResult = null;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const parts = buffer.split('\n\n');
      buffer = parts.pop() || '';

      for (const part of parts) {
        const line = part
          .split('\n')
          .find((l) => l.startsWith('data: '));
        if (!line) continue;
        try {
          const evt = JSON.parse(line.slice(6));
          if (typeof onEvent === 'function') {
            onEvent(evt);
          }
          if (evt.type === 'workflow_error') {
            throw new Error(evt.message || 'Agent workflow failed.');
          }
          if (evt.type === 'workflow_completed') {
            finalResult = evt;
          }
        } catch (parseErr) {
          if (parseErr instanceof SyntaxError) continue;
          throw parseErr;
        }
      }
    }

    return finalResult;
  },
  approveWorkflow: (workflowId, payload) =>
    api.post(`/api/agents/workflows/${workflowId}/approve`, payload, { timeout: 180000 }).then((r) => r.data),
  listWorkflows: () => api.get('/api/agents/workflows').then((r) => r.data),
  getWorkflowById: (workflowId) => api.get(`/api/agents/workflows/${workflowId}`).then((r) => r.data),
};

export default api;
