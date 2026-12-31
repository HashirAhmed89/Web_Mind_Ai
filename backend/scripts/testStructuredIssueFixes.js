const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const dotenv = require('dotenv');
const mongoose = require('mongoose');

process.env.NODE_ENV = 'test';
process.env.ALLOW_LOCAL_TEST_URLS = 'true';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const User = require('../src/models/User');
const Website = require('../src/models/Website');
const ExtractedPage = require('../src/models/ExtractedPage');
const TextChunk = require('../src/models/TextChunk');
const StructuredRecord = require('../src/models/StructuredRecord');
const { validateAndNormalizeUrl } = require('../src/utils/urlValidator');
const { extractWebsiteContent } = require('../src/services/extractionService');
const { processWebsiteContent } = require('../src/services/textProcessingService');
const { askWebsiteWithRag } = require('../src/services/embeddingService');

const createRegressionSite = () => {
  let port = 0;
  let alphaPrice = '250.00';
  let includeRemovedProduct = true;

  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, `http://127.0.0.1:${port}`).pathname;
    const html = (title, body, jsonLd = null) =>
      `<!doctype html><html><head><title>${title}</title>${
        jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>` : ''
      }</head><body><main>${body}</main></body></html>`;

    if (pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(
        html(
          'Regression Store',
          `<h1>Regression Store</h1><p>Welcome.</p>
          <a href="/p/alpha">Alpha</a>
          <a href="/p/alpha-listing">Alpha Listing Duplicate</a>
          <a href="/p/mouse-pro">Wireless Mouse Pro</a>
          <a href="/p/mouse-lite">Wireless Mouse Lite</a>
          <a href="/p/seasonal">Seasonal</a>`
        )
      );
      return;
    }

    // Identical visible body on every crawl; only JSON-LD price changes!
    if (pathname === '/p/alpha' || pathname === '/p/alpha-listing') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(
        html('Alpha Monitor', '<h1>Alpha Monitor</h1><p>Crisp 4K display.</p>', {
          '@context': 'https://schema.org',
          '@type': 'Product',
          name: 'Alpha Monitor',
          sku: 'SKU-ALPHA-001',
          brand: { name: 'Acme' },
          category: 'Monitors',
          url: `http://127.0.0.1:${port}/p/alpha`,
          offers: {
            price: alphaPrice,
            priceCurrency: 'USD',
            availability: 'https://schema.org/InStock',
          },
          aggregateRating: { ratingValue: 4.9 },
        })
      );
      return;
    }

    // Two genuinely different products sharing the EXACT same title
    if (pathname === '/p/mouse-pro') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(
        html('Wireless Mouse', '<h1>Wireless Mouse</h1><p>Rechargeable ergonomic edition.</p>', {
          '@context': 'https://schema.org',
          '@type': 'Product',
          name: 'Wireless Mouse',
          sku: 'SKU-MOUSE-PRO',
          category: 'Peripherals',
          offers: { price: '79.00', priceCurrency: 'USD', availability: 'https://schema.org/InStock' },
          aggregateRating: { ratingValue: 4.8 },
        })
      );
      return;
    }

    if (pathname === '/p/mouse-lite') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(
        html('Wireless Mouse', '<h1>Wireless Mouse</h1><p>Compact travel edition.</p>', {
          '@context': 'https://schema.org',
          '@type': 'Product',
          name: 'Wireless Mouse',
          sku: 'SKU-MOUSE-LITE',
          category: 'Peripherals',
          offers: { price: '19.00', priceCurrency: 'USD', availability: 'https://schema.org/InStock' },
          aggregateRating: { ratingValue: 4.2 },
        })
      );
      return;
    }

    if (pathname === '/p/seasonal') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      const ld = includeRemovedProduct
        ? {
            '@context': 'https://schema.org',
            '@type': 'Product',
            name: 'Seasonal Bundle',
            sku: 'SKU-SEASONAL-1',
            offers: { price: '49.00', priceCurrency: 'USD', availability: 'https://schema.org/InStock' },
          }
        : null;
      res.end(html('Seasonal Page', '<h1>Seasonal Page</h1><p>Check back later.</p>', ld));
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  return {
    start: () =>
      new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
          port = server.address().port;
          resolve(`http://127.0.0.1:${port}/`);
        });
      }),
    setAlphaPrice: (p) => {
      alphaPrice = p;
    },
    removeSeasonalProduct: () => {
      includeRemovedProduct = false;
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
};

