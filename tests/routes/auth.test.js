import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import app from '../../app.js';
import { loadConfig } from '../../config/db.js';
import User from '../../models/User.js';
import Stop from '../../models/Stop.js';

// Tests use their own database. Your real data is in "test" and is never touched.
const TEST_DB_NAME = 'first-server-test';

// Deletes all documents in the test database, but only after confirming
// the connection really points at first-server-test.
async function clearTestDatabase() {
  if (mongoose.connection.name !== TEST_DB_NAME) {
    throw new Error(
      `Refusing to clear database "${mongoose.connection.name}": tests may only clear "${TEST_DB_NAME}"`
    );
  }
  for (const collection of Object.values(mongoose.connection.collections)) {
    await collection.deleteMany({});
  }
}

// Creates a user straight through the model (the pre-save hook still hashes
// the password). Not using /signup here keeps the rate limiter out of setup.
async function createUser(email, password = 'password123') {
  return User.create({ name: 'Test User', email, password });
}

// Signs a token the same way POST /login does, without calling /login,
// so the login rate limiter isn't used up by test setup.
function tokenFor(user) {
  return jwt.sign(
    { sub: user._id.toString(), email: user.email, role: user.role },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );
}

// Rate limiter budget: this file makes 1 POST /signup and 2 POST /login
// requests in total, under the limit of 5 per minute for each route.
// Use createUser and tokenFor for any new test that just needs a user.

beforeAll(async () => {
  loadConfig(); // loads MONGODB_URI and JWT_SECRET from .env, the same way server.js does
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error('MONGODB_URI is not set in .env');
  }
  if (!process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET is not set in .env');
  }
  await mongoose.connect(uri, { dbName: TEST_DB_NAME, serverSelectionTimeoutMS: 10000 });
  if (mongoose.connection.name !== TEST_DB_NAME) {
    throw new Error(`Connected to "${mongoose.connection.name}" instead of "${TEST_DB_NAME}"`);
  }
}, 30000);

beforeEach(async () => {
  await clearTestDatabase();
});

afterAll(async () => {
  if (mongoose.connection.readyState === 1) {
    await clearTestDatabase();
  }
  await mongoose.disconnect();
});

describe('Auth API', () => {
  it('POST /signup creates a user and stores a bcrypt hash, not the plain password', async () => {
    const res = await request(app)
      .post('/signup')
      .send({ email: 'new-user@example.com', password: 'password123', name: 'New User' });

    expect(res.status).toBe(201);
    expect(res.body.email).toBe('new-user@example.com');
    expect(res.body.password).toBeUndefined();

    const stored = await User.findOne({ email: 'new-user@example.com' });
    expect(stored).not.toBeNull();
    expect(stored.password).not.toBe('password123');
    expect(stored.password).toMatch(/^\$2[aby]\$10\$/);
    expect(await bcrypt.compare('password123', stored.password)).toBe(true);
  });

  it('POST /login with the right email and password returns 200 and a token', async () => {
    const user = await createUser('login-user@example.com');

    const res = await request(app)
      .post('/login')
      .send({ email: 'login-user@example.com', password: 'password123' });

    expect(res.status).toBe(200);
    expect(typeof res.body.token).toBe('string');
    expect(jwt.verify(res.body.token, process.env.JWT_SECRET).sub).toBe(user._id.toString());
    expect(res.body.user.password).toBeUndefined();
  });

  it('POST /login with a wrong password returns 401 and no token', async () => {
    await createUser('login-user@example.com');

    const res = await request(app)
      .post('/login')
      .send({ email: 'login-user@example.com', password: 'wrong-password' });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Invalid email or password.');
    expect(res.body.token).toBeUndefined();
  });

  it('GET /stops with no Authorization header returns 401', async () => {
    const res = await request(app).get('/stops');

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Authorization header is missing');
  });

  it("DELETE /stops/:id on another user's stop returns 403 and keeps the stop", async () => {
    const userA = await createUser('user-a@example.com');
    const userB = await createUser('user-b@example.com');

    const created = await request(app)
      .post('/stops')
      .set('Authorization', `Bearer ${tokenFor(userA)}`)
      .send({ name: "User A's stop", type: 'gas', latitude: 41.25, longitude: -95.93 });
    expect(created.status).toBe(201);

    const res = await request(app)
      .delete(`/stops/${created.body._id}`)
      .set('Authorization', `Bearer ${tokenFor(userB)}`);

    expect(res.status).toBe(403);
    expect(res.body.error).toBe('Not allowed');
    expect(await Stop.findById(created.body._id)).not.toBeNull();
  });
});
