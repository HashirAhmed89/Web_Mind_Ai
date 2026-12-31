const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const dotenv = require('dotenv');
const mongoose = require('mongoose');

process.env.NODE_ENV = 'test';
process.env.ALLOW_LOCAL_TEST_URLS = 'true';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const connectDB = require('../src/config/db');
const User = require('../src/models/User');
const Website = require('../src/models/Website');
const ExtractedPage = require('../src/models/ExtractedPage');
const TextChunk = require('../src/models/TextChunk');
const StructuredRecord = require('../src/models/StructuredRecord');
const CrawlJob = require('../src/models/CrawlJob');
const { validateAndNormalizeUrl, isDangerousCrawlUrl } = require('../src/utils/urlValidator');
const { parseRobotsTxt, isUrlAllowedByRobots } = require('../src/services/crawlDiscoveryService');
const { extractWebsiteContent } = require('../src/services/extractionService');
const { processWebsiteContent } = require('../src/services/textProcessingService');
const { fuseAndRerankResults, executeStructuredRetrieval } = require('../src/services/embeddingService');
const { recoverInterruptedJobs } = require('../src/services/crawlJobService');
const { questionAgentNode } = require('../src/agents/questionAgent');
const { buildWebsiteQaMessages, generateChatCompletion } = require('../src/services/llmService');

