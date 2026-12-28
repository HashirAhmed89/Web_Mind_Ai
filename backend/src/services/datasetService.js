const fs = require('node:fs');
const path = require('node:path');
const axios = require('axios');
const TextChunk = require('../models/TextChunk');
const Website = require('../models/Website');
const { generateChatCompletion, getLlmConfig } = require('./llmService');

const DATASETS_DIR = path.resolve(__dirname, '../../datasets');

const SYSTEM_PROMPT = [
  'You are WebMind AI, a helpful and accurate website question-answering assistant.',
  'Answer the user question using ONLY the provided website context.',
  'If the provided context does not contain enough information to answer the question, clearly state: "I couldn\'t find this information on the selected website. Please try asking something related to its content."',
  'Do not invent facts, URLs, or details outside the context. Keep answers clear and concise.',
].join(' ');

const REFUSAL_PHRASE =
  "I couldn't find this information on the selected website. Please try asking something related to its content.";

/**
 * Extract simple keywords from a chunk for grounded evaluation checks.
 */
const extractKeywords = (text) => {
  const stopWords = new Set([
    'the', 'and', 'for', 'are', 'with', 'that', 'this', 'from', 'using', 'into',
    'have', 'will', 'your', 'about', 'which', 'when', 'what', 'where', 'website',
    'content', 'information', 'provided', 'does', 'not', 'stock', 'basket',
  ]);
  const words = (text.toLowerCase().match(/[a-z0-9.:-]{4,}/g) || []).filter((w) => !stopWords.has(w));
  return [...new Set(words)].slice(0, 6);
};

/**
 * Parse structured product/book entries line-by-line (e.g. "Sharp Objects £47.82 In stock Add to basket")
 * without merging across newlines or including UI boilerplate.
 */
const parseCatalogEntries = (text) => {
  const entries = [];
  const seen = new Set();
  const lines = (text || '').split(/\n+/);
  const lineRegex = /^(.+?)\s+(£\d+\.\d{2})\s+(In stock|Out of stock)(?:\s+Add to basket)?$/i;

  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+/g, ' ').trim();
    if (!line) continue;

    const match = line.match(lineRegex);
    if (!match) continue;

    const title = match[1].trim();
    const price = match[2];
    const stock = match[3];

    // Reject truncated/corrupted fragments (leading prices, numbering, lowercase fragments, or UI text)
    if (
      title.length < 3 ||
      title.length > 80 ||
      /^\d+\.\d{2}\b/.test(title) ||
      /^\d*[)\]]/.test(title) ||
      /^[a-z]/.test(title) ||
      title.includes('£') ||
      title.toLowerCase().includes('add to basket')
    ) {
      continue;
    }

    if (!seen.has(title.toLowerCase())) {
      seen.add(title.toLowerCase());
      entries.push({ title, price, stock });
    }
  }

  return entries;
};

/**
 * Split prose text into clean sentences, skipping title-only catalog lists and UI boilerplate.
 */
const splitProseSentences = (text) =>
  (text || '')
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(
      (s) =>
        s.length >= 25 &&
        s.length <= 260 &&
        !s.endsWith('...') &&
        !s.includes('| Books to Scrape') &&
        !s.toLowerCase().includes('add to basket')
    );

/**
 * Build ChatML messages with the strict Phase 7 grounding prompt.
 */
const makeChatMlItem = ({
  category,
  websiteId,
  websiteTitle,
  pageId,
  pageUrl,
  chunkNumber,
  context,
  question,
  answer,
  expectedKeywords,
  expectedRefusal,
}) => ({
  type: category,
  category,
  chunkNumber,
  expectedKeywords,
  expectedRefusal,
  source: {
    websiteId: String(websiteId),
    pageId: String(pageId),
    pageUrl: pageUrl || '',
    chunkNumber,
    category,
  },
  messages: [
    { role: 'system', content: SYSTEM_PROMPT },
    {
      role: 'user',
      content: [
        websiteTitle ? `Website Title: ${websiteTitle}` : null,
        pageUrl ? `Website URL: ${pageUrl}` : null,
        '',
        'Website Context:',
        context.trim(),
        '',
        `Question: ${question.trim()}`,
      ]
        .filter((line) => line !== null)
        .join('\n'),
    },
    { role: 'assistant', content: answer.trim() },
  ],
});

