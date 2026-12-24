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

const createMockTargetSite = () =>
  http.createServer((req, res) => {
    if (req.url === '/' || req.url === '') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
        <html>
          <head>
            <title>Mock Site Home</title>
            <style>body { color: red; } .secret-css { display: none; }</style>
          </head>
          <body>
            <nav><a href="/about">About</a> <a href="/about/">About Dup</a> <a href="/docs">Docs</a> <a href="https://external.example.org/away">External</a></nav>
            <h1>Welcome to WebMind Mock</h1>
            <h2>Core Features</h2>
            <p>WebMind extracts meaningful content from websites cleanly.</p>
            <script>console.log("SCRIPT_SHOULD_NOT_APPEAR");</script>
            <footer>Footer Noise</footer>
          </body>
        </html>`);
      return;
    }

    if (req.url === '/about' || req.url === '/about/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
        <html>
          <head><title>About Mock Site</title></head>
          <body>
            <a href="/">Back Home</a>
            <h1>About Us</h1>
            <p>This is the about page with detailed information.</p>
          </body>
        </html>`);
      return;
    }

    if (req.url === '/docs') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
        <html>
          <head><title>Docs Mock Site</title></head>
          <body>
            <h1>Documentation</h1>
            <p>Read our API documentation and guides here.</p>
          </body>
        </html>`);
      return;
    }

    if (req.url === '/spa') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
        <html>
          <head><title>SPA App</title></head>
          <body>
            <div id="root"></div>
            <script>
              document.getElementById('root').innerHTML =
                '<h1>JavaScript Rendered Heading</h1><p>This paragraph was rendered dynamically by client-side JavaScript.</p>';
            </script>
          </body>
        </html>`);
      return;
    }

    if (req.url === '/slow') {
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><body><p>Too late</p></body></html>');
      }, 3500);
      return;
    }

    if (req.url === '/error500') {
      res.writeHead(500, { 'Content-Type': 'text/html' });
      res.end('<html><body><h1>Internal Server Error</h1></body></html>');
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/html' });
    res.end('<html><body><h1>Not Found</h1></body></html>');
  });

