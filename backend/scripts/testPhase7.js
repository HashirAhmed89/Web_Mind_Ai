const assert = require('node:assert/strict');
const fs = require('node:fs');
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
  const testEmail = `phase7_tester_${Date.now()}@example.com`;
  let userId = null;
  let websiteId = null;
  let trainFile = null;
  let valFile = null;

  try {
    // 1. Register temp user
    const regRes = await fetch(`${apiBase}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Phase7 Tester',
        email: testEmail,
        password: 'Password123!',
      }),
    });
    assert.equal(regRes.status, 201);
    const { token } = await regRes.json();

    // 2. Create website
    const siteRes = await fetch(`${apiBase}/api/websites`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        url: 'https://webmind-phase7.example.com',
        title: 'WebMind Phase 7 Docs',
      }),
    });
    assert.equal(siteRes.status, 201);
    const siteBody = await siteRes.json();
    websiteId = siteBody.website._id;
    userId = siteBody.website.user;

    // 3. Seed realistic extracted pages
    await ExtractedPage.insertMany([
      {
        website: websiteId,
        user: userId,
        url: 'https://webmind-phase7.example.com/architecture',
        normalizedUrl: 'https://webmind-phase7.example.com/architecture',
        title: 'Backend Architecture',
        headings: [{ level: 'h1', text: 'Backend Architecture' }],
        paragraphs: [
          'WebMind AI uses Node.js, Express, and MongoDB to store extracted website pages and processed text chunks.',
        ],
        rawText:
          'WebMind AI uses Node.js, Express, and MongoDB to store extracted website pages and processed text chunks.',
        wordCount: 17,
      },
      {
        website: websiteId,
        user: userId,
        url: 'https://webmind-phase7.example.com/embeddings',
        normalizedUrl: 'https://webmind-phase7.example.com/embeddings',
        title: 'Vector Embeddings',
        headings: [{ level: 'h1', text: 'Vector Embeddings' }],
        paragraphs: [
          'Phase 6 generates 768-dimensional vector embeddings using nomic-embed-text and ranks chunks with cosine similarity.',
        ],
        rawText:
          'Phase 6 generates 768-dimensional vector embeddings using nomic-embed-text and ranks chunks with cosine similarity.',
        wordCount: 15,
      },
      {
        website: websiteId,
        user: userId,
        url: 'https://webmind-phase7.example.com/llm',
        normalizedUrl: 'https://webmind-phase7.example.com/llm',
        title: 'Local LLM Inference',
        headings: [{ level: 'h1', text: 'Local LLM Inference' }],
        paragraphs: [
          'WebMind AI runs qwen2.5:0.5b locally through Ollama with all model weights stored on the D drive.',
        ],
        rawText:
          'WebMind AI runs qwen2.5:0.5b locally through Ollama with all model weights stored on the D drive.',
        wordCount: 17,
      },
      {
        website: websiteId,
        user: userId,
        url: 'https://webmind-phase7.example.com/security',
        normalizedUrl: 'https://webmind-phase7.example.com/security',
        title: 'API Security',
        headings: [{ level: 'h1', text: 'API Security' }],
        paragraphs: [
          'All website management, embedding, and dataset endpoints require a valid JWT Bearer token.',
        ],
        rawText:
          'All website management, embedding, and dataset endpoints require a valid JWT Bearer token.',
        wordCount: 14,
      },
    ]);

    await Website.findByIdAndUpdate(websiteId, { extractedPagesCount: 4 });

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
    assert.equal(procRes.status, 200, JSON.stringify(procBody));
    console.log(`PASS: Processed ${procBody.chunksCount} chunks for Phase 7`);

    // 5. Generate & export custom JSONL dataset
    const dsRes = await fetch(`${apiBase}/api/websites/${websiteId}/dataset`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ validationRatio: 0.3 }),
    });
    const dsBody = await dsRes.json();
    console.log('\n=== POST /api/websites/:id/dataset ===');
    console.log(JSON.stringify({ ...dsBody, sample: '[omitted]' }, null, 2));
    assert.equal(dsRes.status, 200);
    assert.ok(dsBody.trainCount >= 2);
    assert.ok(dsBody.validationCount >= 1);
    trainFile = dsBody.trainFile;
    valFile = dsBody.valFile;
    assert.ok(fs.existsSync(trainFile), 'train JSONL file should exist');
    assert.ok(fs.existsSync(valFile), 'val JSONL file should exist');

    // 6. Create real domain-adapted Ollama model
    const adaptRes = await fetch(`${apiBase}/api/websites/${websiteId}/adapt`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        modelName: 'webmind-qwen2.5:0.5b',
        baseModel: 'qwen2.5:0.5b',
      }),
    });
    const adaptBody = await adaptRes.json();
    console.log('\n=== POST /api/websites/:id/adapt ===');
    console.log(JSON.stringify(adaptBody, null, 2));
    assert.equal(adaptRes.status, 200, JSON.stringify(adaptBody));
    assert.equal(adaptBody.modelName, 'webmind-qwen2.5:0.5b');

    // 7. Run real evaluation comparing qwen2.5:0.5b vs webmind-qwen2.5:0.5b
    const evalRes = await fetch(`${apiBase}/api/websites/${websiteId}/evaluate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        baseModel: 'qwen2.5:0.5b',
        adaptedModel: 'webmind-qwen2.5:0.5b',
        validationRatio: 0.3,
      }),
    });
    const evalBody = await evalRes.json();
    console.log('\n=== POST /api/websites/:id/evaluate ===');
    console.log(JSON.stringify(evalBody, null, 2));
    assert.equal(evalRes.status, 200, JSON.stringify(evalBody));
    assert.ok(evalBody.baseEval.totalEvaluated >= 1);
    assert.ok(evalBody.adaptedEval.totalEvaluated >= 1);

    console.log('\nAll Phase 7 real dataset, adaptation, and evaluation tests passed!');
  } finally {
    if (trainFile && fs.existsSync(trainFile)) fs.unlinkSync(trainFile);
    if (valFile && fs.existsSync(valFile)) fs.unlinkSync(valFile);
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
  console.error('Phase 7 test failed:', error);
  await mongoose.connection.close().catch(() => {});
  process.exit(1);
});
