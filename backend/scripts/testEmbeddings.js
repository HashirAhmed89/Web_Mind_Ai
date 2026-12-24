const assert = require('node:assert/strict');
const dotenv = require('dotenv');
const mongoose = require('mongoose');

dotenv.config();

const app = require('../src/app');
const connectDB = require('../src/config/db');
const User = require('../src/models/User');
const Website = require('../src/models/Website');
const ExtractedPage = require('../src/models/ExtractedPage');
const TextChunk = require('../src/models/TextChunk');

const runTests = async () => {
  await connectDB();

  const apiServer = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });

  const apiBase = `http://127.0.0.1:${apiServer.address().port}`;
  const testEmail = `phase6_tester_${Date.now()}@example.com`;
  let userId = null;
  let websiteId = null;

  try {
    // 1. Register user
    const regRes = await fetch(`${apiBase}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Phase6 Tester',
        email: testEmail,
        password: 'Password123!',
      }),
    });
    assert.equal(regRes.status, 201);
    const regBody = await regRes.json();
    const token = regBody.token;

    // 2. Create website
    const siteRes = await fetch(`${apiBase}/api/websites`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        url: 'https://webmind-docs.example.com',
        title: 'WebMind AI Documentation',
      }),
    });
    assert.equal(siteRes.status, 201);
    const siteBody = await siteRes.json();
    websiteId = siteBody.website._id;
    userId = siteBody.website.user;

    // 3. Seed realistic extracted website pages (simulating Phase 3 output)
    await ExtractedPage.insertMany([
      {
        website: websiteId,
        user: userId,
        url: 'https://webmind-docs.example.com/overview',
        normalizedUrl: 'https://webmind-docs.example.com/overview',
        title: 'WebMind AI Overview',
        headings: [{ level: 'h1', text: 'WebMind AI Overview' }],
        paragraphs: [
          'WebMind AI is a local-first website intelligence backend built with Node.js, Express, and MongoDB.',
          'It extracts clean text from websites, splits content into 800-character chunks with 150-character overlap, and answers questions using Ollama.',
        ],
        rawText:
          'WebMind AI is a local-first website intelligence backend built with Node.js, Express, and MongoDB. It extracts clean text from websites, splits content into 800-character chunks with 150-character overlap, and answers questions using Ollama.',
        wordCount: 36,
      },
      {
        website: websiteId,
        user: userId,
        url: 'https://webmind-docs.example.com/models',
        normalizedUrl: 'https://webmind-docs.example.com/models',
        title: 'Models and Embeddings',
        headings: [{ level: 'h1', text: 'Models and Embeddings' }],
        paragraphs: [
          'For Phase 6 vector embeddings, WebMind AI uses nomic-embed-text running locally via Ollama.',
          'For Phase 5 and Phase 6 answer generation, WebMind AI uses the qwen2.5:0.5b chat model and stores all models on the D drive.',
        ],
        rawText:
          'For Phase 6 vector embeddings, WebMind AI uses nomic-embed-text running locally via Ollama. For Phase 5 and Phase 6 answer generation, WebMind AI uses the qwen2.5:0.5b chat model and stores all models on the D drive.',
        wordCount: 38,
      },
    ]);

    await Website.findByIdAndUpdate(websiteId, { extractedPagesCount: 2 });

    // 4. Process into chunks (Phase 4)
    const procRes = await fetch(`${apiBase}/api/websites/${websiteId}/process`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ chunkSize: 300, chunkOverlap: 50 }),
    });
    const procBody = await procRes.json();
    assert.equal(procRes.status, 200, `Process failed: ${JSON.stringify(procBody)}`);
    assert.ok(procBody.chunksCount >= 2, 'Expected at least 2 chunks');
    console.log(`PASS: Processed website into ${procBody.chunksCount} chunks`);

    // 5. Generate real embeddings via Ollama (nomic-embed-text)
    const embedRes = await fetch(`${apiBase}/api/websites/${websiteId}/embed`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({}),
    });
    const embedBody = await embedRes.json();
    console.log('=== POST /api/websites/:id/embed ===');
    console.log(JSON.stringify(embedBody, null, 2));
    assert.equal(embedRes.status, 200);
    assert.equal(embedBody.success, true);
    assert.equal(embedBody.completedTotal, procBody.chunksCount);
    assert.ok(embedBody.dimensions > 100, 'Expected real embedding vector dimensions');

    // 6. Verify embedding status endpoint & MongoDB persistence
    const statusRes = await fetch(`${apiBase}/api/websites/${websiteId}/embeddings`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const statusBody = await statusRes.json();
    assert.equal(statusRes.status, 200);
    assert.equal(statusBody.counts.completed, procBody.chunksCount);
    assert.equal(statusBody.counts.pending, 0);
    console.log('PASS: GET /api/websites/:id/embeddings reports all chunks embedded');

    // 7. Semantic similarity search
    const searchRes = await fetch(`${apiBase}/api/websites/${websiteId}/search`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        query: 'Which embedding model does WebMind AI use?',
        topK: 2,
      }),
    });
    const searchBody = await searchRes.json();
    console.log('\n=== POST /api/websites/:id/search ===');
    console.log(JSON.stringify(searchBody, null, 2));
    assert.equal(searchRes.status, 200);
    assert.ok(searchBody.matches.length > 0);
    assert.ok(searchBody.matches[0].content.includes('nomic-embed-text'));
    console.log('PASS: Similarity search ranked the nomic-embed-text chunk #1');

    // 8. Complete RAG workflow (/api/websites/:id/ask) using real qwen2.5:0.5b
    const askRes = await fetch(`${apiBase}/api/websites/${websiteId}/ask`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        question: 'Which embedding model and chat model does WebMind AI use?',
        topK: 2,
      }),
    });
    const askBody = await askRes.json();
    console.log('\n=== POST /api/websites/:id/ask (Full RAG) ===');
    console.log(JSON.stringify(askBody, null, 2));
    assert.equal(askRes.status, 200);
    assert.equal(askBody.success, true);
    assert.equal(askBody.provider, 'ollama');
    assert.equal(askBody.model, 'qwen2.5:0.5b');
    assert.ok(askBody.answer.toLowerCase().includes('nomic-embed-text'));
    assert.ok(askBody.sources.length > 0);
    console.log('\nAll Phase 6 real RAG integration tests passed!');
  } finally {
    if (websiteId) {
      await TextChunk.deleteMany({ website: websiteId }).catch(() => {});
      await ExtractedPage.deleteMany({ website: websiteId }).catch(() => {});
      await Website.deleteOne({ _id: websiteId }).catch(() => {});
    }
    if (userId) {
      await User.deleteOne({ _id: userId }).catch(() => {});
    }
    await mongoose.connection.close().catch(() => {});
    await new Promise((resolve) => apiServer.close(resolve));
  }
};

runTests().catch(async (error) => {
  console.error('Phase 6 test failed:', error);
  await mongoose.connection.close().catch(() => {});
  process.exit(1);
});
