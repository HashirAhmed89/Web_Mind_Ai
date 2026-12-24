const {
  getLlmConfig,
  buildWebsiteQaMessages,
  generateChatCompletion,
} = require('../services/llmService');

/**
 * Return active LLM provider & model configuration (without exposing API keys).
 * GET /api/llm/status (Private)
 */
const getLlmStatus = async (_req, res) => {
  const config = getLlmConfig();
  const isConfigured =
    config.provider === 'ollama' ? Boolean(config.ollamaBaseUrl) : Boolean(config.apiKey);

  return res.status(200).json({
    success: true,
    llm: {
      provider: config.provider,
      model: config.model,
      endpoint: config.provider === 'ollama' ? config.ollamaBaseUrl : config.baseUrl,
      configured: isConfigured,
      timeoutMs: config.timeoutMs,
      temperature: config.temperature,
      maxTokens: config.maxTokens,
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

    const messages = [];
    if (typeof systemPrompt === 'string' && systemPrompt.trim()) {
      messages.push({ role: 'system', content: systemPrompt.trim() });
    }
    messages.push({ role: 'user', content: prompt.trim() });

    const result = await generateChatCompletion({
      messages,
      temperature,
      maxTokens,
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

    const messages = buildWebsiteQaMessages({
      question,
      websiteTitle: typeof websiteTitle === 'string' ? websiteTitle.trim() : '',
      websiteUrl: typeof websiteUrl === 'string' ? websiteUrl.trim() : '',
      context: typeof context === 'string' ? context : '',
    });

    const result = await generateChatCompletion({
      messages,
      temperature,
      maxTokens,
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
