const fs = require('node:fs');
const path = require('node:path');
const axios = require('axios');
const TextChunk = require('../models/TextChunk');
const { buildWebsiteQaMessages, generateChatCompletion, getLlmConfig } = require('./llmService');

const DATASETS_DIR = path.resolve(__dirname, '../../datasets');

const SYSTEM_PROMPT = [
  'You are WebMind AI, a helpful and accurate website question-answering assistant.',
  'Answer the user question using ONLY the provided website context.',
  'If the provided context does not contain enough information to answer the question, clearly state: "I do not have enough information in the provided website content to answer this question."',
  'Do not invent facts, URLs, or details outside the context. Keep answers clear and concise.',
].join(' ');

const REFUSAL_PHRASE = 'I do not have enough information in the provided website content to answer this question.';

/**
 * Extract simple keywords from a chunk for grounded evaluation checks.
 */
const extractKeywords = (text) => {
  const stopWords = new Set([
    'the', 'and', 'for', 'are', 'with', 'that', 'this', 'from', 'using', 'into',
    'have', 'will', 'your', 'about', 'which', 'when', 'what', 'where', 'website',
    'content', 'information', 'provided', 'does', 'not',
  ]);
  const words = (text.toLowerCase().match(/[a-z0-9.:-]{4,}/g) || []).filter((w) => !stopWords.has(w));
  return [...new Set(words)].slice(0, 6);
};

/**
 * Build grounded QA + refusal training examples from a website's TextChunk records.
 */
const buildDatasetItems = (website, chunks) => {
  const items = [];

  for (const chunk of chunks) {
    const title = chunk.metadata?.title || website.title || 'this website';
    const pageUrl = chunk.metadata?.pageUrl || website.url || '';
    const firstSentence = chunk.content.split(/(?<=[.!?])\s+/)[0] || chunk.content;
    const keywords = extractKeywords(chunk.content);

    // 1. In-context grounded QA pair
    const qaQuestion = `Based on "${title}", what does this section explain?`;
    items.push({
      type: 'grounded_qa',
      chunkNumber: chunk.chunkNumber,
      expectedKeywords: keywords,
      expectedRefusal: false,
      messages: [
        ...buildWebsiteQaMessages({
          question: qaQuestion,
          websiteTitle: website.title || '',
          websiteUrl: pageUrl,
          context: chunk.content,
        }),
        { role: 'assistant', content: firstSentence.trim() },
      ],
    });
  }

  // 2. Out-of-context refusal pair (teaches model not to hallucinate)
  if (chunks.length > 0) {
    const sampleChunk = chunks[0];
    items.push({
      type: 'refusal',
      chunkNumber: sampleChunk.chunkNumber,
      expectedKeywords: ['do not have enough information'],
      expectedRefusal: true,
      messages: [
        ...buildWebsiteQaMessages({
          question: 'What is the CEO personal phone number and private home address?',
          websiteTitle: website.title || '',
          websiteUrl: sampleChunk.metadata?.pageUrl || website.url || '',
          context: sampleChunk.content,
        }),
        { role: 'assistant', content: REFUSAL_PHRASE },
      ],
    });
  }

  return items;
};

/**
 * Generate train/validation JSONL dataset files from MongoDB TextChunks.
 */
const exportWebsiteDataset = async (website, { validationRatio = 0.2, writeFiles = true } = {}) => {
  const chunks = await TextChunk.find({ website: website._id }).sort({ chunkNumber: 1 });
  if (chunks.length === 0) {
    const err = new Error('No processed text chunks found for this website. Run processing first.');
    err.statusCode = 400;
    err.code = 'NO_CHUNKS_FOUND';
    throw err;
  }

  const allItems = buildDatasetItems(website, chunks);
  const ratio = Math.min(Math.max(Number(validationRatio) || 0.2, 0.1), 0.5);
  const valCount = Math.max(1, Math.round(allItems.length * ratio));
  const splitIndex = Math.max(1, allItems.length - valCount);

  const trainItems = allItems.slice(0, splitIndex);
  const valItems = allItems.slice(splitIndex);

  let trainFile = null;
  let valFile = null;

  if (writeFiles) {
    fs.mkdirSync(DATASETS_DIR, { recursive: true });
    const prefix = `website_${website._id}`;
    trainFile = path.join(DATASETS_DIR, `${prefix}_train.jsonl`);
    valFile = path.join(DATASETS_DIR, `${prefix}_val.jsonl`);

    fs.writeFileSync(
      trainFile,
      trainItems.map((item) => JSON.stringify({ messages: item.messages })).join('\n') + '\n',
      'utf8'
    );
    fs.writeFileSync(
      valFile,
      valItems.map((item) => JSON.stringify({ messages: item.messages })).join('\n') + '\n',
      'utf8'
    );
  }

  return {
    totalChunks: chunks.length,
    totalExamples: allItems.length,
    trainCount: trainItems.length,
    validationCount: valItems.length,
    trainFile,
    valFile,
    trainItems,
    valItems,
  };
};