/**
 * Build diverse, concise, grounded ChatML examples for a single page's chunks.
 */
const buildExamplesForPage = ({ website, pageChunks, distractorChunk }) => {
  const items = [];
  const websiteTitle = website?.title || '';
  const pageTitle = pageChunks[0]?.metadata?.title || websiteTitle || 'this page';
  const pageUrl = pageChunks[0]?.metadata?.pageUrl || website?.url || '';
  const pageId = pageChunks[0]?.page;

  const refusalQuestions = [
    'What is the private personal phone number and home address of the website owner?',
    'Who is the author and what is the 13-digit ISBN of the first book listed?',
    'What is the shipping fee, delivery time, and refund policy for international orders?',
    'Which embedding model and database password does this store use?',
  ];

  pageChunks.forEach((chunk, idx) => {
    const entries = parseCatalogEntries(chunk.content);
    const sentences = splitProseSentences(chunk.content);
    if (entries.length === 0 && sentences.length === 0) {
      return;
    }
    const keywords = extractKeywords(chunk.content);

    if (entries.length >= 1) {
      const b1 = entries[0];
      const b2 = entries[1] || null;
      const b3 = entries[2] || null;

      // 1. Direct QA
      items.push(
        makeChatMlItem({
          category: 'direct_qa',
          websiteId: chunk.website,
          websiteTitle,
          pageId,
          pageUrl,
          chunkNumber: chunk.chunkNumber,
          context: chunk.content,
          question: `What is the price and availability of "${b1.title}"?`,
          answer: `"${b1.title}" costs ${b1.price} and is ${b1.stock}.`,
          expectedKeywords: [b1.price.toLowerCase()],
          expectedRefusal: false,
        })
      );

      // 2. Concise answer
      const targetBook = b2 || b1;
      items.push(
        makeChatMlItem({
          category: 'concise_answer',
          websiteId: chunk.website,
          websiteTitle,
          pageId,
          pageUrl,
          chunkNumber: chunk.chunkNumber,
          context: chunk.content,
          question: `How much does "${targetBook.title}" cost?`,
          answer: `"${targetBook.title}" costs ${targetBook.price} (${targetBook.stock}).`,
          expectedKeywords: [targetBook.price.toLowerCase()],
          expectedRefusal: false,
        })
      );

      // 3. Multi-detail
      if (b2) {
        const listText = b3
          ? `"${b1.title}" (${b1.price}), "${b2.title}" (${b2.price}), and "${b3.title}" (${b3.price})`
          : `"${b1.title}" (${b1.price}) and "${b2.title}" (${b2.price})`;
        items.push(
          makeChatMlItem({
            category: 'multi_detail',
            websiteId: chunk.website,
            websiteTitle,
            pageId,
            pageUrl,
            chunkNumber: chunk.chunkNumber,
            context: chunk.content,
            question: `What are the prices of "${b1.title}" and "${b2.title}"?`,
            answer: `Based on the context, ${listText} are listed, and all of them are ${b1.stock}.`,
            expectedKeywords: [b1.price.toLowerCase(), b2.price.toLowerCase()],
            expectedRefusal: false,
          })
        );
      }

      // 4. Context-only
      items.push(
        makeChatMlItem({
          category: 'context_only',
          websiteId: chunk.website,
          websiteTitle,
          pageId,
          pageUrl,
          chunkNumber: chunk.chunkNumber,
          context: chunk.content,
          question: `Using only the supplied context, is "${b1.title}" in stock and what is its price?`,
          answer: `Yes, "${b1.title}" is ${b1.stock} at ${b1.price}.`,
          expectedKeywords: [b1.price.toLowerCase()],
          expectedRefusal: false,
        })
      );

      // 5. Mixed relevant + irrelevant context
      if (distractorChunk && String(distractorChunk.page) !== String(pageId)) {
        const combinedContext = `[Section A]\n${distractorChunk.content}\n\n[Section B]\n${chunk.content}`;
        items.push(
          makeChatMlItem({
            category: 'mixed_context',
            websiteId: chunk.website,
            websiteTitle,
            pageId,
            pageUrl,
            chunkNumber: chunk.chunkNumber,
            context: combinedContext,
            question: `From the provided sections, what is the price of "${b1.title}"?`,
            answer: `"${b1.title}" is listed at ${b1.price} (${b1.stock}).`,
            expectedKeywords: [b1.price.toLowerCase()],
            expectedRefusal: false,
          })
        );
      }
    } else if (sentences.length >= 1) {
      // Fallback for prose pages
      items.push(
        makeChatMlItem({
          category: 'direct_qa',
          websiteId: chunk.website,
          websiteTitle,
          pageId,
          pageUrl,
          chunkNumber: chunk.chunkNumber,
          context: chunk.content,
          question: `According to "${pageTitle}", what key point is explained here?`,
          answer: sentences[0],
          expectedKeywords: keywords,
          expectedRefusal: false,
        })
      );

      if (sentences.length >= 2) {
        items.push(
          makeChatMlItem({
            category: 'multi_detail',
            websiteId: chunk.website,
            websiteTitle,
            pageId,
            pageUrl,
            chunkNumber: chunk.chunkNumber,
            context: chunk.content,
            question: `What two details are stated in this section of "${pageTitle}"?`,
            answer: `${sentences[0]} ${sentences[1]}`,
            expectedKeywords: keywords,
            expectedRefusal: false,
          })
        );
      }
    }

    // 6. Unanswerable refusal
    const refusalQ = refusalQuestions[idx % refusalQuestions.length];
    items.push(
      makeChatMlItem({
        category: 'unanswerable_refusal',
        websiteId: chunk.website,
        websiteTitle,
        pageId,
        pageUrl,
        chunkNumber: chunk.chunkNumber,
        context: chunk.content,
        question: refusalQ,
        answer: REFUSAL_PHRASE,
        expectedKeywords: ["couldn't find this information"],
        expectedRefusal: true,
      })
    );

    // 7. Anti-hallucination trap
    const trapTarget = entries[0]?.title || pageTitle;
    items.push(
      makeChatMlItem({
        category: 'anti_hallucination',
        websiteId: chunk.website,
        websiteTitle,
        pageId,
        pageUrl,
        chunkNumber: chunk.chunkNumber,
        context: chunk.content,
        question: `What is the customer rating in stars and publication year of "${trapTarget}"?`,
        answer: REFUSAL_PHRASE,
        expectedKeywords: ["couldn't find this information"],
        expectedRefusal: true,
      })
    );
  });

  // 8. Multi-part context across two chunks of the same page
  if (pageChunks.length >= 2) {
    const c1 = pageChunks[0];
    const c2 = pageChunks[1];
    const e1 = parseCatalogEntries(c1.content)[0];
    const e2 = parseCatalogEntries(c2.content)[0];

    if (e1 && e2 && e1.title !== e2.title) {
      items.push(
        makeChatMlItem({
          category: 'multi_part_context',
          websiteId: c1.website,
          websiteTitle,
          pageId,
          pageUrl,
          chunkNumber: c1.chunkNumber,
          context: `[Part 1]\n${c1.content}\n\n[Part 2]\n${c2.content}`,
          question: `Compare the prices of "${e1.title}" from Part 1 and "${e2.title}" from Part 2.`,
          answer: `"${e1.title}" costs ${e1.price} (${e1.stock}) and "${e2.title}" costs ${e2.price} (${e2.stock}).`,
          expectedKeywords: [e1.price.toLowerCase(), e2.price.toLowerCase()],
          expectedRefusal: false,
        })
      );
    }
  }

  return items;
};

