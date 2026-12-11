import express from 'express';
import User from '../models/User.js';
import { requireAuth } from '../middleware/auth.js';

const router = express.Router();

// List all users
router.get('/', requireAuth, async (req, res) => {
  try {
    res.json(await User.find());
  } catch (err) {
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
});

// Create a user from name and email only
router.post('/', requireAuth, async (req, res) => {
  const { name, email } = req.body ?? {};

  if (name === undefined || name === null) {
    return res.status(400).json({ error: 'Name is required' });
  }
  if (typeof name !== 'string') {
    return res.status(400).json({ error: 'Name must be a string' });
  }
  if (name.trim().length < 1) {
    return res.status(400).json({ error: 'Name cannot be empty' });
  }

  if (email === undefined || email === null) {
    return res.status(400).json({ error: 'Email is required' });
  }
  if (typeof email !== 'string') {
    return res.status(400).json({ error: 'Email must be a string' });
  }
  if (email.trim().length < 1) {
    return res.status(400).json({ error: 'Email cannot be empty' });
  }

  try {
    const user = await User.create({ name: name.trim(), email: email.trim() });
    res.status(201).json(user);
  } catch (err) {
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
});

export default router;
