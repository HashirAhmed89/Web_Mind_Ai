const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const dotenv = require('dotenv');
const mongoose = require('mongoose');

process.env.NODE_ENV = 'test';
process.env.ALLOW_LOCAL_TEST_URLS = 'true';
process.env.DISABLE_AUTO_PROCESS = 'true';
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const app = require('../src/app');
const connectDB = require('../src/config/db');
const User = require('../src/models/User');
const Website = require('../src/models/Website');
const ExtractedPage = require('../src/models/ExtractedPage');
const TextChunk = require('../src/models/TextChunk');
const StructuredRecord = require('../src/models/StructuredRecord');
const AgentWorkflowRun = require('../src/models/AgentWorkflowRun');
const WorkflowCheckpoint = require('../src/models/WorkflowCheckpoint');

const createMultiPageGeographySite = () =>
  http.createServer((req, res) => {
    if (req.url === '/' || req.url === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html>
  <head><title>NorthStar Travel & Geography Guide</title></head>
  <body>
    <nav><a href="/services.html">Services and Hours</a></nav>
    <main>
      <h1>Canada Country Profile</h1>
      <p>Ottawa is the capital of Canada and is located in Ontario along the Ottawa River.</p>
      <p>Toronto is the largest city in Canada by population, while Vancouver is a major Pacific port.</p>
      <p>Canada has two official languages: English and French.</p>
    </main>
  </body>
</html>`);
      return;
    }
    if (req.url === '/services.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html>
  <head><title>Services and Hours | NorthStar Travel</title></head>
  <body>
    <main>
      <h1>Travel Advisory Services</h1>
      <p>Our travel advisory desk operates Monday through Friday from 9:00 AM to 5:00 PM EST.</p>
      <p>Visa consultation fee is $75.00 per traveler.</p>
    </main>
  </body>
</html>`);
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

const createSecondSite = () =>
  http.createServer((req, res) => {
    if (req.url === '/' || req.url === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html>
  <head><title>SolarGrid Energy Portal</title></head>
  <body>
    <main>
      <h1>SolarGrid Home Batteries</h1>
      <p>The SolarGrid Pro 10kWh battery costs $4,200.00 and includes a 10-year warranty.</p>
    </main>
  </body>
</html>`);
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

const parseSseStream = async (response) => {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const events = [];

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n\n');
    buffer = parts.pop() || '';
    for (const part of parts) {
      const line = part.split('\n').find((l) => l.startsWith('data: '));
      if (line) {
        events.push(JSON.parse(line.slice(6)));
      }
    }
  }
  return events;
};

const run = async () => {
  await connectDB();

  const apiServer = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const site1Server = await new Promise((resolve) => {
    const srv = createMultiPageGeographySite();
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const site2Server = await new Promise((resolve) => {
    const srv = createSecondSite();
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });

  const apiBase = `http://127.0.0.1:${apiServer.address().port}`;
  const site1Url = `http://127.0.0.1:${site1Server.address().port}/`;
  const site2Url = `http://127.0.0.1:${site2Server.address().port}/`;

  const ts = Date.now();
  const user1Email = `ccp_e2e_u1_${ts}@example.com`;
  const user2Email = `ccp_e2e_u2_${ts}@example.com`;
  let user1Id = null;
  let user2Id = null;
  let site1Id = null;
  let site2Id = null;
  const workflowIds = [];

  try {
    // Register User 1 and User 2
    const r1 = await fetch(`${apiBase}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'CCP User 1', email: user1Email, password: 'Password123!' }),
    });
    assert.equal(r1.status, 201);
    const u1Data = await r1.json();
    const token1 = u1Data.token;
    user1Id = u1Data.user._id || u1Data.user.id;
    const h1 = { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` };

    const r2 = await fetch(`${apiBase}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'CCP User 2', email: user2Email, password: 'Password123!' }),
    });
    assert.equal(r2.status, 201);
    const u2Data = await r2.json();
    const token2 = u2Data.token;
    user2Id = u2Data.user._id || u2Data.user.id;
    const h2 = { 'Content-Type': 'application/json', Authorization: `Bearer ${token2}` };

    // 1. Verify /api/llm/status defaults to ollama / webmind-qwen-finetuned
    const llmRes = await fetch(`${apiBase}/api/llm/status`, { headers: h1 });
    assert.equal(llmRes.status, 200);
    const llmBody = await llmRes.json();
    assert.equal(llmBody.llm.provider, 'ollama');
    assert.ok(llmBody.llm.model.includes('webmind-qwen-finetuned'));
    assert.equal(llmBody.llm.providers.ollama.configured, true);
    assert.equal(llmBody.llm.providers.gemini.configured, true);
    console.log('PASS [1]: Default LLM is Ollama (webmind-qwen-finetuned) with Gemini fallback ready');

    // 2. Submit & process Website 1 via LangGraph
    const s1Res = await fetch(`${apiBase}/api/websites`, {
      method: 'POST',
      headers: h1,
      body: JSON.stringify({ url: site1Url, title: 'NorthStar Travel & Geography Guide' }),
    });
    assert.equal(s1Res.status, 201);
    site1Id = (await s1Res.json()).website._id;

    const procRes = await fetch(`${apiBase}/api/agents/workflows/run`, {
      method: 'POST',
      headers: h1,
      body: JSON.stringify({ websiteId: site1Id, options: { maxPages: 5 } }),
    });
    assert.equal(procRes.status, 200);
    const procBody = await procRes.json();
    assert.equal(procBody.status, 'completed');
    workflowIds.push(procBody.workflowId);
    assert.ok(procBody.run.results.extraction.pagesCount >= 2, 'Should extract both pages');
    assert.ok(procBody.run.results.embedding.completedTotal >= 2, 'Should embed chunks');
    console.log(
      `PASS [2]: Website 1 processed via LangGraph (pages=${procBody.run.results.extraction.pagesCount}, embedded=${procBody.run.results.embedding.completedTotal})`
    );

    // 3. Test "What is the capital of Canada?" via SSE /api/agents/workflows/stream
    const sseRes = await fetch(`${apiBase}/api/agents/workflows/stream`, {
      method: 'POST',
      headers: h1,
      body: JSON.stringify({ websiteId: site1Id, question: 'What is the capital of Canada?' }),
    });
    assert.equal(sseRes.status, 200);
    const sseEvents = await parseSseStream(sseRes);
    const completedEvt = sseEvents.find((e) => e.type === 'workflow_completed');
    assert.ok(completedEvt, 'SSE should emit workflow_completed');
    assert.ok(sseEvents.some((e) => e.type === 'agent_update' && e.agent === 'retrieval_agent'));
    assert.ok(sseEvents.some((e) => e.type === 'agent_update' && e.agent === 'answer_agent'));
    workflowIds.push(completedEvt.workflowId);

    const canadaAns = completedEvt.run.results.answer;
    assert.equal(canadaAns.provider, 'ollama');
    assert.ok(canadaAns.model.includes('webmind-qwen-finetuned'));
    assert.ok(canadaAns.answer.toLowerCase().includes('ottawa'), `Expected Ottawa in answer, got: ${canadaAns.answer}`);
    console.log(`PASS [3]: SSE stream answered "What is the capital of Canada?" -> "${canadaAns.answer}" (${canadaAns.provider}/${canadaAns.model})`);

    // 4. Multi-piece website info question
    const multiRes = await fetch(`${apiBase}/api/websites/${site1Id}/ask`, {
      method: 'POST',
      headers: h1,
      body: JSON.stringify({
        question: 'What are the two official languages of Canada and what is the visa consultation fee?',
      }),
    });
    assert.equal(multiRes.status, 200);
    const multiBody = await multiRes.json();
    assert.ok(multiBody.workflowId, '/ask MUST return workflowId (proving mandatory LangGraph)');
    assert.ok(Array.isArray(multiBody.workflow?.completedSteps));
    assert.ok(multiBody.workflow.completedSteps.includes('question_agent'));
    assert.ok(multiBody.workflow.completedSteps.includes('retrieval_agent'));
    assert.ok(multiBody.workflow.completedSteps.includes('answer_agent'));
    assert.ok(multiBody.workflow.completedSteps.includes('evaluation_agent'));
    workflowIds.push(multiBody.workflowId);
    assert.equal(multiBody.provider, 'ollama');
    assert.ok(
      (multiBody.answer.toLowerCase().includes('english') || multiBody.answer.toLowerCase().includes('french')) &&
        multiBody.answer.includes('75'),
      `Expected both English/French and $75.00 in multi-piece answer, got: ${multiBody.answer}`
    );
    console.log(`PASS [4]: Multi-piece question via /ask ran full LangGraph (${multiBody.workflowId}): "${multiBody.answer.slice(0, 140)}..."`);

    // 5. Unsupported question on Website 1 -> must refuse cleanly
    const unsupRes = await fetch(`${apiBase}/api/websites/${site1Id}/ask`, {
      method: 'POST',
      headers: h1,
      body: JSON.stringify({ question: 'What is the CEO phone number and home address?' }),
    });
    assert.equal(unsupRes.status, 200);
    const unsupBody = await unsupRes.json();
    workflowIds.push(unsupBody.workflowId);
    assert.ok(
      unsupBody.answer.toLowerCase().includes("couldn't find") ||
        unsupBody.answer.toLowerCase().includes('could not find'),
      `Expected refusal for unsupported question, got: ${unsupBody.answer}`
    );
    console.log(`PASS [5]: Unsupported question cleanly refused: "${unsupBody.answer}"`);

    // 6. Unrelated general-knowledge question -> must go through retrieval, retry, and refuse
    const genRes = await fetch(`${apiBase}/api/agents/workflows/run`, {
      method: 'POST',
      headers: h1,
      body: JSON.stringify({ websiteId: site1Id, question: 'Who won the 1998 FIFA World Cup?' }),
    });
    assert.equal(genRes.status, 200);
    const genBody = await genRes.json();
    workflowIds.push(genBody.workflowId);
    assert.ok(genBody.run.completedSteps.includes('retrieval_agent'), 'General question must still check retrieval_agent');
    assert.equal(genBody.run.results.retrievalValidation.attempt, 2, 'Should retry retrieval when evidence insufficient');
    assert.ok(
      genBody.run.results.answer.answer.toLowerCase().includes("couldn't find") ||
        genBody.run.results.answer.answer.toLowerCase().includes('could not find'),
      `Expected refusal for unrelated general knowledge, got: ${genBody.run.results.answer.answer}`
    );
    console.log(`PASS [6]: Unrelated general question checked retrieval (attempts=${genBody.run.results.retrievalValidation.attempt}) & refused cleanly`);

    // 7. Gemini configurable fallback test in same conversation
    const gemRes = await fetch(`${apiBase}/api/websites/${site1Id}/ask`, {
      method: 'POST',
      headers: h1,
      body: JSON.stringify({
        question: 'What are the travel advisory desk operating hours?',
        provider: 'gemini',
      }),
    });
    assert.equal(gemRes.status, 200);
    const gemBody = await gemRes.json();
    workflowIds.push(gemBody.workflowId);
    assert.equal(gemBody.provider, 'gemini');
    assert.ok(gemBody.answer.toLowerCase().includes('9:00') || gemBody.answer.toLowerCase().includes('monday'));
    console.log(`PASS [7]: Configurable Gemini fallback worked (${gemBody.provider}/${gemBody.model}): "${gemBody.answer.slice(0, 120)}"`);

    // 8. Isolation check: User 2 cannot query User 1's website, and Website 2 does not leak Website 1 data
    const forbidRes = await fetch(`${apiBase}/api/websites/${site1Id}/ask`, {
      method: 'POST',
      headers: h2,
      body: JSON.stringify({ question: 'What is the capital of Canada?' }),
    });
    assert.equal(forbidRes.status, 403);

    const s2Res = await fetch(`${apiBase}/api/websites`, {
      method: 'POST',
      headers: h2,
      body: JSON.stringify({ url: site2Url, title: 'SolarGrid Energy Portal' }),
    });
    assert.equal(s2Res.status, 201);
    site2Id = (await s2Res.json()).website._id;

    const p2Res = await fetch(`${apiBase}/api/agents/workflows/run`, {
      method: 'POST',
      headers: h2,
      body: JSON.stringify({ websiteId: site2Id, options: { maxPages: 2 } }),
    });
    assert.equal(p2Res.status, 200);
    workflowIds.push((await p2Res.json()).workflowId);

    const isoRes = await fetch(`${apiBase}/api/websites/${site2Id}/ask`, {
      method: 'POST',
      headers: h2,
      body: JSON.stringify({ question: 'What is the capital of Canada?' }),
    });
    assert.equal(isoRes.status, 200);
    const isoBody = await isoRes.json();
    workflowIds.push(isoBody.workflowId);
    assert.ok(!isoBody.answer.toLowerCase().includes('ottawa'), 'Website 2 must NOT leak Website 1 data');
    console.log('PASS [8]: Cross-user & cross-website isolation verified');

    // 9. Workflow history persisted in MongoDB
    const histRes = await fetch(`${apiBase}/api/agents/workflows`, { headers: h1 });
    assert.equal(histRes.status, 200);
    const histBody = await histRes.json();
    assert.ok(histBody.count >= 5);
    console.log(`PASS [9]: Workflow history persisted in MongoDB (count=${histBody.count})`);

    // 10. Verify frontend production build output exists
    const distIndex = path.resolve(__dirname, '../../frontend/dist/index.html');
    assert.ok(fs.existsSync(distIndex), 'frontend/dist/index.html must exist after production build');
    console.log('PASS [10]: Frontend production build (dist/index.html) verified');

    console.log('\nALL CCP END-TO-END TESTS PASSED!');
  } finally {
    // Cleanup ONLY test records created by this script
    if (workflowIds.length > 0) {
      await AgentWorkflowRun.deleteMany({ workflowId: { $in: workflowIds } });
      await WorkflowCheckpoint.deleteMany({ threadId: { $in: workflowIds } });
    }
    const siteIds = [site1Id, site2Id].filter(Boolean);
    if (siteIds.length > 0) {
      await ExtractedPage.deleteMany({ website: { $in: siteIds } });
      await TextChunk.deleteMany({ website: { $in: siteIds } });
      await StructuredRecord.deleteMany({ website: { $in: siteIds } });
      await Website.deleteMany({ _id: { $in: siteIds } });
    }
    const userIds = [user1Id, user2Id].filter(Boolean);
    if (userIds.length > 0) {
      await User.deleteMany({ _id: { $in: userIds } });
    }
    await mongoose.disconnect();
    apiServer.close();
    site1Server.close();
    site2Server.close();
  }
};

run().catch((err) => {
  console.error('CCP E2E test failed:', err);
  process.exit(1);
});