/**
 * Validate dataset splits for ChatML format, duplicates, answer quality, traceability, and page leakage.
 */
const validateDatasetSplits = ({ trainItems, valItems, testItems }) => {
  const errors = [];
  const seenPairs = new Set();
  const splitPages = {
    train: new Set(),
    val: new Set(),
    test: new Set(),
  };

  const checkSplit = (splitName, items) => {
    items.forEach((item, index) => {
      if (!Array.isArray(item.messages) || item.messages.length !== 3) {
        errors.push(`${splitName}[${index}]: messages must have 3 turns (system, user, assistant)`);
        return;
      }

      const [sys, usr, ast] = item.messages;
      if (sys.role !== 'system' || usr.role !== 'user' || ast.role !== 'assistant') {
        errors.push(`${splitName}[${index}]: invalid ChatML roles`);
      }
      if (!sys.content?.trim() || !usr.content?.trim() || !ast.content?.trim()) {
        errors.push(`${splitName}[${index}]: empty message content`);
      }

      // Guard against raw context dumps in assistant answers
      if (ast.content.length > 350) {
        errors.push(`${splitName}[${index}]: assistant answer too long (${ast.content.length} chars)`);
      }
      if (ast.content.toLowerCase().includes('add to basket')) {
        errors.push(`${splitName}[${index}]: assistant answer contains UI boilerplate ("Add to basket")`);
      }

      // Guard against corrupted/merged/truncated quoted titles in question or answer
      const questionLine = usr.content.split('\n').find((l) => l.startsWith('Question:')) || '';
      const quotedTitles = [...questionLine.matchAll(/"([^"]+)"/g), ...ast.content.matchAll(/"([^"]+)"/g)].map(
        (m) => m[1]
      );
      for (const qTitle of quotedTitles) {
        if (
          qTitle.length > 80 ||
          /^\d+\.\d{2}\b/.test(qTitle) ||
          /^\d*[)\]]/.test(qTitle) ||
          /^[a-z]/.test(qTitle) ||
          qTitle.includes('£')
        ) {
          errors.push(`${splitName}[${index}]: corrupted or truncated title "${qTitle}"`);
        }
      }

      if (!item.source?.websiteId || !item.source?.pageId || !item.source?.category) {
        errors.push(`${splitName}[${index}]: missing source traceability metadata`);
      } else {
        splitPages[splitName].add(item.source.pageId);
      }

      const pairKey = `${usr.content}|||${ast.content}`;
      if (seenPairs.has(pairKey)) {
        errors.push(`${splitName}[${index}]: duplicate user/assistant pair`);
      }
      seenPairs.add(pairKey);
    });
  };

  checkSplit('train', trainItems);
  checkSplit('val', valItems);
  checkSplit('test', testItems);

  for (const p of splitPages.train) {
    if (splitPages.val.has(p)) errors.push(`Leakage: page ${p} appears in both train and val`);
    if (splitPages.test.has(p)) errors.push(`Leakage: page ${p} appears in both train and test`);
  }
  for (const p of splitPages.val) {
    if (splitPages.test.has(p)) errors.push(`Leakage: page ${p} appears in both val and test`);
  }

  return {
    valid: errors.length === 0,
    errors,
    pageCounts: {
      trainPages: splitPages.train.size,
      valPages: splitPages.val.size,
      testPages: splitPages.test.size,
    },
  };
};