const createMultiPageTestSite = () => {
  let port = 0;
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url, `http://127.0.0.1:${port}`);
    const pathname = reqUrl.pathname;

    if (pathname === '/robots.txt') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(
        [
          'User-agent: *',
          'Disallow: /admin/',
          'Allow: /admin/public',
          `Sitemap: http://127.0.0.1:${port}/sitemap.xml`,
        ].join('\n')
      );
      return;
    }

    if (pathname === '/sitemap.xml') {
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      res.end(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>http://127.0.0.1:${port}/products/laptop-pro</loc></url>
  <url><loc>http://127.0.0.1:${port}/blog/welcome-post</loc></url>
  <url><loc>http://127.0.0.1:${port}/docs/pricing-table</loc></url>
</urlset>`);
      return;
    }

    if (pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<!doctype html>
<html>
  <head><title>Acme Cloud Store</title><meta name="description" content="Acme Cloud Store offers developer laptops, guides, and cloud plans." /></head>
  <body>
    <header><nav>Repeated Nav</nav></header>
    <div class="cookie-banner">Accept cookies</div>
    <main>
      <h1>Welcome to Acme Cloud Store</h1>
      <p>We sell developer laptops, publish engineering blogs, and provide cloud documentation.</p>
      <a href="/catalog?page=1">Catalog</a>
      <a href="/catalog?page=1&utm_source=ads&fbclid=123">Duplicate Tracking Link</a>
      <a href="/logout">Logout Trap</a>
      <a href="/admin/secret">Blocked Admin</a>
      <a href="/policies/refund">Refund Policy</a>
      <a href="/broken-page">Broken 404 Page</a>
      <a href="https://external.example.org/out">External Link</a>
    </main>
    <footer>Repeated Footer</footer>
  </body>
</html>`);
      return;
    }

    if (pathname === '/catalog') {
      const page = reqUrl.searchParams.get('page') || '1';
      res.writeHead(200, { 'Content-Type': 'text/html' });
      if (page === '1') {
        res.end(`<!doctype html><html><head><title>Catalog Page 1</title><link rel="next" href="/catalog?page=2"/></head>
        <body><main><h1>Catalog Page 1</h1><p>Explore our hardware catalog.</p>
        <a href="/products/laptop-pro">Laptop Pro</a>
        <a href="/products/budget-pad">Budget Pad</a>
        <a href="/catalog?page=2">Next Page</a></main></body></html>`);
      } else {
        res.end(`<!doctype html><html><head><title>Catalog Page 2</title></head>
        <body><main><h1>Catalog Page 2</h1><p>More devices on page 2.</p>
        <a href="/products/workstation-x">Workstation X</a></main></body></html>`);
      }
      return;
    }

    if (pathname === '/products/laptop-pro') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<!doctype html><html><head><title>Laptop Pro</title>
        <script type="application/ld+json">${JSON.stringify({
          '@context': 'https://schema.org',
          '@type': 'Product',
          name: 'Acme Laptop Pro',
          description: '14-inch developer laptop with 32GB RAM.',
          category: 'Laptops',
          offers: { price: '1299.00', priceCurrency: 'USD', availability: 'https://schema.org/InStock' },
          aggregateRating: { ratingValue: 4.8 },
        })}</script></head>
        <body><main><h1>Acme Laptop Pro</h1><p>High-performance laptop for software engineers.</p></main></body></html>`);
      return;
    }

    if (pathname === '/products/budget-pad') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<!doctype html><html><head><title>Budget Pad</title>
        <script type="application/ld+json">${JSON.stringify({
          '@context': 'https://schema.org',
          '@type': 'Product',
          name: 'Acme Budget Pad',
          description: 'Affordable everyday tablet for reading and notes.',
          category: 'Tablets',
          offers: { price: '199.99', priceCurrency: 'USD', availability: 'https://schema.org/InStock' },
          aggregateRating: { ratingValue: 4.1 },
        })}</script></head>
        <body><main><h1>Acme Budget Pad</h1><p>Affordable tablet at $199.99.</p></main></body></html>`);
      return;
    }

    if (pathname === '/products/workstation-x') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<!doctype html><html><head><title>Workstation X</title>
        <script type="application/ld+json">${JSON.stringify({
          '@context': 'https://schema.org',
          '@type': 'Product',
          name: 'Acme Workstation X',
          description: 'Flagship desktop workstation with dual GPUs.',
          category: 'Workstations',
          offers: { price: '3499.00', priceCurrency: 'USD', availability: 'https://schema.org/InStock' },
          aggregateRating: { ratingValue: 4.9 },
        })}</script></head>
        <body><main><h1>Acme Workstation X</h1><p>Top-rated workstation for AI workloads.</p></main></body></html>`);
      return;
    }

    if (pathname === '/blog/welcome-post') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<!doctype html><html><head><title>Welcome Blog Post</title>
        <script type="application/ld+json">${JSON.stringify({
          '@context': 'https://schema.org',
          '@type': 'BlogPosting',
          headline: 'How We Built Acme Cloud',
          author: { name: 'Jane Developer' },
          datePublished: '2026-01-15',
          description: 'Engineering story behind Acme Cloud.',
        })}</script></head>
        <body><main><h1>How We Built Acme Cloud</h1><p>By Jane Developer. Published January 2026.</p></main></body></html>`);
      return;
    }

    if (pathname === '/docs/pricing-table') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<!doctype html><html><head><title>Pricing Documentation</title></head>
        <body><main><h1>Cloud Plans</h1>
        <table><caption>Plan Pricing</caption><thead><tr><th>Plan</th><th>Price</th></tr></thead>
        <tbody><tr><td>Starter</td><td>$9/mo</td></tr><tr><td>Team</td><td>$49/mo</td></tr></tbody></table>
        </main></body></html>`);
      return;
    }

    if (pathname === '/policies/refund') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<!doctype html><html><head><title>Refund Policy</title></head>
        <body><main><h1>Refund Policy</h1>
        <p>Customers may request a full refund within 30 days of purchase by contacting support.</p></main></body></html>`);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/html' });
    res.end('<html><body>Not Found</body></html>');
  });

  return {
    start: () =>
      new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
          port = server.address().port;
          resolve(`http://127.0.0.1:${port}/`);
        });
      }),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
};

