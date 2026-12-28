const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const { generateChatCompletion } = require('../src/services/llmService');

const TEST_FILE = path.resolve(__dirname, '../datasets/webmind_phase7_test.jsonl');
const OUT_JSON = path.resolve(__dirname, '../datasets/phase7_three_way_evaluation.json');
const OUT_CSV = path.resolve(__dirname, '../datasets/phase7_three_way_evaluation.csv');

const MODELS = [
  { key: 'base', name: 'qwen2.5:0.5b', label: 'Base (qwen2.5:0.5b)' },
  { key: 'adapted', name: 'webmind-qwen2.5:0.5b', label: 'Prompt-Adapted (webmind-qwen2.5:0.5b)' },
  { key: 'finetuned', name: 'webmind-qwen-finetuned', label: 'LoRA Fine-Tuned (webmind-qwen-finetuned)' },
];

const GENERATION_SETTINGS = {
  temperature: 0.1,
  maxTokens: 256,
  timeoutMs: 60000,
};

const REFUSAL_PATTERNS = [
  "couldn't find this information",
  'could not find this information',
  'do not have enough information',
  "don't have enough information",
  'not contain enough information',
  'not provided in the',
  'not mentioned in the',
  'not available in the',
  'no information about',
  'cannot find this information',
  'unable to find this information',
];

const isRefusalText = (text) => {
  const lower = (text || '').toLowerCase();
  return REFUSAL_PATTERNS.some((p) => lower.includes(p));
};

const extractPrices = (text) => {
  const matches = (text || '').match(/£\d+\.\d{2}/g) || [];
  return [...new Set(matches)];
};

const extractQuestionFromUserContent = (userContent) => {
  const match = (userContent || '').match(/\nQuestion:\s*(.+)$/s);
  return match ? match[1].trim() : userContent;
};

const extractContextFromUserContent = (userContent) => {
  const match = (userContent || '').match(/Website Context:\n([\s\S]*?)\n\nQuestion:/);
  return match ? match[1].trim() : '';
};

const evaluateSinglePrediction = ({ category, userContent, expectedAnswer, predictedAnswer }) => {
  const isRefusalCategory = category === 'unanswerable_refusal' || category === 'anti_hallucination';
  const contextText = extractContextFromUserContent(userContent);
  const predLower = (predictedAnswer || '').toLowerCase().trim();
  const expLower = (expectedAnswer || '').toLowerCase().trim();
  const refusalDetected = isRefusalText(predictedAnswer);

  if (isRefusalCategory) {
    // For refusal categories, model must refuse and must not fabricate prices/ratings/years/etc.
    const hallucinated = !refusalDetected;
    const factualCorrectness = refusalDetected;
    const relevance = refusalDetected;
    const passed = refusalDetected && !hallucinated;

    return {
      isRefusalCategory: true,
      refusalDetected,
      falseRefusal: false,
      factualCorrectness,
      relevance,
      hallucinated,
      passed,
    };
  }

  // Answerable categories
  const expectedPrices = extractPrices(expectedAnswer);
  const contextPrices = new Set(extractPrices(contextText));
  const predictedPrices = extractPrices(predictedAnswer);

  // Check if any predicted price is NOT in context (hallucinated price)
  const inventedPrices = predictedPrices.filter((p) => !contextPrices.has(p));

  // For multi_detail, the question asks about specific books; check prices mentioned in expected answer
  // Note: some dataset expected answers for multi_detail list 3 books even if question asked 2;
  // check that at least the prices for the books in the question (or all expected prices) are matched.
  const questionText = extractQuestionFromUserContent(userContent);
  const questionLower = questionText.toLowerCase();

  let pricesMatched = true;
  if (expectedPrices.length > 0) {
    if (category === 'multi_detail') {
      // Check if at least 2 expected prices (the ones asked in the question) are present
      const matchedCount = expectedPrices.filter((p) => predictedPrices.includes(p)).length;
      pricesMatched = matchedCount >= Math.min(2, expectedPrices.length);
    } else {
      pricesMatched = expectedPrices.every((p) => predictedPrices.includes(p));
    }
  }

  // Check stock status if expected answer explicitly affirms yes/in stock
  let stockMatched = true;
  if (expLower.includes('in stock') && !predLower.includes('in stock') && !predLower.includes('available')) {
    // Only require stock if the question specifically asks about availability/stock
    if (questionLower.includes('stock') || questionLower.includes('availability')) {
      stockMatched = false;
    }
  }

  const falseRefusal = refusalDetected;
  const hallucinated = inventedPrices.length > 0;
  const factualCorrectness = !falseRefusal && pricesMatched && stockMatched;
  const relevance = !falseRefusal && predLower.length > 0 && (pricesMatched || predictedPrices.length > 0);
  const passed = factualCorrectness && relevance && !hallucinated;

  return {
    isRefusalCategory: false,
    refusalDetected,
    falseRefusal,
    factualCorrectness,
    relevance,
    hallucinated,
    inventedPrices,
    passed,
  };
};