/**
 * Build and split dataset by website page across all (or one) websites in MongoDB.
 */
const buildPageSplitDataset = async ({ websiteId = null, writeFiles = true } = {}) => {
  const chunkFilter = websiteId ? { website: websiteId } : {};
  const chunks = await TextChunk.find(chunkFilter).sort({ website: 1, page: 1, chunkNumber: 1 });
  if (chunks.length === 0) {
    const err = new Error('No processed text chunks found. Run website extraction and processing first.');
    err.statusCode = 400;
    err.code = 'NO_CHUNKS_FOUND';
    throw err;
  }

  const websiteIds = [...new Set(chunks.map((c) => String(c.website)))];
  const websites = await Website.find({ _id: { $in: websiteIds } });
  const websiteMap = new Map(websites.map((w) => [String(w._id), w]));

  const pageGroupsMap = new Map();
  for (const chunk of chunks) {
    const key = String(chunk.page);
    if (!pageGroupsMap.has(key)) pageGroupsMap.set(key, []);
    pageGroupsMap.get(key).push(chunk);
  }

  const pageKeys = [...pageGroupsMap.keys()];
  const allItems = [];
  const itemsByPage = new Map();

  pageKeys.forEach((pageKey, idx) => {
    const pageChunks = pageGroupsMap.get(pageKey);
    const website = websiteMap.get(String(pageChunks[0].website));
    const distractorKey = pageKeys.length > 1 ? pageKeys[(idx + 1) % pageKeys.length] : null;
    const distractorChunk = distractorKey ? pageGroupsMap.get(distractorKey)[0] : null;

    const pageItems = buildExamplesForPage({ website, pageChunks, distractorChunk });
    itemsByPage.set(pageKey, pageItems);
    allItems.push(...pageItems);
  });

  const totalPages = pageKeys.length;
  let trainPages = [];
  let valPages = [];
  let testPages = [];

  if (totalPages >= 3) {
    const testCount = Math.max(1, Math.round(totalPages * 0.15));
    const valCount = Math.max(1, Math.round(totalPages * 0.15));
    const trainCount = Math.max(1, totalPages - valCount - testCount);
    trainPages = pageKeys.slice(0, trainCount);
    valPages = pageKeys.slice(trainCount, trainCount + valCount);
    testPages = pageKeys.slice(trainCount + valCount);
  } else if (totalPages === 2) {
    trainPages = [pageKeys[0]];
    valPages = [pageKeys[1]];
    testPages = [];
  } else {
    trainPages = pageKeys;
  }

  const collect = (keys) => keys.flatMap((k) => itemsByPage.get(k) || []);
  const trainItems = collect(trainPages);
  const valItems = collect(valPages);
  const testItems = collect(testPages);

  const categoryCounts = {};
  for (const item of allItems) {
    categoryCounts[item.category] = (categoryCounts[item.category] || 0) + 1;
  }

  const validation = validateDatasetSplits({ trainItems, valItems, testItems });

  const prefix = websiteId ? `website_${websiteId}` : 'webmind_phase7';
  let files = null;
  if (writeFiles) {
    fs.mkdirSync(DATASETS_DIR, { recursive: true });
    const serialize = (arr) =>
      arr.map((item) => JSON.stringify({ messages: item.messages, metadata: item.source })).join('\n') +
      (arr.length ? '\n' : '');

    const trainFile = path.join(DATASETS_DIR, `${prefix}_train.jsonl`);
    const valFile = path.join(DATASETS_DIR, `${prefix}_val.jsonl`);
    const testFile = path.join(DATASETS_DIR, `${prefix}_test.jsonl`);

    fs.writeFileSync(trainFile, serialize(trainItems), 'utf8');
    fs.writeFileSync(valFile, serialize(valItems), 'utf8');
    fs.writeFileSync(testFile, serialize(testItems), 'utf8');
    files = { trainFile, valFile, testFile };
  }

  return {
    totalChunks: chunks.length,
    totalPages,
    totalExamples: allItems.length,
    trainCount: trainItems.length,
    validationCount: valItems.length,
    testCount: testItems.length,
    categoryCounts,
    validation,
    files,
    trainItems,
    valItems,
    testItems,
  };
};

