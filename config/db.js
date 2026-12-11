import dotenv from 'dotenv';
import mongoose from 'mongoose';

// Loads .env into process.env and returns the app's config values.
export function loadConfig() {
  dotenv.config();
  return {
    port: process.env.PORT || 4000,
  };
}

// Connects to MongoDB using MONGODB_URI from .env.
// Call loadConfig() first so .env has been loaded.
export async function connectDB() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error('MongoDB connection skipped: MONGODB_URI is not set in .env');
    return;
  }
  try {
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
    console.log(`MongoDB connected: ${mongoose.connection.host}`);
  } catch (err) {
    console.error(`MongoDB connection failed: ${err.message}`);
  }
}
