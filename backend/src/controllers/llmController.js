const {
  getLlmConfig,
  checkOllamaStatus,
  isApiKeyUsable,
  buildWebsiteQaMessages,
  generateChatCompletion,
} = require('../services/llmService');

const ALLOWED_PROVIDERS = new Set(['gemini', 'ollama']);
const MODEL_NAME_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,100}$/;

const parseProviderAndModel = (body = {}) => {
  const rawProvider = typeof body.provider === 'string' ? body.provider.trim().toLowerCase() : '';
  const rawModel = typeof body.model === 'string' ? body.model.trim() : '';

  if (rawProvider && !ALLOWED_PROVIDERS.has(rawProvider)) {
    const err = new Error('Invalid provider. Supported providers are "gemini" and "ollama".');
    err.statusCode = 400;
    err.code = 'INVALID_PROVIDER';
    throw err;
  }

  if (rawModel && !MODEL_NAME_REGEX.test(rawModel)) {
    const err = new Error('Invalid model name format');
    err.statusCode = 400;
    err.code = 'INVALID_MODEL';
    throw err;
  }

  const configOverride = {};
  if (rawProvider) configOverride.provider = rawProvider;
  if (rawModel) configOverride.model = rawModel;
  return configOverride;
};

/**
 * Return active LLM provider & model configuration (without exposing API keys).
 * GET /api/llm/status (Private)
 */
const getLlmStatus = async (_req, res) => {
  const config = getLlmConfig();
  const geminiConfigured = isApiKeyUsable(config.apiKey);
  const ollama = await checkOllamaStatus();
  const isConfigured = config.provider === 'ollama' ? ollama.available : geminiConfigured;

  return res.status(200).json({
    success: true,
    llm: {
      provider: config.provider,
      model: config.provider === 'ollama' ? config.ollamaModel : config.model,
      endpoint: config.baseUrl,
      configured: isConfigured,
      timeoutMs: config.timeoutMs,
      temperature: config.temperature,
      maxTokens: config.maxTokens,
      providers: {
        gemini: {
          configured: geminiConfigured,
          model: config.model,
        },
        ollama: {
          configured: ollama.available,
          baseUrl: ollama.baseUrl,
          model: config.ollamaModel,
          models: ollama.models,
        },
      },
    },
  });
};

/**
 * Send a basic prompt to the configured LLM for testing model responses.
 * POST /api/llm/chat (Private)
 */
const chatWithLlm = async (req, res, next) => {
  try {
    const { prompt, systemPrompt, temperature, maxTokens } = req.body || {};

    if (typeof prompt !== 'string' || !prompt.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Prompt is required and must be a non-empty string',
      });
    }

    if (prompt.trim().length > 4000) {
      return res.status(400).json({
        success: false,
        message: 'Prompt cannot exceed 4000 characters',
      });
    }

    if (systemPrompt !== undefined && (typeof systemPrompt !== 'string' || systemPrompt.length > 2000)) {
      return res.status(400).json({
        success: false,
        message: 'systemPrompt must be a string not exceeding 2000 characters',
      });
    }

    const messages = [];
    if (typeof systemPrompt === 'string' && systemPrompt.trim()) {
      messages.push({ role: 'system', content: systemPrompt.trim() });
    }
    messages.push({ role: 'user', content: prompt.trim() });

    const configOverride = parseProviderAndModel(req.body);
    const result = await generateChatCompletion({
      messages,
      temperature,
      maxTokens,
      configOverride,
    });

    return res.status(200).json({
      success: true,
      provider: result.provider,
      model: result.model,
      reply: result.reply,
      usage: result.usage,
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * Answer a website-based question using grounded QA prompts.
 * POST /api/llm/qa (Private)
 */
const askWebsiteQuestion = async (req, res, next) => {
  try {
    const { question, websiteTitle, websiteUrl, context, temperature, maxTokens } = req.body || {};

    if (typeof question !== 'string' || !question.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Question is required and must be a non-empty string',
      });
    }

    if (question.trim().length > 1000) {
      return res.status(400).json({
        success: false,
        message: 'Question cannot exceed 1000 characters',
      });
    }

    if (typeof context === 'string' && context.length > 16000) {
      return res.status(400).json({
        success: false,
        message: 'Context cannot exceed 16000 characters',
      });
    }

    const messages = buildWebsiteQaMessages({
      question,
      websiteTitle: typeof websiteTitle === 'string' ? websiteTitle.trim() : '',
      websiteUrl: typeof websiteUrl === 'string' ? websiteUrl.trim() : '',
      context: typeof context === 'string' ? context : '',
    });

    const configOverride = parseProviderAndModel(req.body);
    const result = await generateChatCompletion({
      messages,
      temperature,
      maxTokens,
      configOverride,
    });

    return res.status(200).json({
      success: true,
      provider: result.provider,
      model: result.model,
      question: question.trim(),
      answer: result.reply,
      usage: result.usage,
    });
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  getLlmStatus,
  chatWithLlm,
  askWebsiteQuestion,
};
