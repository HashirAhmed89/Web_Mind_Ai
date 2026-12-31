const TextChunk = require('../models/TextChunk');
const StructuredRecord = require('../models/StructuredRecord');
const {
  searchSimilarChunks,
  cosineSimilarity,
  generateEmbeddings,
  executeStructuredRetrieval,
} = require('../services/embeddingService');
const { makeAgentMessage, runWithRetry } = require('./agentHelpers');

const STOP_WORDS = new Set([
  'what', 'which', 'where', 'when', 'who', 'whom', 'whose', 'why', 'how',
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'do', 'does', 'did',
  'the', 'a', 'an', 'and', 'or', 'but', 'of', 'in', 'on', 'at', 'to', 'for',
  'from', 'by', 'with', 'about', 'as', 'into', 'this', 'that', 'these', 'those',
  'price', 'cost', 'much', 'availability', 'available', 'stock', 'status',
  'tell', 'give', 'find', 'show', 'list', 'please', 'can', 'could', 'would',
  'website', 'page', 'context', 'selected', 'product', 'book', 'item',
]);

const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Extract distinctive entity/keyword terms and quoted phrases from a user question.
 */
const extractQueryTerms = (question) => {
  const quoted = [...question.matchAll(/"([^"]+)"|'([^']+)'/g)]
    .map((m) => (m[1] || m[2] || '').trim())
    .filter((t) => t.length >= 2);

  const rawWords = question
    .replace(/["'?!.,:;()]/g, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w.toLowerCase()));

  const seen = new Set();
  const terms = [];
  for (const term of [...quoted, ...rawWords]) {
    const key = term.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      terms.push(term);
    }
  }
  return terms;
};

/**
 * Score how well a chunk matches distinctive query terms lexically.
 */
const computeLexicalMatch = (content, queryTerms) => {
  if (!content || queryTerms.length === 0) {
    return { lexicalBoost: 0, matchedTerms: [] };
  }

  const lower = content.toLowerCase();
  const matchedTerms = [];

  for (const term of queryTerms) {
    const termLower = term.toLowerCase();
    const wordRegex =
      termLower.length >= 4
        ? new RegExp(`\\b${escapeRegex(termLower)}`, 'i')
        : new RegExp(`\\b${escapeRegex(termLower)}\\b`, 'i');
    if (wordRegex.test(content) || (termLower.length >= 4 && lower.includes(termLower))) {
      matchedTerms.push(term);
    }
  }

  if (matchedTerms.length === 0) {
    return { lexicalBoost: 0, matchedTerms: [] };
  }

  const coverage = matchedTerms.length / queryTerms.length;
  // Extra boost if the chunk pairs the matched term with pricing/stock details
  const hasPriceNearMatch = matchedTerms.some((t) => {
    const nearbyRegex = new RegExp(`${escapeRegex(t)}[\\s\\S]{0,60}£\\d+\\.\\d{2}`, 'i');
    return nearbyRegex.test(content);
  });

  const lexicalBoost = Number((0.35 * coverage + (hasPriceNearMatch ? 0.25 : 0)).toFixed(4));
  return { lexicalBoost, matchedTerms };
};

const FREQUENCY_QUESTION_RE = /\b(how\s+often|frequency|frequently|refresh(ed)?|updat(e|ed)|sync(ed)?|interval)\b/i;
const FREQUENCY_EVIDENCE_RE = /\b(every\s+\d+\s*(?:seconds?|minutes?|hours?|days?|weeks?|months?)|hourly|daily|weekly|monthly)\b/i;

const MIN_RELEVANCE_SCORE = 0.2;
const MIN_SEMANTIC_ONLY_SCORE = 0.52;

/**
 * Evaluate retrieved chunks for relevance and evidence sufficiency.
 */
const validateEvidence = (matches, queryTerms, { strategy = 'hybrid_rrf', hasStructuredContext = false } = {}) => {
  if (hasStructuredContext) {
    return {
      sufficient: true,
      reason: 'Structured records matched query criteria.',
      topScore: matches[0]?.score || 1,
      hasLexicalMatch: true,
      queryTermCount: queryTerms.length,
    };
  }

  if (!Array.isArray(matches) || matches.length === 0) {
    return {
      sufficient: false,
      reason: 'No matching chunks were returned from MongoDB.',
      topScore: 0,
      hasLexicalMatch: false,
    };
  }

  const topScore = Number(matches[0]?.score || 0);
  const hasLexicalMatch = matches.some((m) => Array.isArray(m.matchedTerms) && m.matchedTerms.length > 0);
  const isBroadSummary = strategy === 'multi_page_summary' || queryTerms.length === 0;
  const sufficient = isBroadSummary
    ? topScore >= MIN_RELEVANCE_SCORE
    : hasLexicalMatch || topScore >= MIN_SEMANTIC_ONLY_SCORE;

  return {
    sufficient,
    reason: sufficient
      ? `Sufficient evidence found (topScore=${topScore}, lexicalMatch=${hasLexicalMatch}).`
      : `Low relevance evidence (topScore=${topScore}, no lexical term matches).`,
    topScore,
    hasLexicalMatch,
    queryTermCount: queryTerms.length,
  };
};

/**
 * Penalize chunks that are predominantly multi-language API code boilerplate
 * so prose/fact chunks on the same page rank higher.
 */
const computeBoilerplatePenalty = (content) => {
  if (!content) return 0;
  const codeMarkers = [
    /\bimport\s+[a-zA-Z0-9_.{}]+\b/,
    /\bconst\s+\w+\s*=/,
    /\bfetch\(/,
    /\brequests\.get\(/,
    /\bcurl_init\(/,
    /\bHttpClient\b/,
    /\bURLSession\.shared\b/,
    /\bpackage\s+main\b/,
    /\bJSONSerialization\.jsonObject\b/,
    /\bjson_decode\(/,
  ];
  let hits = 0;
  for (const re of codeMarkers) {
    if (re.test(content)) hits += 1;
  }
  return hits >= 1 ? 0.18 : 0;
};

/**
 * Score how well a chunk's title/URL matches distinctive query terms.
 */
const computeTitleUrlMatch = (title, pageUrl, queryTerms) => {
  const combined = `${title || ''} ${pageUrl || ''}`.toLowerCase();
  if (!combined.trim() || queryTerms.length === 0) return 0;
  let hits = 0;
  for (const term of queryTerms) {
    const t = term.toLowerCase();
    if (t.length >= 3 && combined.includes(t)) {
      hits += 1;
    }
  }
  return hits > 0 ? Number((0.2 * (hits / queryTerms.length)).toFixed(4)) : 0;
};

/**
 * Select topK chunks while encouraging multi-page diversity (up to 2 chunks per page)
 * for comparison/summary strategies without starving single-page multi-chunk topics.
 */
const selectWithStrategy = (reranked, effectiveTopK, strategy, intent = '') => {
  if (strategy !== 'hybrid_diverse' && strategy !== 'multi_page_summary') {
    return reranked.slice(0, effectiveTopK);
  }

  const maxPerPage = strategy === 'multi_page_summary' || intent === 'multi_part' ? 1 : 2;
  const selected = [];
  const usedIds = new Set();
  const pageCounts = new Map();

  for (const item of reranked) {
    const pageKey = (item.pageUrl || item.title || String(item.chunkId)).toLowerCase();
    const cnt = pageCounts.get(pageKey) || 0;
    if (cnt < maxPerPage) {
      pageCounts.set(pageKey, cnt + 1);
      selected.push(item);
      usedIds.add(String(item.chunkId));
      if (selected.length >= effectiveTopK) return selected;
    }
  }

  for (const item of reranked) {
    if (!usedIds.has(String(item.chunkId))) {
      selected.push(item);
      if (selected.length >= effectiveTopK) break;
    }
  }

  return selected;
};

/**
 * Retrieve matching StructuredRecord tables/doc_sections lexically for any website.
 */
const searchGeneralStructuredRecords = async (websiteId, queryTerms) => {
  if (!queryTerms || queryTerms.length === 0) return { context: '', sources: [] };
  const records = await StructuredRecord.find({
    website: websiteId,
    recordType: 'listing',
  }).lean();

  if (records.length === 0) return { context: '', sources: [] };

  const metricTerms = queryTerms.filter((t) =>
    /^(sla|uptime|limit|limits|status|error|codes?|pricing|rate|rates)$/i.test(t)
  );

  const scored = records
    .map((rec) => {
      const headers = Array.isArray(rec.attributes?.headers) ? rec.attributes.headers : [];
      const rows = Array.isArray(rec.attributes?.rows) ? rec.attributes.rows : [];
      const formattedRows = rows.map((r) => {
        if (!Array.isArray(r)) return String(r);
        if (headers.length === r.length && headers.length > 0) {
          return headers.map((h, i) => `${h}: ${r[i]}`).join(' | ');
        }
        return r.join(' | ');
      });
      const rowText = formattedRows.join('\n');
      const headersText = headers.join(' ').trim();
      const titleAndHeaders = `${rec.title || ''} ${headersText}`.trim();
      const fullText = `${titleAndHeaders}\n${rec.description || ''}\n${rowText}`.trim();
      const { matchedTerms } = computeLexicalMatch(fullText, queryTerms);
      // Require at least 1 match in the table's actual column headers
      const headerMatch = computeLexicalMatch(headersText, queryTerms);
      // If question asks about a specific metric (e.g. SLA/uptime), ensure table actually mentions it
      const metricMismatch =
        metricTerms.length > 0 &&
        !metricTerms.some((mt) => fullText.toLowerCase().includes(mt.toLowerCase()));
      const minTerms = Math.max(2, Math.ceil(queryTerms.length * 0.5));
      return {
        rec,
        rowText,
        matchedCount: matchedTerms.length,
        headerHits: headerMatch.matchedTerms.length,
        metricMismatch,
        minTerms,
        score: matchedTerms.length + headerMatch.matchedTerms.length,
      };
    })
    .filter(
      (x) => !x.metricMismatch && x.matchedCount >= Math.min(x.minTerms, queryTerms.length) && x.headerHits >= 1
    )
    .sort((a, b) => b.score - a.score)
    .slice(0, 1);

  if (scored.length === 0) return { context: '', sources: [] };

  const context = scored
    .map(({ rec, rowText }) => {
      const header = `[Structured ${rec.recordType}: ${rec.title || 'Record'} | ${rec.sourceUrl || ''}]`;
      const body = rowText ? `${rec.description || ''}\nTable:\n${rowText}`.trim() : rec.description || '';
      return `${header}\n${body.slice(0, 1800)}`;
    })
    .join('\n\n');

  const sources = scored
    .filter((s) => s.rec.sourceUrl)
    .map((s) => ({ title: s.rec.title || s.rec.sourceUrl, pageUrl: s.rec.sourceUrl }));

  return { context, sources };
};

/**
 * Task 8: Retrieval and Validation Agent
 * Hybrid retrieval: combines Gemini semantic similarity with lexical/entity
 * matching, validates evidence sufficiency, and triggers a bounded retry via LangGraph
 * conditional edge if the initial pass returns insufficient or low-relevance results.
 */
const retrievalAgentNode = async (state) => {
  if (state.halted) return {};

  const question = (state.question || '').trim();
  if (!question) {
    return {
      stage: 'retrieval_skipped',
      retrievalResult: {
        skipped: true,
        reason: 'No question provided; pipeline-only execution',
        matches: [],
      },
      retrievalValidation: {
        sufficient: false,
        shouldRetry: false,
        reason: 'No question provided',
      },
      completedSteps: ['retrieval_agent'],
      messages: [
        makeAgentMessage('retrieval_agent', 'evaluation_agent', 'skipped', 'No question provided; skipping retrieval.'),
      ],
    };
  }

  const opts = state.options || {};
  const strategy = state.questionAnalysis?.retrievalStrategy || 'hybrid_rrf';
  const previousAttempts = Number(state.retrievalAttempts || 0);
  const attempt = previousAttempts + 1;
  const maxAttempts = Math.max(1, Math.min(Number(state.maxRetrievalAttempts || 2), 3));

  // Broaden search window on retry attempt to recover relevant context without looping forever
  const baseTopK = Math.min(Math.max(Number(opts.topK) || 6, 1), 20);
  const strategyBaseK = strategy === 'multi_page_summary' || strategy === 'hybrid_diverse' ? Math.max(baseTopK, 6) : baseTopK;
  const effectiveTopK = attempt === 1 ? strategyBaseK : Math.min(strategyBaseK * 2, 12);
  const candidatePoolK = Math.max(effectiveTopK * 4, 24);

  const exec = await runWithRetry(
    'retrieval_agent',
    async () => {
      const subQuestions =
        Array.isArray(state.questionAnalysis?.subQuestions) && state.questionAnalysis.subQuestions.length > 1
          ? state.questionAnalysis.subQuestions
          : [question];

      const retrieveForQuery = async (qText, topKForQ, allowMultiPerPage) => {
        const baseTerms = extractQueryTerms(qText);
        const queryTerms =
          attempt > 1
            ? [...new Set([...baseTerms, ...baseTerms.filter((t) => t.length >= 6).map((t) => t.slice(0, 5))])]
            : baseTerms;

        let structuredDb = null;
        if (strategy === 'structured' || strategy === 'hybrid_diverse') {
          try {
            structuredDb = await executeStructuredRetrieval(state.websiteId, qText);
          } catch {
            structuredDb = null;
          }
        }

        const generalStructured = await searchGeneralStructuredRecords(state.websiteId, queryTerms);
        const semanticRes = await searchSimilarChunks(state.websiteId, qText, {
          topK: Math.max(topKForQ * 4, 24),
          preferDiversity: false,
        });

        const candMap = new Map();
        for (const m of semanticRes.matches || []) {
          candMap.set(String(m.chunkId), { ...m, semanticScore: m.score });
        }

        if (queryTerms.length > 0) {
          const sortedTerms = [...queryTerms].sort((a, b) => b.length - a.length).slice(0, 4);
          const orClauses = sortedTerms.map((term) => ({
            content: {
              $regex: term.length >= 4 ? `\\b${escapeRegex(term)}` : `\\b${escapeRegex(term)}\\b`,
              $options: 'i',
            },
          }));

          const lexicalChunks = await TextChunk.find({
            website: state.websiteId,
            embeddingStatus: 'completed',
            $or: orClauses,
          })
            .select('+embedding')
            .limit(25);

          const missingChunks = lexicalChunks.filter((c) => !candMap.has(String(c._id)));
          let queryVector = null;
          if (missingChunks.length > 0) {
            try {
              const embRes = await generateEmbeddings(qText);
              queryVector = embRes.embeddings?.[0] || null;
            } catch {
              queryVector = null;
            }
          }

          for (const chunk of missingChunks) {
            const simScore =
              queryVector && Array.isArray(chunk.embedding) && chunk.embedding.length > 0
                ? Number(cosineSimilarity(queryVector, chunk.embedding).toFixed(4))
                : 0;
            candMap.set(String(chunk._id), {
              chunkId: chunk._id,
              chunkNumber: chunk.chunkNumber,
              content: chunk.content,
              pageUrl: chunk.metadata?.pageUrl || '',
              title: chunk.metadata?.title || '',
              headings: Array.isArray(chunk.metadata?.headings) ? chunk.metadata.headings : [],
              score: simScore,
              semanticScore: simScore,
            });
          }
        }

        const isFreqQuery = FREQUENCY_QUESTION_RE.test(qText);
        const rerankedList = [...candMap.values()]
          .map((item) => {
            const safeSem = Number(item.semanticScore || 0);
            const { lexicalBoost, matchedTerms } = computeLexicalMatch(item.content, queryTerms);
            const titleBoost = computeTitleUrlMatch(item.title, item.pageUrl, queryTerms);
            const freqBoost = isFreqQuery && FREQUENCY_EVIDENCE_RE.test(item.content) ? 0.22 : 0;
            const penalty = computeBoilerplatePenalty(item.content);
            const hybridScore = Number((safeSem + lexicalBoost + titleBoost + freqBoost - penalty).toFixed(4));
            return {
              ...item,
              semanticScore: safeSem,
              score: hybridScore,
              lexicalBoost,
              titleBoost,
              matchedTerms,
            };
          })
          .sort((a, b) => b.score - a.score);

        const matches = allowMultiPerPage
          ? selectWithStrategy(rerankedList, topKForQ, strategy, state.questionAnalysis?.intent || '')
          : rerankedList.slice(0, topKForQ);

        const structuredCtx = [structuredDb?.context, generalStructured.context].filter(Boolean).join('\n\n');
        const structuredSrcs = [...(structuredDb?.sources || []), ...generalStructured.sources];
        const subVal = validateEvidence(matches, queryTerms, {
          strategy,
          hasStructuredContext: Boolean(structuredCtx),
        });

        return {
          embeddingModel: semanticRes.embeddingModel,
          totalSearched: semanticRes.totalSearched,
          queryTerms,
          matches,
          structuredContext: structuredCtx,
          structuredSources: structuredSrcs,
          validation: subVal,
        };
      };

      let finalMatches = [];
      let allTerms = [];
      let combinedStructuredContext = '';
      let combinedStructuredSources = [];
      let embeddingModel = '';
      let totalSearched = 0;
      const subQuestionResults = [];

      if (subQuestions.length > 1) {
        const perSubK = 4;
        const mergedMap = new Map();
        const structCtxList = [];
        const structSrcList = [];

        for (const sq of subQuestions) {
          const res = await retrieveForQuery(sq, perSubK, true);
          embeddingModel = res.embeddingModel || embeddingModel;
          totalSearched = Math.max(totalSearched, res.totalSearched || 0);
          allTerms.push(...res.queryTerms);
          if (res.structuredContext) structCtxList.push(res.structuredContext);
          if (res.structuredSources?.length) structSrcList.push(...res.structuredSources);
          subQuestionResults.push({
            subQuestion: sq,
            queryTerms: res.queryTerms,
            matches: res.matches,
            structuredContext: res.structuredContext,
            validation: res.validation,
          });
          for (const m of res.matches) {
            const key = String(m.chunkId);
            if (!mergedMap.has(key) || mergedMap.get(key).score < m.score) {
              mergedMap.set(key, m);
            }
          }
        }
        finalMatches = [...mergedMap.values()].sort((a, b) => b.score - a.score).slice(0, Math.max(effectiveTopK, 6));
        allTerms = [...new Set(allTerms)];
        combinedStructuredContext = [...new Set(structCtxList)].join('\n\n');
        combinedStructuredSources = structSrcList;
      } else {
        const single = await retrieveForQuery(question, effectiveTopK, true);
        embeddingModel = single.embeddingModel;
        totalSearched = single.totalSearched;
        allTerms = single.queryTerms;
        finalMatches = single.matches;
        combinedStructuredContext = single.structuredContext;
        combinedStructuredSources = single.structuredSources;
      }

      // Enrich finalMatches with headings from TextChunk metadata if not already present
      const idsToEnrich = finalMatches.filter((m) => !Array.isArray(m.headings)).map((m) => m.chunkId);
      if (idsToEnrich.length > 0) {
        const metaDocs = await TextChunk.find({ _id: { $in: idsToEnrich } }).select('metadata.headings').lean();
        const headingMap = new Map(metaDocs.map((d) => [String(d._id), d.metadata?.headings || []]));
        finalMatches = finalMatches.map((m) => ({
          ...m,
          headings: Array.isArray(m.headings) ? m.headings : headingMap.get(String(m.chunkId)) || [],
        }));
      }

      return {
        embeddingModel,
        totalSearched,
        queryTerms: allTerms,
        matches: finalMatches,
        structuredContext: combinedStructuredContext,
        structuredSources: combinedStructuredSources,
        subQuestionResults,
      };
    },
    { maxRetries: opts.maxRetries ?? 2 }
  );

  if (!exec.ok) {
    return {
      stage: 'failed',
      halted: true,
      retrievalAttempts: attempt,
      retryCounts: { retrieval_agent: exec.retriesUsed },
      errors: exec.errors,
      messages: [
        makeAgentMessage(
          'retrieval_agent',
          'orchestrator',
          'error',
          `Retrieval failed after ${exec.attempts} attempt(s): ${exec.errors[exec.errors.length - 1]?.message}`
        ),
      ],
    };
  }

  const matches = exec.result?.matches || [];
  const structuredContext = exec.result?.structuredContext || '';
  const validation = validateEvidence(matches, exec.result?.queryTerms || [], {
    strategy,
    hasStructuredContext: Boolean(structuredContext),
  });
  const shouldRetry = !validation.sufficient && attempt < maxAttempts;

  return {
    stage: shouldRetry ? 'retrieval_retry' : 'retrieved',
    retrievalAttempts: attempt,
    retryCounts: { retrieval_agent: exec.retriesUsed + (attempt - 1) },
    errors: exec.errors,
    retrievalValidation: {
      ...validation,
      strategy,
      attempt,
      maxAttempts,
      shouldRetry,
    },
    retrievalResult: {
      skipped: false,
      strategy,
      embeddingModel: exec.result?.embeddingModel,
      totalSearched: exec.result?.totalSearched || 0,
      queryTerms: exec.result?.queryTerms || [],
      matchCount: matches.length,
      matches,
      subQuestionResults: exec.result?.subQuestionResults || [],
      structuredContext,
      structuredSources: exec.result?.structuredSources || [],
      validation,
    },
    completedSteps: attempt === 1 ? ['retrieval_agent'] : [],
    messages: [
      makeAgentMessage(
        'retrieval_agent',
        shouldRetry ? 'retrieval_agent' : 'answer_agent',
        shouldRetry ? 'retry' : 'completed',
        shouldRetry
          ? `Insufficient evidence on attempt ${attempt}/${maxAttempts} (${validation.reason}). Retrying with broadened topK.`
          : `Retrieved ${matches.length} chunk(s) on attempt ${attempt}/${maxAttempts} (${validation.reason}).`
      ),
    ],
  };
};

module.exports = {
  retrievalAgentNode,
};
