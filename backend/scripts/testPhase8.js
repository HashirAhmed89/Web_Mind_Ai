const assert = require('node:assert/strict');
const http = require('node:http');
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
const { runWithRetry } = require('../src/agents/agentHelpers');

const createTestWebsiteServer = () =>
  http.createServer((req, res) => {
    if (req.url === '/' || req.url === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html>
  <head><title>WebMind Phase 8 Test Bookstore</title></head>
  <body>
    <main>
      <h1>Science Fiction Catalog</h1>
      <p>Dune £54.86 In stock Add to basket</p>
      <p>Foundation £32.42 In stock Add to basket</p>
      <p>Ready Player One £19.07 In stock Add to basket</p>
    </main>
  </body>
</html>`);
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

const runTests = async () => {
  await connectDB();

  const apiServer = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const siteServer = await new Promise((resolve) => {
    const srv = createTestWebsiteServer();
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });

  const apiBase = `http://127.0.0.1:${apiServer.address().port}`;
  const siteUrl = `http://127.0.0.1:${siteServer.address().port}/`;
  const testEmail = `phase8_tester_${Date.now()}@example.com`;
  let userId = null;
  let websiteId = null;

  try {
    // 1. Test retry & error detection helper (Task 14)
    let flakyCount = 0;
    const retryOk = await runWithRetry(
      'test_agent',
      async () => {
        flakyCount += 1;
        if (flakyCount < 3) {
          throw new Error(`Transient error #${flakyCount}`);
        }
        return 'recovered';
      },
      { maxRetries: 2, baseDelayMs: 10 }
    );
    assert.equal(retryOk.ok, true);
    assert.equal(retryOk.attempts, 3);
    assert.equal(retryOk.retriesUsed, 2);
    assert.equal(retryOk.errors.length, 2);

    const retryFail = await runWithRetry(
      'test_agent',
      async () => {
        throw new Error('Permanent failure');
      },
      { maxRetries: 2, baseDelayMs: 10 }
    );
    assert.equal(retryFail.ok, false);
    assert.equal(retryFail.errors.length, 3);
    console.log('PASS: Error detection & retry mechanism verified');

    // 2. Register user & check auth on /api/agents/architecture
    const unauthRes = await fetch(`${apiBase}/api/agents/architecture`);
    assert.equal(unauthRes.status, 401);

    const regRes = await fetch(`${apiBase}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Phase8 Tester',
        email: testEmail,
        password: 'Password123!',
      }),
    });
    assert.equal(regRes.status, 201);
    const { token, user } = await regRes.json();
    userId = user._id || user.id;

    const archRes = await fetch(`${apiBase}/api/agents/architecture`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const archBody = await archRes.json();
    assert.equal(archRes.status, 200);
    assert.equal(archBody.framework, '@langchain/langgraph');
    assert.ok(archBody.agents.length >= 7);
    console.log('PASS: GET /api/agents/architecture verified (@langchain/langgraph)');

    // 3. Create website
    const siteRes = await fetch(`${apiBase}/api/websites`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        url: siteUrl,
        title: 'WebMind Phase 8 Test Bookstore',
      }),
    });
    assert.equal(siteRes.status, 201);
    const siteBody = await siteRes.json();
    websiteId = siteBody.website._id;

    // 4. First full automated workflow run (extract -> process -> embed -> retrieve -> answer -> evaluate)
    const run1Res = await fetch(`${apiBase}/api/agents/workflows/run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        websiteId,
        question: 'What is the price and availability of "Dune"?',
        options: { maxPages: 1, chunkSize: 300, chunkOverlap: 50, topK: 2 },
      }),
    });
    const run1Body = await run1Res.json();
    console.log('\n=== Workflow Run 1 (Full Automated Pipeline + QA) ===');
    console.log(
      JSON.stringify(
        {
          workflowId: run1Body.workflowId,
          status: run1Body.status,
          completedSteps: run1Body.run?.completedSteps,
          skipFlags: run1Body.run?.skipFlags,
          answer: run1Body.run?.results?.answer?.answer,
          evaluation: run1Body.run?.results?.evaluation,
        },
        null,
        2
      )
    );
    assert.equal(run1Res.status, 200);
    assert.equal(run1Body.status, 'completed');
    assert.equal(run1Body.run.skipFlags.skipExtraction, false);
    assert.equal(run1Body.run.skipFlags.skipProcessing, false);
    assert.equal(run1Body.run.skipFlags.skipEmbedding, false);
    assert.ok(run1Body.run.completedSteps.includes('website_agent'));
    assert.ok(run1Body.run.completedSteps.includes('extraction_agent'));
    assert.ok(run1Body.run.completedSteps.includes('processing_agent'));
    assert.ok(run1Body.run.completedSteps.includes('embedding_agent'));
    assert.ok(run1Body.run.completedSteps.includes('retrieval_agent'));
    assert.ok(run1Body.run.completedSteps.includes('answer_agent'));
    assert.ok(run1Body.run.completedSteps.includes('evaluation_agent'));
    assert.ok(run1Body.run.results.answer.answer.includes('54.86'));
    assert.equal(run1Body.run.results.evaluation.passed, true);
    console.log('PASS: Full automated 7-agent workflow completed and answered accurately');

    // 5. Second workflow run: verify idempotency (skip unnecessary repeated operations) + refusal evaluation
    const run2Res = await fetch(`${apiBase}/api/agents/workflows/run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        websiteId,
        question: 'What is the customer rating in stars and publication year of "Dune"?',
        options: { topK: 2 },
      }),
    });
    const run2Body = await run2Res.json();
    console.log('\n=== Workflow Run 2 (Skip Repeated Ops + Unsupported Refusal) ===');
    console.log(
      JSON.stringify(
        {
          workflowId: run2Body.workflowId,
          status: run2Body.status,
          skipFlags: run2Body.run?.skipFlags,
          answer: run2Body.run?.results?.answer?.answer,
          evaluation: run2Body.run?.results?.evaluation,
        },
        null,
        2
      )
    );
    assert.equal(run2Res.status, 200);
    assert.equal(run2Body.status, 'completed');
    assert.equal(run2Body.run.skipFlags.skipExtraction, true);
    assert.equal(run2Body.run.skipFlags.skipProcessing, true);
    assert.equal(run2Body.run.skipFlags.skipEmbedding, true);
    assert.equal(run2Body.run.results.evaluation.isRefusal, true);
    assert.equal(run2Body.run.results.evaluation.passed, true);
    console.log('PASS: Prevented repeated extraction/processing/embedding & verified refusal');

    // 6. Human approval gate: pause (202) -> reject -> rejected
    const pauseRejectRes = await fetch(`${apiBase}/api/agents/workflows/run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        websiteId,
        question: 'What is the price of "Foundation"?',
        options: { requireApproval: true },
      }),
    });
    const pauseRejectBody = await pauseRejectRes.json();
    assert.equal(pauseRejectRes.status, 202);
    assert.equal(pauseRejectBody.status, 'awaiting_approval');
    assert.equal(pauseRejectBody.interrupted, true);

    const rejectRes = await fetch(
      `${apiBase}/api/agents/workflows/${pauseRejectBody.workflowId}/approve`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ approved: false, reason: 'Reviewer rejected test run' }),
      }
    );
    const rejectBody = await rejectRes.json();
    assert.equal(rejectRes.status, 200);
    assert.equal(rejectBody.status, 'rejected');
    console.log('PASS: Human approval gate pause & rejection verified');

    // 7. Human approval gate: pause (202) -> approve -> completed
    const pauseApproveRes = await fetch(`${apiBase}/api/agents/workflows/run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        websiteId,
        question: 'What is the price of "Foundation"?',
        options: { requireApproval: true },
      }),
    });
    const pauseApproveBody = await pauseApproveRes.json();
    assert.equal(pauseApproveRes.status, 202);

    const approveRes = await fetch(
      `${apiBase}/api/agents/workflows/${pauseApproveBody.workflowId}/approve`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ approved: true, reason: 'Approved by reviewer' }),
      }
    );
    const approveBody = await approveRes.json();
    assert.equal(approveRes.status, 200);
    assert.equal(approveBody.status, 'completed');
    assert.ok(approveBody.run.results.answer.answer.includes('32.42'));
    console.log('PASS: Human approval gate resume & completion verified');

    // 8. List & get workflows
    const listRes = await fetch(`${apiBase}/api/agents/workflows`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const listBody = await listRes.json();
    assert.equal(listRes.status, 200);
    assert.ok(listBody.count >= 4);

    const getRes = await fetch(`${apiBase}/api/agents/workflows/${run1Body.workflowId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const getBody = await getRes.json();
    assert.equal(getRes.status, 200);
    assert.equal(getBody.workflow.workflowId, run1Body.workflowId);
    console.log('PASS: GET /api/agents/workflows and GET /api/agents/workflows/:workflowId verified');

    console.log('\nAll Phase 8 multi-agent workflow tests passed!');
  } finally {
    if (userId) {
      await AgentWorkflowRun.deleteMany({ user: userId }).catch(() => {});
    }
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
    await new Promise((resolve) => siteServer.close(resolve));
  }
};

runTests().catch(async (error) => {
  console.error('Phase 8 test failed:', error);
  await mongoose.connection.close().catch(() => {});
  process.exit(1);
});