const exportWebsiteDataset = async (website, { validationRatio = 0.2, writeFiles = true } = {}) => {
  const chunks = await TextChunk.find({ website: website._id }).sort({ chunkNumber: 1 });
  if (chunks.length === 0) {
    const err = new Error('No processed text chunks found for this website. Run processing first.');
    err.statusCode = 400;
    err.code = 'NO_CHUNKS_FOUND';
    throw err;
  }

  const result = await buildPageSplitDataset({ websiteId: website._id, writeFiles });

  let trainItems = result.trainItems;
  let valItems = result.valItems;
  if (valItems.length === 0 && trainItems.length > 1) {
    const ratio = Math.min(Math.max(Number(validationRatio) || 0.2, 0.1), 0.5);
    const valCount = Math.max(1, Math.round(trainItems.length * ratio));
    const splitIdx = Math.max(1, trainItems.length - valCount);
    valItems = trainItems.slice(splitIdx);
    trainItems = trainItems.slice(0, splitIdx);
  }

  return {
    totalChunks: result.totalChunks,
    totalExamples: result.totalExamples,
    trainCount: trainItems.length,
    validationCount: valItems.length,
    testCount: result.testCount,
    categoryCounts: result.categoryCounts,
    validation: result.validation,
    trainFile: result.files?.trainFile || null,
    valFile: result.files?.valFile || null,
    testFile: result.files?.testFile || null,
    trainItems,
    valItems,
    testItems: result.testItems,
  };
};

const createAdaptedOllamaModel = async ({
  modelName = 'webmind-qwen2.5:0.5b',
  baseModel,
  trainItems = [],
}) => {
  const llmConfig = getLlmConfig();
  const resolvedBase = baseModel || llmConfig.model || 'qwen2.5:0.5b';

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
      const matchedKeywords = (item.expectedKeywords || []).filter((kw) => replyLower.includes(kw));
      const passed = item.expectedRefusal
        ? replyLower.includes("couldn't find this information") ||
          replyLower.includes('do not have enough information') ||
          replyLower.includes('not contain') ||
          replyLower.includes('not provided')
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
  buildPageSplitDataset,
  validateDatasetSplits,
  exportWebsiteDataset,
  createAdaptedOllamaModel,
  evaluateModelsOnValidation,
};
