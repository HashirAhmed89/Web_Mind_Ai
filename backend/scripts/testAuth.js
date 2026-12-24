const assert = require('node:assert/strict');
const dotenv = require('dotenv');
const mongoose = require('mongoose');

dotenv.config();

const app = require('../src/app');
const connectDB = require('../src/config/db');
const User = require('../src/models/User');

const runTests = async () => {
  await connectDB();

  const server = await new Promise((resolve) => {
    const srv = app.listen(0, () => resolve(srv));
  });

  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const testEmail = `phase1_test_${Date.now()}@example.com`;

  try {
    // 1. Health check
    const healthRes = await fetch(`${baseUrl}/api/health`);
    const healthBody = await healthRes.json();
    assert.equal(healthRes.status, 200);
    assert.equal(healthBody.success, true);
    console.log('PASS: GET /api/health');

    // 2. Register validation failure
    const badRegRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'A', email: 'not-an-email', password: '123' }),
    });
    assert.equal(badRegRes.status, 400);
    console.log('PASS: POST /api/auth/register rejects invalid input (400)');

    // 3. Register success
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Phase1 Tester',
        email: testEmail,
        password: 'Password123!',
      }),
    });
    const regBody = await regRes.json();
    assert.equal(regRes.status, 201);
    assert.equal(regBody.success, true);
    assert.ok(regBody.token);
    assert.equal(regBody.user.email, testEmail);
    assert.equal(regBody.user.password, undefined);
    console.log('PASS: POST /api/auth/register creates user & returns JWT (201)');

    // Verify password is hashed in MongoDB
    const dbUser = await User.findOne({ email: testEmail }).select('+password');
    assert.ok(dbUser);
    assert.notEqual(dbUser.password, 'Password123!');
    assert.ok(dbUser.password.startsWith('$2'));
    console.log('PASS: Password stored as bcrypt hash in MongoDB');

    // 4. Duplicate email check
    const dupRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Duplicate User',
        email: testEmail,
        password: 'Password123!',
      }),
    });
    assert.equal(dupRes.status, 409);
    console.log('PASS: POST /api/auth/register rejects duplicate email (409)');

    // 5. Login wrong password
    const badLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail, password: 'WrongPassword!' }),
    });
    assert.equal(badLoginRes.status, 401);
    console.log('PASS: POST /api/auth/login rejects invalid credentials (401)');

    // 6. Login success
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail, password: 'Password123!' }),
    });
    const loginBody = await loginRes.json();
    assert.equal(loginRes.status, 200);
    assert.equal(loginBody.success, true);
    assert.ok(loginBody.token);
    console.log('PASS: POST /api/auth/login verifies credentials & returns JWT (200)');

    // 7. Protected route without token
    const noAuthRes = await fetch(`${baseUrl}/api/auth/me`);
    assert.equal(noAuthRes.status, 401);
    console.log('PASS: GET /api/auth/me blocks unauthenticated request (401)');

    // 8. Protected route with invalid token
    const badTokenRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: 'Bearer invalid.jwt.token' },
    });
    assert.equal(badTokenRes.status, 401);
    console.log('PASS: GET /api/auth/me blocks invalid JWT (401)');

    // 9. Protected route with valid token
    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${loginBody.token}` },
    });
    const meBody = await meRes.json();
    assert.equal(meRes.status, 200);
    assert.equal(meBody.success, true);
    assert.equal(meBody.user.email, testEmail);
    console.log('PASS: GET /api/auth/me returns authenticated user profile (200)');

    console.log('\nAll Phase 1 authentication tests passed!');
  } finally {
    await User.deleteOne({ email: testEmail });
    await mongoose.connection.close();
    await new Promise((resolve) => server.close(resolve));
  }
};

runTests().catch(async (error) => {
  console.error('Test failed:', error);
  await mongoose.connection.close().catch(() => {});
  process.exit(1);
});
