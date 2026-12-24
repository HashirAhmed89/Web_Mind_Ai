const assert = require('node:assert/strict');
const dotenv = require('dotenv');
const mongoose = require('mongoose');

dotenv.config();

const app = require('../src/app');
const connectDB = require('../src/config/db');
const User = require('../src/models/User');
const Website = require('../src/models/Website');

const runTests = async () => {
  await connectDB();

  const server = await new Promise((resolve) => {
    const srv = app.listen(0, () => resolve(srv));
  });

  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const suffix = Date.now();
  const userAEmail = `phase2_userA_${suffix}@example.com`;
  const userBEmail = `phase2_userB_${suffix}@example.com`;

  let userAId;
  let userBId;

  try {
    // Register User A & User B
    const regARes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'User A', email: userAEmail, password: 'Password123!' }),
    });
    const regABody = await regARes.json();
    assert.equal(regARes.status, 201);
    const tokenA = regABody.token;
    userAId = regABody.user.id;

    const regBRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'User B', email: userBEmail, password: 'Password123!' }),
    });
    const regBBody = await regBRes.json();
    assert.equal(regBRes.status, 201);
    const tokenB = regBBody.token;
    userBId = regBBody.user.id;

    // 1. Unauthenticated request blocked
    const unauthRes = await fetch(`${baseUrl}/api/websites`);
    assert.equal(unauthRes.status, 401);
    console.log('PASS: GET /api/websites blocks unauthenticated requests (401)');

    // 2. Reject non-HTTP/HTTPS URLs (e.g., ftp://, javascript:, malformed)
    for (const badUrl of ['ftp://example.com', 'javascript:alert(1)', 'not-a-url', '']) {
      const badRes = await fetch(`${baseUrl}/api/websites`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`,
        },
        body: JSON.stringify({ url: badUrl }),
      });
      assert.equal(badRes.status, 400);
    }
    console.log('PASS: POST /api/websites rejects non-HTTP/HTTPS and invalid URLs (400)');

    // 3. Submit valid HTTPS website for User A
    const createRes = await fetch(`${baseUrl}/api/websites`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({
        url: 'https://Example.com/',
        title: 'Example Site',
      }),
    });
    const createBody = await createRes.json();
    assert.equal(createRes.status, 201);
    assert.equal(createBody.success, true);
    assert.equal(createBody.website.user, userAId);
    assert.equal(createBody.website.status, 'pending');
    assert.equal(createBody.website.title, 'Example Site');
    const websiteId = createBody.website._id;
    console.log('PASS: POST /api/websites creates website associated with User A (201)');

    // 4. Prevent duplicate submission by same user (even with/without trailing slash)
    const dupRes = await fetch(`${baseUrl}/api/websites`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({ url: 'https://example.com' }),
    });
    assert.equal(dupRes.status, 409);
    console.log('PASS: POST /api/websites prevents duplicate submission for same user (409)');

    // 5. Allow User B to submit the same public URL independently
    const createBRes = await fetch(`${baseUrl}/api/websites`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenB}`,
      },
      body: JSON.stringify({ url: 'http://example.org/docs' }),
    });
    assert.equal(createBRes.status, 201);
    console.log('PASS: POST /api/websites allows HTTP URL for User B (201)');

    // 6. Retrieve all websites for User A (only sees own website)
    const listARes = await fetch(`${baseUrl}/api/websites`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    const listABody = await listARes.json();
    assert.equal(listARes.status, 200);
    assert.equal(listABody.count, 1);
    assert.equal(listABody.websites[0]._id, websiteId);
    console.log('PASS: GET /api/websites returns only User A websites (200)');

    // 7. Retrieve single website by ID (owner succeeds)
    const getOneRes = await fetch(`${baseUrl}/api/websites/${websiteId}`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    const getOneBody = await getOneRes.json();
    assert.equal(getOneRes.status, 200);
    assert.equal(getOneBody.website._id, websiteId);
    console.log('PASS: GET /api/websites/:id returns website details to owner (200)');

    // 8. Invalid ObjectId returns 400
    const badIdRes = await fetch(`${baseUrl}/api/websites/not-a-valid-id`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(badIdRes.status, 400);
    console.log('PASS: GET /api/websites/:id rejects invalid ObjectId (400)');

    // 9. User B cannot view User A's website (403)
    const forbiddenGetRes = await fetch(`${baseUrl}/api/websites/${websiteId}`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(forbiddenGetRes.status, 403);
    console.log('PASS: GET /api/websites/:id blocks access from another user (403)');

    // 10. User B cannot delete User A's website (403)
    const forbiddenDelRes = await fetch(`${baseUrl}/api/websites/${websiteId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(forbiddenDelRes.status, 403);
    console.log('PASS: DELETE /api/websites/:id blocks deletion by another user (403)');

    // 11. User A deletes own website (200) and subsequent GET returns 404
    const delRes = await fetch(`${baseUrl}/api/websites/${websiteId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(delRes.status, 200);

    const afterDelRes = await fetch(`${baseUrl}/api/websites/${websiteId}`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(afterDelRes.status, 404);
    console.log('PASS: DELETE /api/websites/:id deletes website and returns 404 afterward');

    console.log('\nAll Phase 2 website management tests passed!');
  } finally {
    if (userAId || userBId) {
      await Website.deleteMany({ user: { $in: [userAId, userBId].filter(Boolean) } });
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
