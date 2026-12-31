const assert = require('node:assert/strict');
const http = require('node:http');
const axios = require('axios');
const dotenv = require('dotenv');
const mongoose = require('mongoose');

dotenv.config();

const app = require('../src/app');
const connectDB = require('../src/config/db');
const User = require('../src/models/User');
const Website = require('../src/models/Website');
const ExtractedPage = require('../src/models/ExtractedPage');
const TextChunk = require('../src/models/TextChunk');
const AgentWorkflowRun = require('../src/models/AgentWorkflowRun');
const { runAgentWorkflow } = require('../src/agents/workflowGraph');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const waitForWebsiteReadyOrFailed = async (websiteId, timeoutMs = 45000) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const doc = await Website.findById(websiteId);
    if (doc && (doc.processingStage === 'ready' || doc.processingStage === 'failed')) {
      return doc;
    }
    await sleep(300);
  }
  return Website.findById(websiteId);
};

const createMockSite = () =>
  http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html>
      <html>
        <head><title>WebMind Auto Test Site</title></head>
        <body>
          <h1>Automatic Processing Works</h1>
          <p>WebMind AI extracts, cleans, chunks, and embeds website content automatically using LangGraph agents.</p>
          <p>This test verifies Stage 1 end-to-end background processing and granular stage tracking.</p>
        </body>
      </html>`);
  });

const createFailingSite = () =>
  http.createServer((_req, res) => {
    res.writeHead(500, { 'Content-Type': 'text/html' });
    res.end('<html><body>Internal error</body></html>');
  });

const main = async () => {
  console.log('\n=== Stage 1: Automatic Website Processing Tests ===\n');
  await connectDB();

  const apiServer = http.createServer(app);
  const okSiteServer = createMockSite();
  const failSiteServer = createFailingSite();

  await new Promise((r) => apiServer.listen(0, '127.0.0.1', r));
  await new Promise((r) => okSiteServer.listen(0, '127.0.0.1', r));
  await new Promise((r) => failSiteServer.listen(0, '127.0.0.1', r));

  const apiBase = `http://127.0.0.1:${apiServer.address().port}`;
  const okUrl = `http://127.0.0.1:${okSiteServer.address().port}/`;
  const failUrl = `http://127.0.0.1:${failSiteServer.address().port}/`;
  const client = axios.create({ baseURL: apiBase, validateStatus: () => true });

  const ts = Date.now();
  let userAId;
  let userBId;
  const createdSiteIds = [];

  try {
    const regA = await client.post('/api/auth/register', {
      name: 'Auto Tester A',
      email: `auto_a_${ts}@example.com`,
      password: 'Password123!',
    });
    assert.equal(regA.status, 201);
    const tokenA = regA.data.token;
    userAId = regA.data.user.id;

    const regB = await client.post('/api/auth/register', {
      name: 'Auto Tester B',
      email: `auto_b_${ts}@example.com`,
      password: 'Password123!',
    });
    assert.equal(regB.status, 201);
    const tokenB = regB.data.token;
    userBId = regB.data.user.id;

    const authA = { Authorization: `Bearer ${tokenA}` };
    const authB = { Authorization: `Bearer ${tokenB}` };

    // 1. Non-blocking POST /api/websites triggers automatic LangGraph pipeline
    const t0 = Date.now();
    const createOk = await client.post('/api/websites', { url: okUrl, title: 'Auto OK Site' }, { headers: authA });
    const elapsedMs = Date.now() - t0;
    assert.equal(createOk.status, 201);
    assert.equal(createOk.data.autoProcessingStarted, true);
    assert.ok(elapsedMs < 5000, `POST /api/websites should return immediately (took ${elapsedMs}ms)`);
    const okSiteId = createOk.data.website._id;
    createdSiteIds.push(okSiteId);
    console.log(`PASS: POST /api/websites returned 201 non-blocking in ${elapsedMs}ms with autoProcessingStarted=true`);

    // 2. Wait for automatic background workflow to complete all stages -> ready
    const finishedOk = await waitForWebsiteReadyOrFailed(okSiteId);
    assert.equal(finishedOk.processingStage, 'ready', `Expected ready, got ${finishedOk.processingStage} (${finishedOk.errorMessage})`);
    assert.equal(finishedOk.status, 'completed');

    const pagesCount = await ExtractedPage.countDocuments({ website: okSiteId });
    const chunksCount = await TextChunk.countDocuments({ website: okSiteId });
    const embeddedCount = await TextChunk.countDocuments({ website: okSiteId, embeddingStatus: 'completed' });
    assert.ok(pagesCount >= 1, 'Expected at least 1 extracted page');
    assert.ok(chunksCount >= 1, 'Expected at least 1 processed text chunk');
    assert.equal(embeddedCount, chunksCount, 'Expected all chunks to have completed embeddings');
    console.log(`PASS: Automatic pipeline reached ready (pages=${pagesCount}, chunks=${chunksCount}, embedded=${embeddedCount})`);

    // 3. Duplicate processing prevention via skipFlags on re-run
    const rerun = await client.post(
      '/api/agents/workflows/run',
      { websiteId: okSiteId, options: { maxPages: 2, maxRetries: 0 } },
      { headers: authA }
    );
    assert.equal(rerun.status, 200);
    assert.equal(rerun.data.run.skipFlags.skipExtraction, true);
    assert.equal(rerun.data.run.skipFlags.skipProcessing, true);
    assert.equal(rerun.data.run.skipFlags.skipEmbedding, true);
    console.log('PASS: Duplicate processing prevented via skipFlags on already-ready website');

    // 4. Cross-user access blocked (403)
    const crossGet = await client.get(`/api/websites/${okSiteId}`, { headers: authB });
    const crossRun = await client.post('/api/agents/workflows/run', { websiteId: okSiteId }, { headers: authB });
    assert.equal(crossGet.status, 403);
    assert.equal(crossRun.status, 403);
    console.log('PASS: Cross-user website and workflow access blocked (403)');

    // 5. Failed workflow handling + Retry Processing flow
    const createFail = await client.post('/api/websites', { url: failUrl, title: 'Auto Fail Site' }, { headers: authA });
    assert.equal(createFail.status, 201);
    const failSiteId = createFail.data.website._id;
    createdSiteIds.push(failSiteId);

    const finishedFail = await waitForWebsiteReadyOrFailed(failSiteId, 30000);
    assert.equal(finishedFail.processingStage, 'failed');
    assert.equal(finishedFail.status, 'failed');
    assert.ok(finishedFail.errorMessage, 'Expected errorMessage on failed website');
    console.log(`PASS: Failed workflow marked website as failed with error: "${finishedFail.errorMessage}"`);

    // Retry via workflow API (with maxRetries: 0 for speed) still reports clean failure state
    const retryRes = await client.post(
      '/api/agents/workflows/run',
      { websiteId: failSiteId, options: { maxRetries: 0 } },
      { headers: authA }
    );
    assert.equal(retryRes.status, 500);
    assert.equal(retryRes.data.status, 'failed');
    console.log('PASS: Retry Processing endpoint executes cleanly and persists failed status when upstream fails');

    // 6. Concurrent duplicate-run guard check (409 WORKFLOW_ALREADY_RUNNING)
    const p1 = runAgentWorkflow({ userId: userAId, websiteId: failSiteId, options: { maxRetries: 1 } });
    await assert.rejects(
      () => runAgentWorkflow({ userId: userAId, websiteId: failSiteId, options: { maxRetries: 0 } }),
      (err) => err.code === 'WORKFLOW_ALREADY_RUNNING' && err.statusCode === 409
    );
    await p1.catch(() => {});
    console.log('PASS: Concurrent duplicate workflow rejected with 409 WORKFLOW_ALREADY_RUNNING');

    console.log('\nAll Stage 1 automatic website processing tests passed!\n');
  } finally {
    if (createdSiteIds.length > 0) {
      await AgentWorkflowRun.deleteMany({ website: { $in: createdSiteIds } });
      await TextChunk.deleteMany({ website: { $in: createdSiteIds } });
      await ExtractedPage.deleteMany({ website: { $in: createdSiteIds } });
      await Website.deleteMany({ _id: { $in: createdSiteIds } });
    }
    if (userAId || userBId) {
      await User.deleteMany({ _id: { $in: [userAId, userBId].filter(Boolean) } });
    }
    await new Promise((r) => apiServer.close(r));
    await new Promise((r) => okSiteServer.close(r));
    await new Promise((r) => failSiteServer.close(r));
    await mongoose.disconnect();
  }
};

main().catch((err) => {
  console.error('Stage 1 test failed:', err);
  process.exit(1);
});