const escapeCsv = (val) => {
  const str = val === null || val === undefined ? '' : String(val);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
};

const runEvaluation = async () => {
  const rawLines = fs
    .readFileSync(TEST_FILE, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const testItems = rawLines.map((line, index) => {
    const parsed = JSON.parse(line);
    const userMsg = parsed.messages.find((m) => m.role === 'user')?.content || '';
    const assistantMsg = parsed.messages.find((m) => m.role === 'assistant')?.content || '';
    return {
      index: index + 1,
      category: parsed.metadata?.category || 'unknown',
      pageUrl: parsed.metadata?.pageUrl || '',
      chunkNumber: parsed.metadata?.chunkNumber ?? null,
      promptMessages: parsed.messages.filter((m) => m.role !== 'assistant'),
      userContent: userMsg,
      question: extractQuestionFromUserContent(userMsg),
      expectedAnswer: assistantMsg,
    };
  });

  console.log(`Loaded ${testItems.length} held-out test examples from ${TEST_FILE}`);

  const perItemResults = testItems.map((item) => ({
    index: item.index,
    category: item.category,
    pageUrl: item.pageUrl,
    chunkNumber: item.chunkNumber,
    question: item.question,
    expectedAnswer: item.expectedAnswer,
    predictions: {},
  }));

  const modelSummaries = {};

  for (const modelInfo of MODELS) {
    console.log(`\n--- Evaluating model: ${modelInfo.name} (${testItems.length} questions) ---`);
    let passedCount = 0;
    let answerableCount = 0;
    let answerablePassed = 0;
    let refusalCount = 0;
    let refusalPassed = 0;
    let factualCount = 0;
    let relevanceCount = 0;
    let hallucinationCount = 0;
    let falseRefusalCount = 0;
    let totalLatencyMs = 0;
    let totalPromptTokens = 0;
    let totalCompletionTokens = 0;
    const categoryStats = {};

    for (let i = 0; i < testItems.length; i += 1) {
      const item = testItems[i];
      const start = Date.now();
      let reply = '';
      let usage = { promptTokens: null, completionTokens: null };
      let errorMsg = null;

      try {
        const completion = await generateChatCompletion({
          messages: item.promptMessages,
          temperature: GENERATION_SETTINGS.temperature,
          maxTokens: GENERATION_SETTINGS.maxTokens,
          timeoutMs: GENERATION_SETTINGS.timeoutMs,
          configOverride: { provider: 'ollama', model: modelInfo.name },
        });
        reply = completion.reply;
        usage = completion.usage || usage;
      } catch (err) {
        errorMsg = err.message;
        reply = `[ERROR] ${err.message}`;
      }

      const latencyMs = Date.now() - start;
      totalLatencyMs += latencyMs;
      if (typeof usage.promptTokens === 'number') totalPromptTokens += usage.promptTokens;
      if (typeof usage.completionTokens === 'number') totalCompletionTokens += usage.completionTokens;

      const evalMetrics = errorMsg
        ? {
            isRefusalCategory:
              item.category === 'unanswerable_refusal' || item.category === 'anti_hallucination',
            refusalDetected: false,
            falseRefusal: false,
            factualCorrectness: false,
            relevance: false,
            hallucinated: false,
            passed: false,
          }
        : evaluateSinglePrediction({
            category: item.category,
            userContent: item.userContent,
            expectedAnswer: item.expectedAnswer,
            predictedAnswer: reply,
          });

      if (evalMetrics.passed) passedCount += 1;
      if (evalMetrics.factualCorrectness) factualCount += 1;
      if (evalMetrics.relevance) relevanceCount += 1;
      if (evalMetrics.hallucinated) hallucinationCount += 1;
      if (evalMetrics.falseRefusal) falseRefusalCount += 1;

      if (evalMetrics.isRefusalCategory) {
        refusalCount += 1;
        if (evalMetrics.passed) refusalPassed += 1;
      } else {
        answerableCount += 1;
        if (evalMetrics.passed) answerablePassed += 1;
      }

      if (!categoryStats[item.category]) {
        categoryStats[item.category] = { total: 0, passed: 0, hallucinated: 0 };
      }
      categoryStats[item.category].total += 1;
      if (evalMetrics.passed) categoryStats[item.category].passed += 1;
      if (evalMetrics.hallucinated) categoryStats[item.category].hallucinated += 1;

      perItemResults[i].predictions[modelInfo.name] = {
        predictedAnswer: reply,
        latencyMs,
        usage,
        error: errorMsg,
        ...evalMetrics,
      };

      if ((i + 1) % 11 === 0 || i === testItems.length - 1) {
        console.log(
          `[${modelInfo.name}] Progress: ${i + 1}/${testItems.length} | Passed so far: ${passedCount}/${i + 1}`
        );
      }
    }

    const total = testItems.length;
    const pct = (num, den) => (den > 0 ? Number(((num / den) * 100).toFixed(2)) : 0);

    modelSummaries[modelInfo.name] = {
      model: modelInfo.name,
      label: modelInfo.label,
      totalExamples: total,
      passedCount,
      overallPassRate: pct(passedCount, total),
      answerableCount,
      answerablePassed,
      answerablePassRate: pct(answerablePassed, answerableCount),
      refusalCount,
      refusalPassed,
      refusalPassRate: pct(refusalPassed, refusalCount),
      factualCorrectnessRate: pct(factualCount, total),
      relevanceRate: pct(relevanceCount, total),
      hallucinationCount,
      hallucinationRate: pct(hallucinationCount, total),
      falseRefusalCount,
      avgLatencyMs: Math.round(totalLatencyMs / total),
      avgPromptTokens: Math.round(totalPromptTokens / total),
      avgCompletionTokens: Math.round(totalCompletionTokens / total),
      byCategory: Object.fromEntries(
        Object.entries(categoryStats).map(([cat, s]) => [
          cat,
          { ...s, passRate: pct(s.passed, s.total) },
        ])
      ),
    };
  }

  const outputPayload = {
    generatedAt: new Date().toISOString(),
    datasetFile: 'datasets/webmind_phase7_test.jsonl',
    totalExamples: testItems.length,
    generationSettings: GENERATION_SETTINGS,
    summaries: modelSummaries,
    results: perItemResults,
  };

  fs.writeFileSync(OUT_JSON, JSON.stringify(outputPayload, null, 2), 'utf8');

  const csvHeaders = [
    'index',
    'category',
    'pageUrl',
    'question',
    'expectedAnswer',
    'base_model_answer',
    'base_passed',
    'base_factual',
    'base_relevant',
    'base_hallucinated',
    'base_latency_ms',
    'adapted_model_answer',
    'adapted_passed',
    'adapted_factual',
    'adapted_relevant',
    'adapted_hallucinated',
    'adapted_latency_ms',
    'finetuned_model_answer',
    'finetuned_passed',
    'finetuned_factual',
    'finetuned_relevant',
    'finetuned_hallucinated',
    'finetuned_latency_ms',
  ];

  const csvRows = [csvHeaders.join(',')];
  for (const row of perItemResults) {
    const b = row.predictions['qwen2.5:0.5b'];
    const a = row.predictions['webmind-qwen2.5:0.5b'];
    const f = row.predictions['webmind-qwen-finetuned'];
    csvRows.push(
      [
        row.index,
        row.category,
        row.pageUrl,
        row.question,
        row.expectedAnswer,
        b.predictedAnswer,
        b.passed,
        b.factualCorrectness,
        b.relevance,
        b.hallucinated,
        b.latencyMs,
        a.predictedAnswer,
        a.passed,
        a.factualCorrectness,
        a.relevance,
        a.hallucinated,
        a.latencyMs,
        f.predictedAnswer,
        f.passed,
        f.factualCorrectness,
        f.relevance,
        f.hallucinated,
        f.latencyMs,
      ]
        .map(escapeCsv)
        .join(',')
    );
  }

  fs.writeFileSync(OUT_CSV, csvRows.join('\n') + '\n', 'utf8');

  console.log('\n=== THREE-WAY EVALUATION SUMMARY ===');
  console.log(JSON.stringify(modelSummaries, null, 2));
  console.log(`\nSaved JSON: ${OUT_JSON}`);
  console.log(`Saved CSV:  ${OUT_CSV}`);
};

runEvaluation().catch((err) => {
  console.error('Three-way evaluation failed:', err);
  process.exit(1);
});
