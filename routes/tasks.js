import express from 'express';
import multer from 'multer';
import Task from '../models/Task.js';
import { requireAuth } from '../middleware/auth.js';
import { storeFile } from '../services/storage.js';

const router = express.Router();

// Multer: keep the upload in memory (req.file.buffer) so storeFile decides where it goes
const IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter(req, file, cb) {
    if (!IMAGE_MIME_TYPES.includes(file.mimetype)) {
      req.fileValidationError = 'Only JPEG, PNG, GIF or WebP images are allowed';
      return cb(null, false);
    }
    cb(null, true);
  },
});

// Runs upload.single('image') and turns Multer's errors into 400s instead of 500s
function uploadImage(req, res, next) {
  upload.single('image')(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      const message =
        err.code === 'LIMIT_FILE_SIZE' ? 'Image must be 5 MB or smaller'
        : err.code === 'LIMIT_UNEXPECTED_FILE' ? 'Send one file in a field named "image"'
        : 'Upload failed';
      return res.status(400).json({ error: message });
    }
    if (err) return next(err);
    next();
  });
}

// Runs before PUT and DELETE: 404 if the task doesn't exist, 403 if it
// belongs to someone else. Only then does the route's handler run.
async function requireTaskOwner(req, res, next) {
  try {
    const task = await Task.findById(req.params.id).select('owner');
    if (!task) {
      return res.status(404).json({ error: 'Task not found' });
    }
    if (task.owner?.toString() !== req.user.sub) {
      return res.status(403).json({ error: 'Not allowed' });
    }
  } catch (err) {
    if (err.name === 'CastError') {
      return res.status(400).json({ error: 'Invalid ID format' });
    }
    console.error(err);
    return res.status(500).json({ error: 'Something went wrong' });
  }
  next();
}

// In-memory data store; resets every time the server restarts
let tasks = [
  { id: 1, title: 'Buy groceries', done: false },
  { id: 2, title: 'Walk the dog', done: true },
  { id: 3, title: 'Finish Express homework', done: false },
];

// List all tasks
router.get('/', requireAuth, async (req, res) => {
  const { done, sort = '-createdAt' } = req.query;
  const parsedPage = parseInt(req.query.page, 10);
  const parsedLimit = parseInt(req.query.limit, 10);
  const page = parsedPage >= 1 ? parsedPage : 1;
  const limit = parsedLimit >= 1 ? Math.min(parsedLimit, 100) : 20;
  const skip = (page - 1) * limit;
  try {
    if (done === undefined) {
      return res.json(await Task.find({ owner: req.user.sub }).sort(sort).limit(limit).skip(skip).populate('owner'));
    }
    if (done !== 'true' && done !== 'false') {
      return res.status(400).json({ error: "done must be 'true' or 'false'" });
    }
    res.json(await Task.find({ done, owner: req.user.sub }).sort(sort).limit(limit).skip(skip).populate('owner'));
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

// Get one task by id
router.get('/:id', requireAuth, async (req, res) => {
  try {
    const task = await Task.findById(req.params.id).populate('owner');
    if (!task) {
      return res.status(404).json({ error: 'Task not found' });
    }
    // owner is populated, so compare its _id; a deleted owner (null) is not a match
    if (task.owner?._id?.toString() !== req.user.sub) {
      return res.status(403).json({ error: 'Not allowed' });
    }
    res.json(task);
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

// Create a task from the request body
router.post('/', requireAuth, async (req, res) => {
  // owner comes from the verified token, never from the request body
  const { title } = req.body ?? {};
  if (title === undefined || title === null) {
    return res.status(400).json({ error: 'Title is required' });
  }
  if (typeof title !== 'string') {
    return res.status(400).json({ error: 'Title must be a string' });
  }
  const trimmedLength = title.trim().length;
  if (trimmedLength < 1) {
    return res.status(400).json({ error: 'Title cannot be empty' });
  }
  if (trimmedLength > 200) {
    return res.status(400).json({ error: 'Title must be 200 characters or fewer' });
  }
  try {
    const task = await Task.create({ title: title.trim(), owner: req.user.sub });
    res.status(201).json(task);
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

// Update a task by id
router.put('/:id', requireAuth, requireTaskOwner, async (req, res) => {
  const { title, done } = req.body ?? {};
  if (title !== undefined) {
    if (typeof title !== 'string') {
      return res.status(400).json({ error: 'Title must be a string' });
    }
    const trimmedLength = title.trim().length;
    if (trimmedLength < 1) {
      return res.status(400).json({ error: 'Title cannot be empty' });
    }
    if (trimmedLength > 200) {
      return res.status(400).json({ error: 'Title must be 200 characters or fewer' });
    }
  }
  const update = {};
  if (title !== undefined) update.title = title.trim();
  if (typeof done === 'boolean') update.done = done;
  try {
    const task = await Task.findByIdAndUpdate(req.params.id, update, {
      returnDocument: 'after',
      runValidators: true,
    });
    if (!task) {
      return res.status(404).json({ error: 'Task not found' });
    }
    res.json(task);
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

// Delete a task by id
router.delete('/:id', requireAuth, requireTaskOwner, async (req, res) => {
  try {
    const task = await Task.findByIdAndDelete(req.params.id);
    if (!task) {
      return res.status(404).json({ error: 'Task not found' });
    }
    res.json({ message: 'Task deleted', task });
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

// Upload an image for a task: requireAuth → requireTaskOwner → multer → handler
router.post('/:id/image', requireAuth, requireTaskOwner, uploadImage, async (req, res) => {
  if (req.fileValidationError) {
    return res.status(400).json({ error: req.fileValidationError });
  }
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded. Send an image in a field named "image".' });
  }
  try {
    // Saves the FILE: writes the bytes to storage and returns its URL
    const imageUrl = await storeFile(req.file.buffer, req.file.originalname);

    // Saves the URL: stores it on the task in MongoDB
    const task = await Task.findByIdAndUpdate(
      req.params.id,
      { imageUrl },
      { returnDocument: 'after', runValidators: true }
    );
    if (!task) {
      return res.status(404).json({ error: 'Task not found' });
    }
    res.json(task);
  } catch (err) {
    if (err.name === 'UnsupportedFileTypeError') {
      return res.status(400).json({ error: 'File name must end in .jpg, .jpeg, .png, .gif or .webp' });
    }
    console.error(err);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

export default router;
