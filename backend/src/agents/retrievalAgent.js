const TextChunk = require('../models/TextChunk');
const { searchSimilarChunks, cosineSimilarity, generateEmbeddings } = require('../services/embeddingService');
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
    const wordRegex = new RegExp(`\\b${escapeRegex(termLower)}\\b`, 'i');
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

/**
 * Task 8: Retrieval Agent
 * Hybrid retrieval: combines nomic-embed-text semantic similarity with lexical/entity
 * matching and re-ranking so exact product/entity chunks are reliably surfaced.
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
      completedSteps: ['retrieval_agent'],
      messages: [
        makeAgentMessage('retrieval_agent', 'evaluation_agent', 'skipped', 'No question provided; skipping retrieval.'),
      ],
    };
  }

  const opts = state.options || {};
  const topK = Math.min(Math.max(Number(opts.topK) || 4, 1), 20);
  const candidatePoolK = Math.max(topK * 4, 20);

  const exec = await runWithRetry(
    'retrieval_agent',
    async () => {
      const semanticRes = await searchSimilarChunks(state.websiteId, question, { topK: candidatePoolK });
      const queryTerms = extractQueryTerms(question);

      const candidateMap = new Map();
      for (const m of semanticRes.matches || []) {
        candidateMap.set(String(m.chunkId), {
          ...m,
          semanticScore: m.score,
        });
      }

      // Also fetch any chunks in MongoDB that lexically contain distinctive query terms
      // in case dense embeddings ranked them outside the top candidatePoolK.
      if (queryTerms.length > 0) {
        const orClauses = queryTerms.map((term) => ({
          content: { $regex: `\\b${escapeRegex(term)}\\b`, $options: 'i' },
        }));

        const lexicalChunks = await TextChunk.find({
          website: state.websiteId,
          embeddingStatus: 'completed',
          $or: orClauses,
        })
          .select('+embedding')
          .limit(10);

        const missingChunks = lexicalChunks.filter((c) => !candidateMap.has(String(c._id)));
        let queryVector = null;
        if (missingChunks.length > 0) {
          const embRes = await generateEmbeddings(question);
          queryVector = embRes.embeddings?.[0] || null;
        }

        for (const chunk of missingChunks) {
          const simScore =
            queryVector && Array.isArray(chunk.embedding) && chunk.embedding.length > 0
              ? Number(cosineSimilarity(queryVector, chunk.embedding).toFixed(4))
              : 0;
          candidateMap.set(String(chunk._id), {
            chunkId: chunk._id,
            chunkNumber: chunk.chunkNumber,
            content: chunk.content,
            pageUrl: chunk.metadata?.pageUrl || '',
            title: chunk.metadata?.title || '',
            score: simScore,
            semanticScore: simScore,
          });
        }
      }

      // Re-rank all candidates using hybrid score = semanticScore + lexicalBoost
      const reranked = [...candidateMap.values()]
        .map((item) => {
          const { lexicalBoost, matchedTerms } = computeLexicalMatch(item.content, queryTerms);
          const hybridScore = Number((item.semanticScore + lexicalBoost).toFixed(4));
          return {
            ...item,
            score: hybridScore,
            lexicalBoost,
            matchedTerms,
          };
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, topK);

      return {
        embeddingModel: semanticRes.embeddingModel,
        totalSearched: semanticRes.totalSearched,
        queryTerms,
        matches: reranked,
      };
    },
    { maxRetries: opts.maxRetries ?? 2 }
  );

  if (!exec.ok) {
    return {
      stage: 'failed',
      halted: true,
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
  return {
    stage: 'retrieved',
    retryCounts: { retrieval_agent: exec.retriesUsed },
    errors: exec.errors,
    retrievalResult: {
      skipped: false,
      embeddingModel: exec.result?.embeddingModel,
      totalSearched: exec.result?.totalSearched || 0,
      queryTerms: exec.result?.queryTerms || [],
      matchCount: matches.length,
      matches,
    },
    completedSteps: ['retrieval_agent'],
    messages: [
      makeAgentMessage(
        'retrieval_agent',
        'answer_agent',
        'completed',
        `Retrieved ${matches.length} relevant chunk(s) via hybrid ranking (top score: ${matches[0]?.score ?? 'N/A'}, matched terms: ${matches[0]?.matchedTerms?.join(', ') || 'none'}).`
      ),
    ],
  };
};

module.exports = {
  retrievalAgentNode,
};