const run = async () => {
  await mongoose.connect(process.env.MONGO_URI);
  const siteServer = createRegressionSite();
  const baseUrl = await siteServer.start();
  let userId = null;
  let websiteId = null;

  try {
    const user = await User.create({
      name: 'Issue Fix Tester',
      email: `issue_fix_${Date.now()}@example.com`,
      password: 'Password123!',
    });
    userId = user._id;
    const norm = validateAndNormalizeUrl(baseUrl);
    const website = await Website.create({
      user: user._id,
      url: norm.url,
      normalizedUrl: norm.normalizedUrl,
      title: 'Regression Store',
    });
    websiteId = website._id;

    // Initial crawl & process
    await extractWebsiteContent(website._id, {
      maxPages: 20,
      maxDepth: 3,
      concurrency: 2,
      requestDelayMs: 10,
      useSitemaps: false,
      useJsFallback: false,
    });
    const proc1 = await processWebsiteContent(website._id);
    const alphaChunksBefore = await TextChunk.find({ website: website._id, 'metadata.pageUrl': { $regex: '/p/alpha$' } });
    assert.ok(alphaChunksBefore.length >= 1);
    const alphaChunkIdBefore = String(alphaChunksBefore[0]._id);

    // Issue 2 check: Count should be 4 unique products:
    // Alpha Monitor (deduped via SKU), Wireless Mouse (PRO), Wireless Mouse (LITE), Seasonal Bundle
    const count1 = await askWebsiteWithRag(website, 'How many products are available?');
    assert.ok(count1.answer.includes('**4**'), `Expected 4 unique products (2 distinct Wireless Mouse SKUs + 1 deduped Alpha + 1 Seasonal), got: ${count1.answer}`);
    console.log('PASS: Issue 2 - Identical SKU deduped while two distinct products sharing title "Wireless Mouse" stayed separate (4 unique)');

    // Issue 1 check: Change JSON-LD price ONLY ($250 -> $5) AND remove Seasonal JSON-LD product
    siteServer.setAlphaPrice('5.00');
    siteServer.removeSeasonalProduct();
    await extractWebsiteContent(website._id, {
      maxPages: 20,
      maxDepth: 3,
      concurrency: 2,
      requestDelayMs: 10,
      useSitemaps: false,
      useJsFallback: false,
    });

    // Incremental processing must NOT re-chunk Alpha Monitor (its text hash did NOT change!)
    const proc2 = await processWebsiteContent(website._id);
    assert.equal(proc2.stats.pagesProcessed, 0, 'JSON-LD-only update must NOT trigger re-chunking/re-embedding');
    const alphaChunksAfter = await TextChunk.find({ website: website._id, 'metadata.pageUrl': { $regex: '/p/alpha$' } });
    assert.equal(String(alphaChunksAfter[0]._id), alphaChunkIdBefore, 'Existing Alpha Monitor chunk ID must be preserved');

    // Updated price must appear immediately as cheapest, and removed Seasonal Bundle must be gone (count=3)
    const cheapestAfter = await askWebsiteWithRag(website, 'Which product is cheapest?');
    assert.ok(cheapestAfter.answer.includes('Alpha Monitor'), `Expected Alpha Monitor cheapest after $5 update, got: ${cheapestAfter.answer}`);
    assert.ok(cheapestAfter.answer.includes('5.00'), `Expected $5.00 in answer, got: ${cheapestAfter.answer}`);

    const count2 = await askWebsiteWithRag(website, 'How many products are available?');
    assert.ok(count2.answer.includes('**3**'), `Expected 3 products after removing Seasonal Bundle, got: ${count2.answer}`);
    console.log('PASS: Issue 1 - JSON-LD-only price update synced ($250 -> $5.00), removed product deleted (count 4 -> 3), zero unnecessary re-chunking');

    console.log('\nALL structured issue regression tests passed!');
  } finally {
    if (websiteId) {
      await TextChunk.deleteMany({ website: websiteId }).catch(() => {});
      await StructuredRecord.deleteMany({ website: websiteId }).catch(() => {});
      await ExtractedPage.deleteMany({ website: websiteId }).catch(() => {});
      await Website.deleteOne({ _id: websiteId }).catch(() => {});
    }
    if (userId) await User.deleteOne({ _id: userId }).catch(() => {});
    await siteServer.close();
    await mongoose.connection.close().catch(() => {});
  }
};

run().catch(async (err) => {
  console.error('Regression test FAILED:', err);
  await mongoose.connection.close().catch(() => {});
  process.exit(1);
});
