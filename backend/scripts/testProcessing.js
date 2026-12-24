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
const { normalizeAndCleanText } = require('../src/services/textProcessingService');

const runTests = async () => {
  await connectDB();

  const server = await new Promise((resolve) => {
    const srv = app.listen(0, () => resolve(srv));
  });

  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const suffix = Date.now();
  const userAEmail = `phase4_userA_${suffix}@example.com`;
  const userBEmail = `phase4_userB_${suffix}@example.com`;
  let userAId;
  let userBId;

  try {
    // Unit check for normalizeAndCleanText
    const dirty = 'Hello\u00A0\u00A0World\u200B!\r\n\r\n\r\n   This   has\t\textra   spaces.\u0007';
    const cleaned = normalizeAndCleanText(dirty);
    assert.equal(cleaned, 'Hello World!\n\nThis has extra spaces.');
    console.log('PASS: normalizeAndCleanText cleans control chars, zero-width chars, and extra spaces');

    // Register User A & User B
    const regARes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Phase4 UserA', email: userAEmail, password: 'Password123!' }),
    });
    const regABody = await regARes.json();
    const tokenA = regABody.token;
    userAId = regABody.user.id;

    const regBRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Phase4 UserB', email: userBEmail, password: 'Password123!' }),
    });
    const regBBody = await regBRes.json();
    const tokenB = regBBody.token;
    userBId = regBBody.user.id;

    // Submit website
    const subRes = await fetch(`${baseUrl}/api/websites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ url: 'https://docs.example.com', title: 'Docs Example' }),
    });
    const subBody = await subRes.json();
    const websiteId = subBody.website._id;

    // 1. Processing before extraction returns 400
    const noExtractRes = await fetch(`${baseUrl}/api/websites/${websiteId}/process`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({}),
    });
    assert.equal(noExtractRes.status, 400);
    console.log('PASS: POST /api/websites/:id/process rejects websites without extracted pages (400)');

    // Seed two ExtractedPage documents with duplicate boilerplate, messy spacing, and multi-paragraph text
    const longPara1 =
      'WebMind AI builds an intelligent retrieval augmented generation pipeline for arbitrary websites. ' +
      'It extracts clean text, preserves headings, and splits large documents into overlapping chunks for accurate semantic search.';
    const longPara2 =
      'Second paragraph explains how vector databases store dense embeddings alongside metadata such as website ID, page URL, title, and chunk number. ' +
      'This allows filtered similarity search per user and per website.';
    const duplicateBoilerplate = 'Cookie Notice: We use essential cookies only.';

    await ExtractedPage.insertMany([
      {
        website: websiteId,
        user: userAId,
        url: 'https://docs.example.com/',
        normalizedUrl: 'https://docs.example.com',
        title: 'Docs   Home\u200B',
        headings: [
          { level: 'h1', text: 'Introduction to   WebMind' },
          { level: 'h2', text: 'Architecture   Overview' },
        ],
        paragraphs: [longPara1, longPara2, longPara1, duplicateBoilerplate],
        rawText: `${longPara1}\n\n${longPara2}`,
        wordCount: 60,
        httpStatus: 200,
      },
      {
        website: websiteId,
        user: userAId,
        url: 'https://docs.example.com/guide',
        normalizedUrl: 'https://docs.example.com/guide',
        title: 'User Guide',
        headings: [{ level: 'h1', text: 'Getting Started' }],
        paragraphs: [
          duplicateBoilerplate,
          'Follow these steps to submit a website URL, extract its pages, and process text chunks for embeddings.',
        ],
        rawText: 'Follow these steps...',
        wordCount: 25,
        httpStatus: 200,
      },
    ]);

    // 2. Invalid chunk config (overlap >= chunkSize) returns 400
    const badConfigRes = await fetch(`${baseUrl}/api/websites/${websiteId}/process`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ chunkSize: 200, chunkOverlap: 250 }),
    });
    assert.equal(badConfigRes.status, 400);
    console.log('PASS: POST /api/websites/:id/process validates chunkSize and chunkOverlap (400)');

    // 3. Process with chunkSize=260, chunkOverlap=60
    const procRes = await fetch(`${baseUrl}/api/websites/${websiteId}/process`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ chunkSize: 260, chunkOverlap: 60, deduplicateAcrossPages: true }),
    });
    const procBody = await procRes.json();
    assert.equal(procRes.status, 200);
    assert.equal(procBody.success, true);
    assert.ok(procBody.chunksCount >= 3);
    assert.equal(procBody.website.chunksCount, procBody.chunksCount);

    // Verify metadata and deduplication
    const cookieOccurrences = procBody.chunks.filter((c) => c.content.includes(duplicateBoilerplate));
    assert.equal(cookieOccurrences.length, 1);

    procBody.chunks.forEach((chunk, idx) => {
      assert.equal(chunk.chunkNumber, idx + 1);
      assert.equal(chunk.metadata.websiteId, websiteId);
      assert.equal(chunk.metadata.chunkNumber, idx + 1);
      assert.ok(chunk.metadata.pageUrl.startsWith('https://docs.example.com'));
      assert.ok(chunk.metadata.title.length > 0);
      assert.equal(chunk.embeddingStatus, 'pending');
    });
    console.log('PASS: POST /api/websites/:id/process cleans, deduplicates, chunks, and attaches metadata');

    // 4. GET /api/websites/:id/chunks returns stored chunks and blocks other users
    const getChunksRes = await fetch(`${baseUrl}/api/websites/${websiteId}/chunks`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    const getChunksBody = await getChunksRes.json();
    assert.equal(getChunksRes.status, 200);
    assert.equal(getChunksBody.chunksCount, procBody.chunksCount);

    const forbiddenChunksRes = await fetch(`${baseUrl}/api/websites/${websiteId}/chunks`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(forbiddenChunksRes.status, 403);
    console.log('PASS: GET /api/websites/:id/chunks returns chunks to owner and blocks others (403)');

    // 5. Deleting website cleans up TextChunk records
    const delRes = await fetch(`${baseUrl}/api/websites/${websiteId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(delRes.status, 200);
    const remainingChunks = await TextChunk.countDocuments({ website: websiteId });
    assert.equal(remainingChunks, 0);
    console.log('PASS: Deleting website removes associated TextChunk records');

    console.log('\nAll Phase 4 data cleaning and text processing tests passed!');
  } finally {
    if (userAId || userBId) {
      const ids = [userAId, userBId].filter(Boolean);
      await TextChunk.deleteMany({ user: { $in: ids } });
      await ExtractedPage.deleteMany({ user: { $in: ids } });
      await Website.deleteMany({ user: { $in: ids } });
    }
    await User.deleteMany({ email: { $in: [userAEmail, userBEmail] } });
    await mongoose.connection.close();
    await new Promise((resolve) => server.close(resolve));
  }
};

runTests().catch(async (error) => {
  console.error('Test failed:', error);
  await mongoose.connection.close().catch(() => {});
  process.exit(1);
});
