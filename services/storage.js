import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Local folder for uploaded files: first-server/uploads
export const UPLOADS_DIR = fileURLToPath(new URL('../uploads/', import.meta.url));

// Extensions that may be stored. SVG is left out because it can contain scripts.
const ALLOWED_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp']);

// Saves a file and returns a URL that opens it in a browser.
// This is the only function that knows where files go: to move to S3 or
// Cloudinary later, change its body and keep the same signature.
// `filename` is only a hint: its extension is checked and kept, but the
// saved name is always a new random one made here on the server.
export async function storeFile(buffer, filename) {
  const extension = path.extname(filename ?? '').toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(extension)) {
    const err = new Error('Unsupported file type');
    err.name = 'UnsupportedFileTypeError';
    throw err;
  }

  const savedName = `${randomUUID()}${extension}`;
  await mkdir(UPLOADS_DIR, { recursive: true });
  await writeFile(path.join(UPLOADS_DIR, savedName), buffer, { flag: 'wx' }); // 'wx': never overwrite

  const baseUrl = process.env.SERVER_URL || `http://localhost:${process.env.PORT || 4000}`;
  return `${baseUrl}/uploads/${savedName}`;
}
