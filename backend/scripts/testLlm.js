const assert = require('node:assert/strict');
const http = require('node:http');
const dotenv = require('dotenv');
const mongoose = require('mongoose');

dotenv.config();

const app = require('../src/app');
const connectDB = require('../src/config/db');
const User = require('../src/models/User');
const { generateChatCompletion } = require('../src/services/llmService');

const createMockLlmServer = () =>
  http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const parsed = body ? JSON.parse(body) : {};

      if (req.url === '/v1/chat/completions' && req.method === 'POST') {
        const userMsg = parsed.messages?.[parsed.messages.length - 1]?.content || '';
        if (userMsg.includes('TRIGGER_TIMEOUT')) {
          setTimeout(() => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ choices: [{ message: { content: 'Too late' } }] }));
          }, 800);
          return;
        }
        if (userMsg.includes('TRIGGER_EMPTY')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ choices: [] }));
          return;
        }
        if (userMsg.includes('TRIGGER_500')) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Upstream model crashed' } }));
          return;
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: parsed.model || 'Qwen/Qwen2.5-3B-Instruct',
            choices: [
              {
                message: {
                  content: userMsg.includes('Website Context:')
                    ? 'WebMind AI uses 800-character chunks and Qwen 2.5 3B Instruct.'
                    : 'RAG combines retrieval from a knowledge base with LLM generation.',
                },
              },
            ],
            usage: { prompt_tokens: 25, completion_tokens: 14, total_tokens: 39 },
          })
        );
        return;
      }

      if (req.url === '/api/chat' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: parsed.model || 'qwen2.5:3b',
            message: { role: 'assistant', content: 'Ollama response OK.' },
            prompt_eval_count: 10,
            eval_count: 5,
          })
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });
  });

const runTests = async () => {
  await connectDB();

  const apiServer = await new Promise((resolve) => {
    const srv = app.listen(0, () => resolve(srv));
  });
  const mockLlmServer = await new Promise((resolve) => {
    const srv = createMockLlmServer();
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });

  const apiBase = `http://127.0.0.1:${apiServer.address().port}`;
  const mockLlmBase = `http://127.0.0.1:${mockLlmServer.address().port}`;
  const testEmail = `phase5_tester_${Date.now()}@example.com`;

  const origProvider = process.env.LLM_PROVIDER;
  const origBaseUrl = process.env.LLM_BASE_URL;
  const origApiKey = process.env.LLM_API_KEY;
  const origTimeout = process.env.LLM_TIMEOUT_MS;

  try {
    const regRes = await fetch(`${apiBase}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Phase5 Tester', email: testEmail, password: 'Password123!' }),
    });
    const regBody = await regRes.json();
    const token = regBody.token;

    // 1. Unauthenticated requests blocked
    const unauthRes = await fetch(`${apiBase}/api/llm/status`);
    assert.equal(unauthRes.status, 401);
    console.log('PASS: GET /api/llm/status blocks unauthenticated requests (401)');

    // 2. Missing API key returns 503
    process.env.LLM_PROVIDER = 'openai_compatible';
    process.env.LLM_API_KEY = '';
    const noKeyRes = await fetch(`${apiBase}/api/llm/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ prompt: 'Hello' }),
    });
    assert.equal(noKeyRes.status, 503);
    console.log('PASS: POST /api/llm/chat returns 503 when LLM_API_KEY is not configured');

    // Configure mock OpenAI-compatible server
    process.env.LLM_BASE_URL = `${mockLlmBase}/v1`;
    process.env.LLM_API_KEY = 'test-secret-key';
    process.env.LLM_TIMEOUT_MS = '300';

    // 3. Status endpoint does not expose API key
    const statusRes = await fetch(`${apiBase}/api/llm/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const statusBody = await statusRes.json();
    assert.equal(statusRes.status, 200);
    assert.equal(statusBody.llm.configured, true);
    assert.equal(statusBody.llm.apiKey, undefined);
    console.log('PASS: GET /api/llm/status reports configuration without exposing API key');

    // 4. Input validation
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

    // 5. Basic LLM chat
    const chatRes = await fetch(`${apiBase}/api/llm/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ prompt: 'What is RAG?' }),
    });
    const chatBody = await chatRes.json();
    assert.equal(chatRes.status, 200);
    assert.equal(chatBody.success, true);
    assert.ok(chatBody.reply.includes('RAG'));
    console.log('PASS: POST /api/llm/chat returns model reply (200)');

    // 6. Grounded website QA prompt
    const qaRes = await fetch(`${apiBase}/api/llm/qa`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        websiteTitle: 'WebMind Docs',
        websiteUrl: 'https://docs.example.com',
        context: 'WebMind AI uses 800-character chunks and Qwen 2.5 3B Instruct.',
        question: 'What model does WebMind AI use?',
      }),
    });
    const qaBody = await qaRes.json();
    assert.equal(qaRes.status, 200);
    assert.ok(qaBody.answer.includes('Qwen 2.5 3B Instruct'));
    console.log('PASS: POST /api/llm/qa returns grounded answer (200)');

    // 7. Error handling: timeout (504), empty response (502), upstream 500 (502)
    const timeoutRes = await fetch(`${apiBase}/api/llm/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ prompt: 'TRIGGER_TIMEOUT' }),
    });
    assert.equal(timeoutRes.status, 504);

    const emptyRes = await fetch(`${apiBase}/api/llm/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ prompt: 'TRIGGER_EMPTY' }),
    });
    assert.equal(emptyRes.status, 502);

    const err500Res = await fetch(`${apiBase}/api/llm/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ prompt: 'TRIGGER_500' }),
    });
    assert.equal(err500Res.status, 502);
    console.log('PASS: LLM error handling maps timeout (504), malformed/empty (502), and upstream error (502)');

    // 8. Ollama provider integration
    const ollamaRes = await generateChatCompletion({
      messages: [{ role: 'user', content: 'Hello Ollama' }],
      configOverride: {
        provider: 'ollama',
        ollamaBaseUrl: mockLlmBase,
        model: 'qwen2.5:3b',
        timeoutMs: 2000,
      },
    });
    assert.equal(ollamaRes.provider, 'ollama');
    assert.equal(ollamaRes.reply, 'Ollama response OK.');
    console.log('PASS: Ollama provider integration parses /api/chat responses');

    console.log('\nAll Phase 5 LLM integration tests passed!');
  } finally {
    process.env.LLM_PROVIDER = origProvider;
    process.env.LLM_BASE_URL = origBaseUrl;
    process.env.LLM_API_KEY = origApiKey;
    process.env.LLM_TIMEOUT_MS = origTimeout;
    await User.deleteOne({ email: testEmail });
    await mongoose.connection.close();
    await new Promise((resolve) => apiServer.close(resolve));
    await new Promise((resolve) => mockLlmServer.close(resolve));
  }
};

runTests().catch(async (error) => {
  console.error('Test failed:', error);
  await mongoose.connection.close().catch(() => {});
  process.exit(1);
});