const run = async () => {
  await connectDB();
  const siteServer = createMultiPageTestSite();
  const baseUrl = await siteServer.start();
  const testEmail = `upgrade_tester_${Date.now()}@example.com`;
  let userId = null;
  let websiteId = null;

  try {
    // 1. URL normalization & dangerous link filtering
    const normA = validateAndNormalizeUrl('https://example.com/shop?b=2&utm_source=x&fbclid=y&a=1#frag');
    const normB = validateAndNormalizeUrl('https://example.com/shop?a=1&b=2');
    assert.equal(normA.normalizedUrl, normB.normalizedUrl);
    assert.equal(isDangerousCrawlUrl('https://example.com/logout'), true);
    assert.equal(isDangerousCrawlUrl('https://example.com/products/laptop'), false);
    console.log('PASS: URL normalization strips tracking params, sorts query keys, and blocks logout traps');

    // 2. robots.txt parsing & longest-match allow/disallow
    const robots = parseRobotsTxt('User-agent: *\nDisallow: /admin/\nAllow: /admin/public\nCrawl-delay: 1', new URL(baseUrl).origin);
    assert.equal(isUrlAllowedByRobots(`${baseUrl}admin/secret`, robots), false);
    assert.equal(isUrlAllowedByRobots(`${baseUrl}admin/public`, robots), true);
    assert.equal(robots.crawlDelayMs, 1000);
    console.log('PASS: robots.txt parser respects Disallow/Allow precedence and Crawl-delay');

    // 3. Create temp user + website
    const user = await User.create({
      name: 'Upgrade Tester',
      email: testEmail,
      password: 'Password123!',
    });
    userId = user._id;
    const validated = validateAndNormalizeUrl(baseUrl);
    const website = await Website.create({
      user: user._id,
      url: validated.url,
      normalizedUrl: validated.normalizedUrl,
      title: 'Acme Cloud Store',
    });
    websiteId = website._id;

    // 4. First full website-wide crawl (sitemap + pagination + robots + broken page + JSON-LD + table)
    const crawl1 = await extractWebsiteContent(website._id, {
      maxPages: 50,
      maxDepth: 4,
      concurrency: 3,
      requestDelayMs: 50,
      useSitemaps: true,
      respectRobotsTxt: true,
      useJsFallback: false,
    });
    const crawledUrls = crawl1.pages.map((p) => p.url);
    assert.ok(crawledUrls.some((u) => u.includes('/products/laptop-pro')));
    assert.ok(crawledUrls.some((u) => u.includes('/products/budget-pad')));
    assert.ok(crawledUrls.some((u) => u.includes('/products/workstation-x')));
    assert.ok(crawledUrls.some((u) => u.includes('/blog/welcome-post')));
    assert.ok(crawledUrls.some((u) => u.includes('/docs/pricing-table')));
    assert.ok(crawledUrls.some((u) => u.includes('/policies/refund')));
    assert.ok(crawledUrls.some((u) => u.includes('/catalog?page=2')));
    assert.equal(crawledUrls.some((u) => u.includes('/admin/secret')), false);
    assert.equal(crawledUrls.some((u) => u.includes('/logout')), false);
    assert.ok(crawl1.pageErrors.some((e) => e.url.includes('/broken-page')));
    assert.ok(crawl1.stats.sitemapsFound >= 1);
    console.log(`PASS: Website-wide crawl discovered ${crawl1.pages.length} pages across sitemap/pagination/links, blocked /admin & /logout, recorded 404`);

    // 5. Incremental processing & unchanged re-crawl skip
    const proc1 = await processWebsiteContent(website._id);
    assert.ok(proc1.chunks.length > 0);
    assert.equal(proc1.stats.pagesSkippedUnchanged, 0);

    const crawl2 = await extractWebsiteContent(website._id, {
      maxPages: 50,
      maxDepth: 4,
      concurrency: 3,
      requestDelayMs: 20,
      useSitemaps: true,
      respectRobotsTxt: true,
      useJsFallback: false,
    });
    assert.ok(crawl2.stats.pagesUnchanged >= 8);
    assert.equal(crawl2.stats.pagesNew, 0);
    assert.equal(crawl2.stats.pagesUpdated, 0);

    const proc2 = await processWebsiteContent(website._id);
    assert.equal(proc2.stats.pagesProcessed, 0);
    assert.equal(proc2.stats.chunksCreated, 0);
    assert.equal(proc2.stats.chunksUnchanged, proc1.chunks.length);
    console.log(`PASS: Incremental re-crawl preserved ${crawl2.stats.pagesUnchanged} unchanged pages and ${proc2.stats.chunksUnchanged} existing chunks`);

    // 6. Generic structured DB retrieval (cheapest, highest-rated, counting)
    const cheapest = await executeStructuredRetrieval(website._id, 'What is the cheapest product?');
    assert.ok(cheapest.directAnswer.includes('Budget Pad'));
    assert.ok(cheapest.directAnswer.includes('199.99'));

    const highestRated = await executeStructuredRetrieval(website._id, 'Which product is highest rated?');
    assert.ok(highestRated.directAnswer.includes('Workstation X'));
    assert.ok(highestRated.directAnswer.includes('4.9'));

    const countRes = await executeStructuredRetrieval(website._id, 'How many products are on this website?');
    assert.ok(countRes.directAnswer.includes('3'));
    console.log('PASS: Structured MongoDB retrieval accurately answered cheapest, highest-rated, and count queries');

    // 7. Hybrid RRF fusion + page diversity reranking
    const fused = fuseAndRerankResults(
      [
        { chunkId: 'c1', pageUrl: 'https://a.test/1', semanticScore: 0.9 },
        { chunkId: 'c2', pageUrl: 'https://a.test/1', semanticScore: 0.85 },
        { chunkId: 'c3', pageUrl: 'https://a.test/1', semanticScore: 0.8 },
        { chunkId: 'c4', pageUrl: 'https://a.test/2', semanticScore: 0.7 },
      ],
      [
        { chunkId: 'c4', pageUrl: 'https://a.test/2', keywordScore: 0.9 },
        { chunkId: 'c5', pageUrl: 'https://a.test/3', keywordScore: 0.7 },
      ],
      { topK: 3, maxPerPage: 1, preferDiversity: true }
    );
    assert.equal(fused.length, 3);
    assert.equal(new Set(fused.map((f) => f.pageUrl)).size, 3);
    console.log('PASS: Hybrid RRF fusion + page diversity reranking returned 3 distinct pages');

    // 8. Query understanding agent intent taxonomy
    const countIntent = await questionAgentNode({ halted: false, question: 'How many articles are available?' });
    assert.equal(countIntent.questionAnalysis.intent, 'counting');
    const priceIntent = await questionAgentNode({ halted: false, question: 'What is the cheapest laptop?' });
    assert.equal(priceIntent.questionAnalysis.intent, 'price_query');
    const ratingIntent = await questionAgentNode({ halted: false, question: 'Show top-rated items' });
    assert.equal(ratingIntent.questionAnalysis.intent, 'rating_query');
    const compareIntent = await questionAgentNode({ halted: false, question: 'Compare Laptop Pro vs Budget Pad' });
    assert.equal(compareIntent.questionAnalysis.intent, 'comparison');
    const summaryIntent = await questionAgentNode({ halted: false, question: 'Summarize what this website is about' });
    assert.equal(summaryIntent.questionAnalysis.intent, 'summary');
    console.log('PASS: question_agent classified counting, price, rating, comparison, and summary intents');

    // 9. Interrupted crawl job recovery
    const staleJob = await CrawlJob.create({
      jobId: `crawl_test_stale_${Date.now()}`,
      website: website._id,
      user: user._id,
      status: 'crawling',
      stage: 'crawling',
    });
    const recoveredCount = await recoverInterruptedJobs();
    assert.ok(recoveredCount >= 1);
    const refreshedJob = await CrawlJob.findById(staleJob._id);
    assert.equal(refreshedJob.status, 'interrupted');
    console.log('PASS: recoverInterruptedJobs safely marked stale crawling job as interrupted');

    // 10. Real Gemini API test on retrieved multi-page context (if real key present)
    if (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'your_api_key_here') {
      const policyPage = await ExtractedPage.findOne({ website: website._id, pageType: 'policy' });
      const blogPage = await ExtractedPage.findOne({ website: website._id, pageType: 'article' });
      const multiContext = `[Refund Policy | ${policyPage.url}]\n${policyPage.rawText}\n\n[Blog | ${blogPage.url}]\n${blogPage.rawText}`;
      const messages = buildWebsiteQaMessages({
        question: 'What is the refund policy and who wrote the blog post?',
        websiteTitle: website.title,
        websiteUrl: website.url,
        context: multiContext,
      });
      const liveReply = await generateChatCompletion({ messages });
      assert.equal(liveReply.provider, 'gemini');
      assert.ok(liveReply.reply.toLowerCase().includes('30'));
      assert.ok(liveReply.reply.toLowerCase().includes('jane'));
      console.log('PASS: Real Gemini API answered multi-page question (refund policy + blog author) accurately');
    }

    console.log('\nALL Stage 7 website-wide upgrade tests passed!');
  } finally {
    if (websiteId) {
      await TextChunk.deleteMany({ website: websiteId }).catch(() => {});
      await StructuredRecord.deleteMany({ website: websiteId }).catch(() => {});
      await CrawlJob.deleteMany({ website: websiteId }).catch(() => {});
      await ExtractedPage.deleteMany({ website: websiteId }).catch(() => {});
      await Website.deleteOne({ _id: websiteId }).catch(() => {});
    }
    if (userId) {
      await User.deleteOne({ _id: userId }).catch(() => {});
    }
    await siteServer.close();
    await mongoose.connection.close().catch(() => {});
  }
};

run().catch(async (err) => {
  console.error('Stage 7 upgrade test FAILED:', err);
  await mongoose.connection.close().catch(() => {});
  process.exit(1);
});
