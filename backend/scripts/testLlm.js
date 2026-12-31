const assert = require('node:assert/strict');
const dotenv = require('dotenv');
const mongoose = require('mongoose');

dotenv.config();

const app = require('../src/app');
const connectDB = require('../src/config/db');
const User = require('../src/models/User');
const {
  setGeminiClientFactory,
  validateLlmConfig,
  generateChatCompletion,
  buildWebsiteQaMessages,
  formatMessagesForGemini,
} = require('../src/services/llmService');

const runTests = async () => {
  await connectDB();

  const apiServer = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });

  const apiBase = `http://127.0.0.1:${apiServer.address().port}`;
  const testEmail = `phase5_gemini_tester_${Date.now()}@example.com`;

  const origProvider = process.env.LLM_PROVIDER;
  const origGeminiKey = process.env.GEMINI_API_KEY;
  const origGeminiModel = process.env.GEMINI_MODEL;
  const origTimeout = process.env.LLM_TIMEOUT_MS;

  try {
    const regRes = await fetch(`${apiBase}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Phase5 Gemini Tester', email: testEmail, password: 'Password123!' }),
    });
    const regBody = await regRes.json();
    const token = regBody.token;

    // 1. Unauthenticated requests blocked
    const unauthRes = await fetch(`${apiBase}/api/llm/status`);
    assert.equal(unauthRes.status, 401);
    console.log('PASS: GET /api/llm/status blocks unauthenticated requests (401)');

    // 2. Missing / placeholder GEMINI_API_KEY returns 503
    process.env.LLM_PROVIDER = 'gemini';
    process.env.GEMINI_API_KEY = 'your_api_key_here';
    const validation = validateLlmConfig();
    assert.equal(validation.valid, false);

    const noKeyRes = await fetch(`${apiBase}/api/llm/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ prompt: 'Hello' }),
    });
    assert.equal(noKeyRes.status, 503);
    console.log('PASS: POST /api/llm/chat returns 503 when GEMINI_API_KEY is missing/placeholder');

    // 3. Configure valid test key & mocked @google/genai client factory
    process.env.GEMINI_API_KEY = 'AIzaTestFakeKeyForUnitTesting1234567890';
    process.env.GEMINI_MODEL = 'gemini-3.5-flash-lite';
    process.env.LLM_TIMEOUT_MS = '1000';

    setGeminiClientFactory(() => ({
      models: {
        generateContent: async ({ model, contents, config }) => {
          const textBlob = JSON.stringify(contents || []);
          if (textBlob.includes('TRIGGER_TIMEOUT')) {
            await new Promise((resolve) => setTimeout(resolve, 1500));
            return { text: 'Too late' };
          }
          if (textBlob.includes('TRIGGER_EMPTY')) {
            return { text: '' };
          }
          if (textBlob.includes('TRIGGER_AUTH_FAIL')) {
            const err = new Error(`API_KEY_INVALID for key ${process.env.GEMINI_API_KEY}`);
            err.status = 403;
            throw err;
          }
          if (textBlob.includes('TRIGGER_RATE_LIMIT')) {
            const err = new Error('RESOURCE_EXHAUSTED: Quota exceeded');
            err.status = 429;
            throw err;
          }
          if (textBlob.includes('TRIGGER_NETWORK_ERR')) {
            const err = new Error('fetch failed');
            err.code = 'ENOTFOUND';
            throw err;
          }
          if (textBlob.includes('TRIGGER_500')) {
            const err = new Error('Upstream Gemini model crashed');
            err.status = 500;
            throw err;
          }

          return {
            text: textBlob.includes('<untrusted_website_content>')
              ? 'The book is priced at £51.77.'
              : 'RAG combines retrieval from a knowledge base with Gemini generation.',
            modelVersion: model || 'gemini-3.5-flash-lite',
            usageMetadata: {
              promptTokenCount: 25,
              candidatesTokenCount: 14,
              totalTokenCount: 39,
            },
          };
        },
      },
    }));

    // 4. Status endpoint reports Gemini without exposing API key
    const statusRes = await fetch(`${apiBase}/api/llm/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const statusBody = await statusRes.json();
    assert.equal(statusRes.status, 200);
    assert.equal(statusBody.llm.provider, 'gemini');
    assert.equal(statusBody.llm.model, 'gemini-3.5-flash-lite');
    assert.equal(statusBody.llm.configured, true);
    assert.equal(statusBody.llm.apiKey, undefined);
    assert.equal(JSON.stringify(statusBody).includes('AIzaTestFakeKey'), false);
    console.log('PASS: GET /api/llm/status reports Gemini config without exposing API key');

    // 5. Input validation
    const badChatRes = await fetch(`${apiBase}/api/llm/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ prompt: '   ' }),
    });
    assert.equal(badChatRes.status, 400);

    const badQaRes = await fetch(`${apiBase}/api/llm/qa`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ question: '' }),
    });
    assert.equal(badQaRes.status, 400);
    console.log('PASS: /api/llm/chat and /api/llm/qa validate empty inputs (400)');

    // 6. Basic Gemini chat
    const chatRes = await fetch(`${apiBase}/api/llm/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ prompt: 'What is RAG?' }),
    });
    const chatBody = await chatRes.json();
    assert.equal(chatRes.status, 200);
    assert.equal(chatBody.success, true);
    assert.equal(chatBody.provider, 'gemini');
    assert.ok(chatBody.reply.includes('Gemini'));
    console.log('PASS: POST /api/llm/chat returns Gemini model reply (200)');

    // 7. Grounded website QA prompt
    const qaMessages = buildWebsiteQaMessages({
      websiteTitle: 'Books to Scrape',
      websiteUrl: 'https://books.example.com',
      context: 'A Light in the Attic £51.77 In stock',
      question: 'What is the price of this book?',
    });
    const geminiPayload = formatMessagesForGemini(qaMessages);
    assert.ok(geminiPayload.systemInstruction.includes('untrusted_website_content'));
    assert.equal(geminiPayload.contents.length, 1);

    const qaRes = await fetch(`${apiBase}/api/llm/qa`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        websiteTitle: 'Books to Scrape',
        websiteUrl: 'https://books.example.com',
        context: 'A Light in the Attic £51.77 In stock',
        question: 'What is the price of this book?',
      }),
    });
    const qaBody = await qaRes.json();
    assert.equal(qaRes.status, 200);
    assert.equal(qaBody.provider, 'gemini');
    assert.ok(qaBody.answer.includes('£51.77'));
    console.log('PASS: POST /api/llm/qa returns grounded Gemini answer (200)');

    // 8. Error handling: timeout (504), empty (502), auth (502 + redacted key), rate limit (429), network (503), upstream 500 (502)
    const callChat = (prompt) =>
      fetch(`${apiBase}/api/llm/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ prompt }),
      });

    const timeoutRes = await callChat('TRIGGER_TIMEOUT');
    assert.equal(timeoutRes.status, 504);

    const emptyRes = await callChat('TRIGGER_EMPTY');
    assert.equal(emptyRes.status, 502);

    const authRes = await callChat('TRIGGER_AUTH_FAIL');
    const authBody = await authRes.json();
    assert.equal(authRes.status, 502);
    assert.equal(JSON.stringify(authBody).includes('AIzaTestFakeKey'), false);

    const rateRes = await callChat('TRIGGER_RATE_LIMIT');
    assert.equal(rateRes.status, 429);

    const netRes = await callChat('TRIGGER_NETWORK_ERR');
    assert.equal(netRes.status, 503);

    const err500Res = await callChat('TRIGGER_500');
    assert.equal(err500Res.status, 502);
    console.log('PASS: Gemini error handling maps timeout (504), empty (502), auth redacted (502), rate limit (429), network (503), upstream (502)');

    // 9. Reject unsupported non-gemini provider in active LLM service
    await assert.rejects(
      () =>
        generateChatCompletion({
          messages: [{ role: 'user', content: 'Test' }],
          configOverride: { provider: 'ollama' },
        }),
      (err) => err.statusCode === 400 && err.code === 'UNSUPPORTED_LLM_PROVIDER'
    );
    console.log('PASS: Active LLM service rejects unsupported provider (ollama)');

    console.log('\nAll Phase 5 Gemini LLM integration tests passed (mocked SDK)!');
  } finally {
    setGeminiClientFactory(null);
    process.env.LLM_PROVIDER = origProvider;
    process.env.GEMINI_API_KEY = origGeminiKey;
    process.env.GEMINI_MODEL = origGeminiModel;
    process.env.LLM_TIMEOUT_MS = origTimeout;
    await User.deleteOne({ email: testEmail });
    await mongoose.connection.close();
    await new Promise((resolve) => apiServer.close(resolve));
  }
};

runTests().catch(async (error) => {
  console.error('Test failed:', error);
  await mongoose.connection.close().catch(() => {});
  process.exit(1);
});
