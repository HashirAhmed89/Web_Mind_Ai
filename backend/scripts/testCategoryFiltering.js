const assert = require('node:assert/strict');
const path = require('node:path');
const dotenv = require('dotenv');
const mongoose = require('mongoose');

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const Website = require('../src/models/Website');
const { askWebsiteWithRag } = require('../src/services/embeddingService');

const run = async () => {
  await mongoose.connect(process.env.MONGO_URI);

  try {
    const books = await Website.findById('6b335ff7e77cd66599288dc8');
    assert.ok(books, 'Books to Scrape website must exist in MongoDB');

    const cases = [
      {
        q: 'I need top 3 travel books name.',
        check: (res) => {
          console.log('\nQ: I need top 3 travel books name.\n' + res.answer);
          assert.equal(res.answer.includes('Set Me Free'), false, 'Must NOT include non-Travel book Set Me Free');
          assert.equal(res.answer.includes('What Happened on Beale Street'), false, 'Must NOT include Mystery book');
          assert.equal(res.answer.includes('£'), false, 'Names-only request must NOT include prices');
          assert.equal(res.answer.includes('Rating:'), false, 'Names-only request must NOT include ratings');
          assert.equal(res.answer.includes('In stock'), false, 'Names-only request must NOT include stock status');
        },
      },
      {
        q: 'Give me top 3 travel books.',
        check: (res) => {
          console.log('\nQ: Give me top 3 travel books.\n' + res.answer);
          assert.equal(res.answer.includes('Set Me Free'), false);
          assert.equal(res.answer.includes('What Happened on Beale Street'), false);
        },
      },
      {
        q: 'Show me 5 Mystery books.',
        check: (res) => {
          console.log('\nQ: Show me 5 Mystery books.\n' + res.answer);
          const count = (res.answer.match(/^\d+\.\s+\*\*/gm) || []).length;
          assert.ok(count >= 1 && count <= 5);
          assert.equal(res.answer.includes('1,000 Places to See Before You Die'), false, 'Must NOT include Travel book');
        },
      },
      {
        q: 'What are the cheapest 3 Travel books?',
        check: (res) => {
          console.log('\nQ: What are the cheapest 3 Travel books?\n' + res.answer);
          assert.equal(res.answer.includes('Tastes Like Fear'), false, 'Must NOT include Mystery cheapest book');
          assert.ok(res.answer.includes('lowest price first'));
        },
      },
      {
        q: 'Give me the highest-rated 3 books in Travel.',
        check: (res) => {
          console.log('\nQ: Give me the highest-rated 3 books in Travel.\n' + res.answer);
          assert.equal(res.answer.includes('Set Me Free'), false);
          assert.equal(res.answer.includes('What Happened on Beale Street'), false);
        },
      },
      {
        q: 'Show me 3 books under £30 in the Travel category.',
        check: (res) => {
          console.log('\nQ: Show me 3 books under £30 in the Travel category.\n' + res.answer);
          assert.equal(res.answer.includes('Set Me Free'), false);
          assert.equal(res.answer.includes('Tastes Like Fear'), false);
        },
      },
      {
        q: 'Give me the names of all Travel books.',
        check: (res) => {
          console.log('\nQ: Give me the names of all Travel books.\n' + res.answer);
          assert.equal(res.answer.includes('£'), false, 'Names-only must NOT include prices');
          assert.equal(res.answer.includes('Set Me Free'), false);
        },
      },
      {
        q: 'Compare the top 3 Travel books with the top 3 Mystery books.',
        check: (res) => {
          console.log('\nQ: Compare the top 3 Travel books with the top 3 Mystery books.\n' + res.answer);
          assert.ok(res.answer.includes('Travel'));
          assert.ok(res.answer.includes('Mystery'));
          assert.equal(res.answer.includes('Set Me Free'), false);
        },
      },
    ];

    for (const c of cases) {
      const res = await askWebsiteWithRag(books, c.q);
      c.check(res);
      console.log('PASS:', c.q);
    }

    console.log('\nALL 8 category filtering & query-understanding tests PASSED!');
  } finally {
    await mongoose.connection.close().catch(() => {});
  }
};

run().catch(async (err) => {
  console.error('Category filtering test FAILED:', err);
  await mongoose.connection.close().catch(() => {});
  process.exit(1);
});
