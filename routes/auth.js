import express from 'express';
import crypto from 'node:crypto';
import { rateLimit } from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import { sendResetEmail } from '../services/email.js';

const router = express.Router();

// 5 requests per IP per minute. Each route gets its own limiter,
// so signup and login attempts are counted separately.
const authLimiterOptions = {
  windowMs: 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many attempts. Please wait a minute and try again.' },
};
const signupLimiter = rateLimit(authLimiterOptions);
const loginLimiter = rateLimit(authLimiterOptions);
const forgotPasswordLimiter = rateLimit(authLimiterOptions);
const resetPasswordLimiter = rateLimit(authLimiterOptions);

// Simple email shape check: something@something.something, no spaces
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const FORGOT_PASSWORD_MESSAGE = 'If that email has an account, a reset link is on its way.';
const RESET_TOKEN_LIFETIME_MS = 60 * 60 * 1000; // 1 hour

// Only the SHA-256 hash of a reset token is stored, so someone who reads
// the database still can't use it to reset a password
function hashResetToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

// Sign up a new user
router.post('/signup', signupLimiter, async (req, res) => {
  // Take only these three fields; anything else in the body (like role) is ignored
  const { email, password, name } = req.body ?? {};

  if (email === undefined || email === null || password === undefined || password === null || name === undefined || name === null) {
    return res.status(400).json({ error: 'Email, password, and name are required' });
  }
  if (typeof email !== 'string' || typeof password !== 'string' || typeof name !== 'string') {
    return res.status(400).json({ error: 'Email, password, and name must be strings' });
  }

  // Match how the User model stores email (trimmed and lowercased)
  const normalizedEmail = email.trim().toLowerCase();
  const trimmedName = name.trim();

  if (!EMAIL_PATTERN.test(normalizedEmail)) {
    return res.status(400).json({ error: 'Email must be a valid email address' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  }
  if (trimmedName.length < 1) {
    return res.status(400).json({ error: 'Name cannot be empty' });
  }

  try {
    const existing = await User.findOne({ email: normalizedEmail });
    if (existing) {
      return res.status(409).json({ error: 'Email already registered.' });
    }

    // The User model's pre-save hook hashes the password
    const user = await User.create({
      email: normalizedEmail,
      password,
      name: trimmedName,
    });

    // Build the response by hand so the password hash is never sent
    res.status(201).json({
      id: user._id,
      email: user.email,
      name: user.name,
    });
  } catch (err) {
    // Two signups with the same email at the same moment can both pass the
    // findOne check; the unique index then rejects the second one
    if (err.code === 11000) {
      return res.status(409).json({ error: 'Email already registered.' });
    }
    if (err.name === 'ValidationError') {
      const message = Object.values(err.errors).map((e) => e.message).join(', ');
      return res.status(400).json({ error: message });
    }
    console.error(err);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// Log in with email and password, and get back a JWT
router.post('/login', loginLimiter, async (req, res) => {
  const { email, password } = req.body ?? {};

  // Strings only: this also stops objects like { "$gt": "" } reaching the query
  if (typeof email !== 'string' || typeof password !== 'string' || email.trim() === '' || password === '') {
    return res.status(400).json({ error: 'Email and password are required' });
  }

  // Same normalization as signup, so the lookup matches the stored email
  const normalizedEmail = email.trim().toLowerCase();

  try {
    const user = await User.findOne({ email: normalizedEmail });
    // Users created before passwords existed have none, so they can't log in
    if (!user || !user.password) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const passwordMatches = await bcrypt.compare(password, user.password);
    if (!passwordMatches) {
      // Same message as above, so callers can't tell which part was wrong
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const token = jwt.sign(
      { sub: user._id.toString(), email: user.email, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: '1h' }
    );

    // Build the user object by hand so the password hash is never sent
    res.status(200).json({
      token,
      user: {
        id: user._id,
        email: user.email,
        name: user.name,
        role: user.role,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// Start a password reset. Always answers the same way, so callers can't
// tell which emails have accounts.
router.post('/forgot-password', forgotPasswordLimiter, async (req, res) => {
  const { email } = req.body ?? {};
  if (typeof email !== 'string') {
    return res.status(400).json({ error: 'Email is required' });
  }
  const normalizedEmail = email.trim().toLowerCase();

  try {
    const user = await User.findOne({ email: normalizedEmail });
    if (user) {
      // A new token replaces any older one, so only the latest link works
      const token = crypto.randomBytes(32).toString('hex');
      user.resetTokenHash = hashResetToken(token);
      user.resetTokenExpires = new Date(Date.now() + RESET_TOKEN_LIFETIME_MS);
      await user.save();

      try {
        await sendResetEmail(user.email, `${process.env.CLIENT_URL}/reset-password?token=${token}`);
      } catch (err) {
        // Logs the error only: never the link or the token
        console.error(err);
      }
    }
    res.status(200).json({ message: FORGOT_PASSWORD_MESSAGE });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// Finish a password reset with the token from the email link
router.post('/reset-password', resetPasswordLimiter, async (req, res) => {
  const { token, password } = req.body ?? {};
  if (typeof token !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ error: 'Token and password are required' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  }

  try {
    const user = await User.findOne({
      resetTokenHash: hashResetToken(token),
      resetTokenExpires: { $gt: new Date() },
    });
    if (!user) {
      return res.status(400).json({ error: 'This reset link is invalid or has expired.' });
    }

    // The pre-save hook hashes the new password
    user.password = password;
    user.resetTokenHash = undefined;
    user.resetTokenExpires = undefined;
    await user.save();

    res.status(200).json({ message: 'Password updated. Please log in.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

export default router;