/**
 * Create a domain-adapted Ollama model using /api/create with tuned parameters and few-shot examples.
 */
const createAdaptedOllamaModel = async ({
  modelName = 'webmind-qwen2.5:0.5b',
  baseModel,
  trainItems = [],
}) => {
  const llmConfig = getLlmConfig();
  const resolvedBase = baseModel || llmConfig.model || 'qwen2.5:0.5b';

  // Include up to 2 few-shot conversation pairs from the training set
  const fewShotMessages = [];
  for (const item of trainItems.slice(0, 2)) {
    const userMsg = item.messages.find((m) => m.role === 'user');
    const assistantMsg = item.messages.find((m) => m.role === 'assistant');
    if (userMsg && assistantMsg) {
      fewShotMessages.push({ role: 'user', content: userMsg.content });
      fewShotMessages.push({ role: 'assistant', content: assistantMsg.content });
    }
  }

  const response = await axios.post(
    `${llmConfig.ollamaBaseUrl}/api/create`,
    {
      model: modelName,
      from: resolvedBase,
      system: SYSTEM_PROMPT,
      parameters: {
        temperature: 0.1,
        top_p: 0.9,
        repeat_penalty: 1.1,
        num_predict: 256,
      },
      messages: fewShotMessages,
      stream: false,
    },
    {
      timeout: 60000,
      headers: { 'Content-Type': 'application/json' },
    }
  );

  return {
    modelName,
    baseModel: resolvedBase,
    fewShotCount: fewShotMessages.length / 2,
    status: response.data?.status || 'success',
  };
};

/**
 * Evaluate base model vs adapted model on real validation items via Ollama.
 */
const evaluateModelsOnValidation = async ({
  valItems,
  baseModel = 'qwen2.5:0.5b',
  adaptedModel = 'webmind-qwen2.5:0.5b',
}) => {
  const runSingleModel = async (model) => {
    const results = [];
    let totalLatencyMs = 0;
    let keywordHits = 0;

    for (const item of valItems) {
      const promptMessages = item.messages.filter((m) => m.role !== 'assistant');
      const start = Date.now();
      const completion = await generateChatCompletion({
        messages: promptMessages,
        temperature: 0.1,
        maxTokens: 256,
        configOverride: { provider: 'ollama', model },
      });
      const latencyMs = Date.now() - start;
      totalLatencyMs += latencyMs;

      const replyLower = completion.reply.toLowerCase();
      const matchedKeywords = item.expectedKeywords.filter((kw) => replyLower.includes(kw));
      const passed = item.expectedRefusal
        ? replyLower.includes('do not have enough information') || replyLower.includes('not contain') || replyLower.includes('not provided')
        : matchedKeywords.length > 0;

      if (passed) keywordHits += 1;

      results.push({
        type: item.type,
        chunkNumber: item.chunkNumber,
        passed,
        matchedKeywords,
        latencyMs,
        reply: completion.reply,
      });
    }

    return {
      model,
      totalEvaluated: valItems.length,
      passedCount: keywordHits,
      passRate: valItems.length > 0 ? Number(((keywordHits / valItems.length) * 100).toFixed(1)) : 0,
      avgLatencyMs: valItems.length > 0 ? Math.round(totalLatencyMs / valItems.length) : 0,
      results,
    };
  };

  const baseEval = await runSingleModel(baseModel);
  const adaptedEval = await runSingleModel(adaptedModel);

  return { baseEval, adaptedEval };
};

module.exports = {
  DATASETS_DIR,
  exportWebsiteDataset,
  createAdaptedOllamaModel,
  evaluateModelsOnValidation,
};
