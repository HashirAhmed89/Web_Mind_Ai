const axios = require('axios');

const DEFAULT_TIMEOUT_MS = 30000;
const DEFAULT_TEMPERATURE = 0.2;
const DEFAULT_MAX_TOKENS = 512;

const getLlmConfig = () => {
  const provider = (process.env.LLM_PROVIDER || 'openai_compatible').trim().toLowerCase();
  const model = (process.env.LLM_MODEL || 'Qwen/Qwen2.5-3B-Instruct').trim();
  const baseUrl = (process.env.LLM_BASE_URL || 'https://router.huggingface.co/v1').trim().replace(/\/+$/, '');
  const ollamaBaseUrl = (process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').trim().replace(/\/+$/, '');
  const apiKey = (process.env.LLM_API_KEY || '').trim();
  const timeoutMs = Number(process.env.LLM_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
  const temperature =
    process.env.LLM_TEMPERATURE !== undefined && process.env.LLM_TEMPERATURE !== ''
      ? Number(process.env.LLM_TEMPERATURE)
      : DEFAULT_TEMPERATURE;
  const maxTokens = Number(process.env.LLM_MAX_TOKENS) || DEFAULT_MAX_TOKENS;

  return {
    provider,
    model,
    baseUrl,
    ollamaBaseUrl,
    apiKey,
    timeoutMs,
    temperature,
    maxTokens,
  };
};

const createLlmError = (message, statusCode, code) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
};

/**
 * Build grounded system and user messages for website-based question answering.
 */
const buildWebsiteQaMessages = ({ question, websiteTitle, websiteUrl, context }) => {
  const systemPrompt = [
    'You are WebMind AI, a helpful and accurate website question-answering assistant.',
    'Answer the user question using ONLY the provided website context.',
    'If the provided context does not contain enough information to answer the question, clearly state: "I do not have enough information in the provided website content to answer this question."',
    'Do not invent facts, URLs, or details outside the context. Keep answers clear and concise.',
  ].join(' ');

  const contextSection = context && context.trim()
    ? context.trim()
    : 'No website context provided.';

  const userPrompt = [
    websiteTitle ? `Website Title: ${websiteTitle}` : null,
    websiteUrl ? `Website URL: ${websiteUrl}` : null,
    '',
    'Website Context:',
    contextSection,
    '',
    `Question: ${question.trim()}`,
  ]
    .filter((line) => line !== null)
    .join('\n');

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ];
};

/**
 * Call the configured LLM provider (openai_compatible or ollama) and return normalized output.
 */
const generateChatCompletion = async ({
  messages,
  temperature,
  maxTokens,
  timeoutMs,
  configOverride = {},
}) => {
  const config = { ...getLlmConfig(), ...configOverride };
  const resolvedTemp = temperature !== undefined ? Number(temperature) : config.temperature;
  const resolvedMaxTokens = maxTokens !== undefined ? Number(maxTokens) : config.maxTokens;
  const resolvedTimeout = timeoutMs !== undefined ? Number(timeoutMs) : config.timeoutMs;

  if (!Array.isArray(messages) || messages.length === 0) {
    throw createLlmError('Messages array is required for LLM completion', 400, 'INVALID_PROMPT');
  }

  try {
    if (config.provider === 'ollama') {
      const response = await axios.post(
        `${config.ollamaBaseUrl}/api/chat`,
        {
          model: config.model,
          messages,
          stream: false,
          options: {
            temperature: resolvedTemp,
            num_predict: resolvedMaxTokens,
          },
        },
        {
          timeout: resolvedTimeout,
          headers: { 'Content-Type': 'application/json' },
        }
      );

      const content = response.data?.message?.content;
      if (!content || typeof content !== 'string') {
        throw createLlmError('LLM returned an empty or malformed response', 502, 'LLM_INVALID_RESPONSE');
      }

      return {
        provider: 'ollama',
        model: response.data?.model || config.model,
        reply: content.trim(),
        usage: {
          promptTokens: response.data?.prompt_eval_count ?? null,
          completionTokens: response.data?.eval_count ?? null,
        },
      };
    }

    if (config.provider === 'openai_compatible') {
      if (!config.apiKey) {
        throw createLlmError(
          'LLM_API_KEY is not configured. Set LLM_API_KEY in .env or switch LLM_PROVIDER=ollama.',
          503,
          'LLM_NOT_CONFIGURED'
        );
      }

      const response = await axios.post(
        `${config.baseUrl}/chat/completions`,
        {
          model: config.model,
          messages,
          temperature: resolvedTemp,
          max_tokens: resolvedMaxTokens,
        },
        {
          timeout: resolvedTimeout,
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${config.apiKey}`,
          },
        }
      );

      const content = response.data?.choices?.[0]?.message?.content;
      if (!content || typeof content !== 'string') {
        throw createLlmError('LLM returned an empty or malformed response', 502, 'LLM_INVALID_RESPONSE');
      }

      return {
        provider: 'openai_compatible',
        model: response.data?.model || config.model,
        reply: content.trim(),
        usage: response.data?.usage || null,
      };
    }

    throw createLlmError(`Unsupported LLM_PROVIDER: ${config.provider}`, 400, 'UNSUPPORTED_LLM_PROVIDER');
  } catch (error) {
    if (error.statusCode && error.code) {
      throw error;
    }

    if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
      throw createLlmError(`LLM request timed out after ${resolvedTimeout}ms`, 504, 'LLM_TIMEOUT');
    }

    if (error.code === 'ECONNREFUSED' || error.code === 'ENOTFOUND' || error.code === 'EAI_AGAIN') {
      throw createLlmError(
        `LLM service is unavailable at ${config.provider === 'ollama' ? config.ollamaBaseUrl : config.baseUrl}`,
        503,
        'LLM_UNAVAILABLE'
      );
    }

    if (error.response) {
      const upstreamStatus = error.response.status;
      const upstreamMsg =
        error.response.data?.error?.message ||
        error.response.data?.message ||
        error.response.data?.error ||
        `Upstream LLM error (HTTP ${upstreamStatus})`;

      if (upstreamStatus === 401 || upstreamStatus === 403) {
        throw createLlmError(`LLM authentication failed: ${upstreamMsg}`, 502, 'LLM_AUTH_ERROR');
      }
      if (upstreamStatus === 429) {
        throw createLlmError(`LLM rate limit exceeded: ${upstreamMsg}`, 429, 'LLM_RATE_LIMITED');
      }
      throw createLlmError(`LLM service error: ${upstreamMsg}`, 502, 'LLM_API_ERROR');
    }

    throw createLlmError(error.message || 'Unexpected LLM integration error', 500, 'LLM_ERROR');
  }
};

module.exports = {
  getLlmConfig,
  buildWebsiteQaMessages,
  generateChatCompletion,
};
