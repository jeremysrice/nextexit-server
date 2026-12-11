import express from 'express';
import Stop, { STOP_TYPES } from '../models/Stop.js';
import { requireAuth } from '../middleware/auth.js';

const router = express.Router();

const MAX_TEXT_LENGTH = 200;
const TYPE_ERROR = "Type must be 'gas', 'fast_food', 'restaurant', 'restroom', 'rest_area', or 'travel_center'";

// Shared error response for the routes below
function sendError(err, res) {
  if (err.name === 'ValidationError') {
    const message = Object.values(err.errors).map((e) => e.message).join(', ');
    return res.status(400).json({ error: message });
  }
  if (err.name === 'CastError') {
    return res.status(400).json({ error: 'Invalid ID format' });
  }
  console.error(err);
  res.status(500).json({ error: 'Something went wrong' });
}

// Checks a stop in the request body, for POST (partial: false) and PUT (partial: true).
// Returns { error } or { set, unset }. Only the six stop fields are ever read,
// so owner can never come from the body.
function validateStop(body, { partial }) {
  const input = body ?? {};
  const set = {};
  const unset = {};

  // A required field may be left out only on PUT; null is never allowed
  const isMissing = (value) => (value === undefined ? !partial : value === null);

  if (isMissing(input.name)) return { error: 'Name is required' };
  if (input.name !== undefined) {
    if (typeof input.name !== 'string') return { error: 'Name must be a string' };
    const name = input.name.trim();
    if (name.length < 1) return { error: 'Name cannot be empty' };
    if (name.length > MAX_TEXT_LENGTH) return { error: 'Name must be 200 characters or fewer' };
    set.name = name;
  }

  if (isMissing(input.type)) return { error: 'Type is required' };
  if (input.type !== undefined) {
    if (!STOP_TYPES.includes(input.type)) return { error: TYPE_ERROR };
    set.type = input.type;
  }

  for (const [field, label, limit] of [['latitude', 'Latitude', 90], ['longitude', 'Longitude', 180]]) {
    const value = input[field];
    if (isMissing(value)) return { error: `${label} is required` };
    if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return { error: `${label} must be a number` };
    }
    if (value < -limit || value > limit) {
      return { error: `${label} must be between -${limit} and ${limit}` };
    }
    set[field] = value;
  }

  // Optional text: "" or null clears it on PUT, and leaves it out on POST
  for (const [field, label] of [['address', 'Address'], ['note', 'Note']]) {
    const value = input[field];
    if (value === undefined) continue;
    if (value !== null && typeof value !== 'string') return { error: `${label} must be a string` };
    const text = value?.trim() ?? '';
    if (text === '') {
      unset[field] = 1;
      continue;
    }
    if (text.length > MAX_TEXT_LENGTH) return { error: `${label} must be 200 characters or fewer` };
    set[field] = text;
  }

  return { set, unset };
}

// Runs before PUT and DELETE: 404 if the stop doesn't exist, 403 if it
// belongs to someone else. Only then does the route's handler run.
async function requireStopOwner(req, res, next) {
  try {
    const stop = await Stop.findById(req.params.id).select('owner');
    if (!stop) {
      return res.status(404).json({ error: 'Stop not found' });
    }
    if (stop.owner?.toString() !== req.user.sub) {
      return res.status(403).json({ error: 'Not allowed' });
    }
  } catch (err) {
    return sendError(err, res);
  }
  next();
}

// List your stops, optionally filtered by ?type=
router.get('/', requireAuth, async (req, res) => {
  const { type, sort = '-createdAt' } = req.query;
  const parsedPage = parseInt(req.query.page, 10);
  const parsedLimit = parseInt(req.query.limit, 10);
  const page = parsedPage >= 1 ? parsedPage : 1;
  const limit = parsedLimit >= 1 ? Math.min(parsedLimit, 100) : 20;
  const skip = (page - 1) * limit;

  const filter = { owner: req.user.sub };
  if (type !== undefined) {
    if (!STOP_TYPES.includes(type)) {
      return res.status(400).json({ error: TYPE_ERROR });
    }
    filter.type = type;
  }
  try {
    res.json(await Stop.find(filter).sort(sort).limit(limit).skip(skip));
  } catch (err) {
    sendError(err, res);
  }
});

// Get one stop by id
router.get('/:id', requireAuth, async (req, res) => {
  try {
    const stop = await Stop.findById(req.params.id);
    if (!stop) {
      return res.status(404).json({ error: 'Stop not found' });
    }
    if (stop.owner?.toString() !== req.user.sub) {
      return res.status(403).json({ error: 'Not allowed' });
    }
    res.json(stop);
  } catch (err) {
    sendError(err, res);
  }
});

// Create a stop from the request body
router.post('/', requireAuth, async (req, res) => {
  const result = validateStop(req.body, { partial: false });
  if (result.error) {
    return res.status(400).json({ error: result.error });
  }
  try {
    // owner comes from the verified token, never from the request body
    const stop = await Stop.create({ ...result.set, owner: req.user.sub });
    res.status(201).json(stop);
  } catch (err) {
    sendError(err, res);
  }
});

// Update a stop by id: send only the fields to change
router.put('/:id', requireAuth, requireStopOwner, async (req, res) => {
  const result = validateStop(req.body, { partial: true });
  if (result.error) {
    return res.status(400).json({ error: result.error });
  }
  const update = {};
  if (Object.keys(result.set).length > 0) update.$set = result.set;
  if (Object.keys(result.unset).length > 0) update.$unset = result.unset;
  try {
    const stop = await Stop.findByIdAndUpdate(req.params.id, update, {
      returnDocument: 'after',
      runValidators: true,
    });
    if (!stop) {
      return res.status(404).json({ error: 'Stop not found' });
    }
    res.json(stop);
  } catch (err) {
    sendError(err, res);
  }
});

// Delete a stop by id
router.delete('/:id', requireAuth, requireStopOwner, async (req, res) => {
  try {
    const stop = await Stop.findByIdAndDelete(req.params.id);
    if (!stop) {
      return res.status(404).json({ error: 'Stop not found' });
    }
    res.json({ message: 'Stop deleted', stop });
  } catch (err) {
    sendError(err, res);
  }
});

export default router;