const runTests = async () => {
  await connectDB();

  const apiServer = await new Promise((resolve) => {
    const srv = app.listen(0, () => resolve(srv));
  });
  const mockSite = await new Promise((resolve) => {
    const srv = createMockTargetSite();
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });

  const apiBase = `http://127.0.0.1:${apiServer.address().port}`;
  const targetBase = `http://localhost:${mockSite.address().port}`;
  const testEmail = `phase3_tester_${Date.now()}@example.com`;
  let userId;

  try {
    // Register user
    const regRes = await fetch(`${apiBase}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Phase3 Tester', email: testEmail, password: 'Password123!' }),
    });
    const regBody = await regRes.json();
    assert.equal(regRes.status, 201);
    const token = regBody.token;
    userId = regBody.user.id;

    // 1. Submit static multi-page website
    const subRes = await fetch(`${apiBase}/api/websites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ url: `${targetBase}/` }),
    });
    const subBody = await subRes.json();
    assert.equal(subRes.status, 201);
    const siteId = subBody.website._id;

    // Trigger extraction (multi-page)
    const extRes = await fetch(`${apiBase}/api/websites/${siteId}/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ maxPages: 5 }),
    });
    const extBody = await extRes.json();
    assert.equal(extRes.status, 200);
    assert.equal(extBody.success, true);
    assert.equal(extBody.website.status, 'completed');
    assert.equal(extBody.pagesCount, 3); // '/', '/about', '/docs' (deduplicated '/about/' and ignored external)

    const rootPage = extBody.pages.find((p) => p.url.endsWith('/'));
    assert.ok(rootPage);
    assert.equal(rootPage.title, 'Mock Site Home');
    assert.ok(rootPage.headings.some((h) => h.text === 'Welcome to WebMind Mock'));
    assert.ok(rootPage.paragraphs.some((p) => p.includes('WebMind extracts meaningful content')));
    assert.equal(rootPage.rawText.includes('SCRIPT_SHOULD_NOT_APPEAR'), false);
    assert.equal(rootPage.rawText.includes('secret-css'), false);
    assert.equal(rootPage.rawText.includes('Footer Noise'), false);
    console.log('PASS: Multi-page static extraction, script/style removal, and duplicate-link prevention');

    // 2. Retrieve stored content via GET /api/websites/:id/content
    const getRes = await fetch(`${apiBase}/api/websites/${siteId}/content`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const getBody = await getRes.json();
    assert.equal(getRes.status, 200);
    assert.equal(getBody.pagesCount, 3);
    console.log('PASS: GET /api/websites/:id/content returns saved MongoDB pages');

    // 3. JavaScript-rendered SPA fallback test
    const spaSubRes = await fetch(`${apiBase}/api/websites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ url: `${targetBase}/spa` }),
    });
    const spaSubBody = await spaSubRes.json();
    assert.equal(spaSubRes.status, 201);

    const spaExtRes = await fetch(`${apiBase}/api/websites/${spaSubBody.website._id}/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ maxPages: 1, useJsFallback: true }),
    });
    const spaExtBody = await spaExtRes.json();
    assert.equal(spaExtRes.status, 200);
    assert.equal(spaExtBody.pages[0].renderMethod, 'playwright');
    assert.ok(spaExtBody.pages[0].rawText.includes('JavaScript Rendered Heading'));
    assert.ok(spaExtBody.pages[0].rawText.includes('rendered dynamically by client-side JavaScript'));
    console.log('PASS: JavaScript-rendered SPA fallback via Playwright works');

    // 4. Timeout handling test
    const slowSubRes = await fetch(`${apiBase}/api/websites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ url: `${targetBase}/slow` }),
    });
    const slowSubBody = await slowSubRes.json();
    assert.equal(slowSubRes.status, 201);

    const slowExtRes = await fetch(`${apiBase}/api/websites/${slowSubBody.website._id}/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ maxPages: 1, timeoutMs: 2000 }),
    });
    const slowExtBody = await slowExtRes.json();
    assert.equal(slowExtRes.status, 504);
    assert.equal(slowExtBody.website.status, 'failed');
    console.log('PASS: Timeout handling marks website as failed and returns 504');

    // 5. HTTP 500 error handling test
    const errSubRes = await fetch(`${apiBase}/api/websites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ url: `${targetBase}/error500` }),
    });
    const errSubBody = await errSubRes.json();
    assert.equal(errSubRes.status, 201);

    const errExtRes = await fetch(`${apiBase}/api/websites/${errSubBody.website._id}/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ maxPages: 1 }),
    });
    const errExtBody = await errExtRes.json();
    assert.equal(errExtRes.status, 502);
    assert.equal(errExtBody.website.status, 'failed');
    console.log('PASS: HTTP error handling marks website as failed and returns 502');

    // 6. Deleting website cleans up ExtractedPage documents
    const delRes = await fetch(`${apiBase}/api/websites/${siteId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(delRes.status, 200);
    const remainingPages = await ExtractedPage.countDocuments({ website: siteId });
    assert.equal(remainingPages, 0);
    console.log('PASS: Deleting website removes associated ExtractedPage records');

    console.log('\nAll Phase 3 content extraction tests passed!');
  } finally {
    if (userId) {
      await ExtractedPage.deleteMany({ user: userId });
      await Website.deleteMany({ user: userId });
    }
    await User.deleteOne({ email: testEmail });
    await mongoose.connection.close();
    await new Promise((resolve) => apiServer.close(resolve));
    await new Promise((resolve) => mockSite.close(resolve));
  }
};

runTests().catch(async (error) => {
  console.error('Test failed:', error);
  await mongoose.connection.close().catch(() => {});
  process.exit(1);
});
