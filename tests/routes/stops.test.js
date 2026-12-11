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

// Every stop needs an owner, so tests create users in the test database first.
async function createUser(email = 'test-user@example.com') {
  return User.create({ name: 'Test User', email, password: 'password123' });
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

// A valid stop; tests copy it and change one field at a time
const validStop = {
  name: 'Exit 42 Fuel',
  type: 'gas',
  address: 'Exit 42, Interstate 80',
  latitude: 41.25,
  longitude: -95.93,
  note: 'Diesel at pump 4',
};

function postStop(token, body = validStop) {
  return request(app).post('/stops').set('Authorization', `Bearer ${token}`).send(body);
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

describe('Stops API', () => {
  it('POST /stops creates a stop owned by the logged-in user', async () => {
    const user = await createUser();

    const res = await postStop(tokenFor(user));

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject(validStop);
    expect(res.body.owner).toBe(user._id.toString());
  });

  it('POST /stops ignores an owner in the body', async () => {
    const user = await createUser();
    const other = await createUser('other-user@example.com');

    const res = await postStop(tokenFor(user), { ...validStop, owner: other._id.toString() });

    expect(res.status).toBe(201);
    expect(res.body.owner).toBe(user._id.toString());
  });

  it.each([
    ['name', 'Name is required'],
    ['type', 'Type is required'],
    ['latitude', 'Latitude is required'],
    ['longitude', 'Longitude is required'],
  ])('POST /stops without %s returns 400', async (field, error) => {
    const user = await createUser();
    const body = { ...validStop };
    delete body[field];

    const res = await postStop(tokenFor(user), body);

    expect(res.status).toBe(400);
    expect(res.body.error).toBe(error);
  });

  it.each([
    [{ type: 'fast food' }, "Type must be 'gas', 'fast_food', 'restaurant', 'restroom', 'rest_area', or 'travel_center'"],
    [{ latitude: 91 }, 'Latitude must be between -90 and 90'],
    [{ longitude: -181 }, 'Longitude must be between -180 and 180'],
    [{ latitude: '41.25' }, 'Latitude must be a number'],
    [{ name: 'a'.repeat(201) }, 'Name must be 200 characters or fewer'],
    [{ address: 'a'.repeat(201) }, 'Address must be 200 characters or fewer'],
    [{ note: 'a'.repeat(201) }, 'Note must be 200 characters or fewer'],
  ])('POST /stops with %o returns 400', async (change, error) => {
    const user = await createUser();

    const res = await postStop(tokenFor(user), { ...validStop, ...change });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe(error);
  });

  it('POST /stops saves a rest_area stop', async () => {
    const user = await createUser();

    const res = await postStop(tokenFor(user), { ...validStop, name: 'Mile 120 Rest Area', type: 'rest_area' });

    expect(res.status).toBe(201);
    expect(res.body.type).toBe('rest_area');
  });

  it('GET /stops lists only your stops, with no user details', async () => {
    const user = await createUser();
    const other = await createUser('other-user@example.com');
    await postStop(tokenFor(user));
    await postStop(tokenFor(other), { ...validStop, name: 'Not yours' });

    const res = await request(app)
      .get('/stops')
      .set('Authorization', `Bearer ${tokenFor(user)}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].name).toBe('Exit 42 Fuel');
    expect(res.body[0].owner).toBe(user._id.toString()); // an id, not the user record
  });

  it('GET /stops?type= filters by type and rejects unknown types', async () => {
    const user = await createUser();
    const token = tokenFor(user);
    await postStop(token);
    await postStop(token, { ...validStop, name: 'Rest area', type: 'restroom' });

    const filtered = await request(app)
      .get('/stops?type=restroom')
      .set('Authorization', `Bearer ${token}`);
    const invalid = await request(app)
      .get('/stops?type=hotel')
      .set('Authorization', `Bearer ${token}`);

    expect(filtered.status).toBe(200);
    expect(filtered.body).toHaveLength(1);
    expect(filtered.body[0].type).toBe('restroom');
    expect(invalid.status).toBe(400);
  });

  it('GET /stops/:id returns your stop', async () => {
    const user = await createUser();
    const token = tokenFor(user);
    const created = await postStop(token);

    const res = await request(app)
      .get(`/stops/${created.body._id}`)
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body._id).toBe(created.body._id);
  });

  it("another user's stop returns 403 on GET, PUT and DELETE", async () => {
    const user = await createUser();
    const other = await createUser('other-user@example.com');
    const created = await postStop(tokenFor(user));
    const otherAuth = `Bearer ${tokenFor(other)}`;
    const url = `/stops/${created.body._id}`;

    const get = await request(app).get(url).set('Authorization', otherAuth);
    const put = await request(app).put(url).set('Authorization', otherAuth).send({ name: 'Mine now' });
    const del = await request(app).delete(url).set('Authorization', otherAuth);

    expect(get.status).toBe(403);
    expect(put.status).toBe(403);
    expect(del.status).toBe(403);
  });

  it('PUT /stops/:id changes only the fields sent, and "" clears the note', async () => {
    const user = await createUser();
    const token = tokenFor(user);
    const created = await postStop(token);

    const res = await request(app)
      .put(`/stops/${created.body._id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Exit 43 Fuel', note: '' });

    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Exit 43 Fuel');
    expect(res.body.note).toBeUndefined();
    expect(res.body.latitude).toBe(validStop.latitude);
  });

  it('DELETE /stops/:id deletes your stop', async () => {
    const user = await createUser();
    const token = tokenFor(user);
    const created = await postStop(token);

    const del = await request(app)
      .delete(`/stops/${created.body._id}`)
      .set('Authorization', `Bearer ${token}`);
    const get = await request(app)
      .get(`/stops/${created.body._id}`)
      .set('Authorization', `Bearer ${token}`);

    expect(del.status).toBe(200);
    expect(get.status).toBe(404);
  });
});
