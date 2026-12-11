import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import app from '../../app.js';
import { loadConfig } from '../../config/db.js';
import User from '../../models/User.js';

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

// Every task needs an owner, so tests create a user in the test database first.
async function createUser() {
  return User.create({ name: 'Test User', email: 'test-user@example.com', password: 'password123' });
}

// Signs a token the same way POST /login does, without calling /login,
// so these tests never touch the login rate limiter.
function tokenFor(user) {
  return jwt.sign(
    { sub: user._id.toString(), email: user.email, role: user.role },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );
}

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

describe('Tasks API', () => {
  it('GET /tasks returns an array', async () => {
    const user = await createUser();

    const res = await request(app)
      .get('/tasks')
      .set('Authorization', `Bearer ${tokenFor(user)}`);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });

  it('GET /tasks/:id returns one task', async () => {
    const user = await createUser();
    const token = tokenFor(user);
    const created = await request(app)
      .post('/tasks')
      .set('Authorization', `Bearer ${token}`)
      .send({ title: 'Read me' });

    const res = await request(app)
      .get(`/tasks/${created.body._id}`)
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body._id).toBe(created.body._id);
    expect(res.body.title).toBe('Read me');
  });

  it('POST /tasks creates a task', async () => {
    const user = await createUser();

    const res = await request(app)
      .post('/tasks')
      .set('Authorization', `Bearer ${tokenFor(user)}`)
      .send({ title: 'First real task' });

    expect(res.status).toBe(201);
    expect(res.body.title).toBe('First real task');
    expect(res.body._id).toBeDefined();
  });

  it('POST /tasks with a missing title returns 400', async () => {
    const user = await createUser();

    const res = await request(app)
      .post('/tasks')
      .set('Authorization', `Bearer ${tokenFor(user)}`)
      .send({});

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Title is required');
  });
});
