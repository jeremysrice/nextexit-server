import express from 'express';
import cors from 'cors';
import morgan from 'morgan';
import { rateLimit } from 'express-rate-limit';
import { requestTimer } from './middleware/logger.js';
import { errorHandler } from './middleware/errorHandler.js';
import stopsRouter from './routes/stops.js';
import authRouter from './routes/auth.js';

// Only the frontend's origin may call this API from a browser.
// CLIENT_URL is read on each request, not when this file loads: server.js
// imports app.js before loadConfig() has loaded .env.
const corsOptions = {
  origin(origin, callback) {
    const allowedOrigin = process.env.CLIENT_URL || 'http://localhost:3000';
    callback(null, origin === allowedOrigin ? origin : false);
  },
};

// Geoapify place categories (https://apidocs.geoapify.com/docs/places/) and the
// stop type each becomes. Checked in this order; a category also matches its
// subcategories, e.g. catering.fast_food.burger is fast_food.
// rest_area and travel_center have no Geoapify category, so they're not asked for.
const PLACE_CATEGORIES = [
  ['service.vehicle.fuel', 'gas'],
  ['catering.fast_food', 'fast_food'],
  ['catering.restaurant', 'restaurant'],
  ['amenity.toilet', 'restroom'],
];
const NEARBY_RADIUS_METERS = 5000;
const NEARBY_LIMIT = 20;

// Plain decimal numbers only, like 41.25 or -95.9: no "0x10", "1e3", or blanks
const COORDINATE_PATTERN = /^-?\d+(\.\d+)?$/;

// Returns the number, or null if the value isn't a number within ±limit
function parseCoordinate(value, limit) {
  if (typeof value !== 'string' || !COORDINATE_PATTERN.test(value.trim())) return null;
  const number = Number(value.trim());
  return Math.abs(number) <= limit ? number : null;
}

// The stop type for a place's Geoapify categories, or null if none match
function stopTypeFor(categories) {
  for (const [category, type] of PLACE_CATEGORIES) {
    if (categories.some((c) => c === category || c.startsWith(`${category}.`))) return type;
  }
  return null;
}

// 30 requests per IP per minute, set up the same way as the login limiter
const nearbyLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many requests. Please wait a minute and try again.' },
});

const app = express();
app.set('trust proxy', 1);
app.use(morgan('dev'));
app.use(requestTimer);
app.use(cors(corsOptions));
app.use(express.json());

app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok' });
});

app.get('/api/hello', (req, res) => {
  res.json({ message: 'hello' });
});

app.get('/api/time', (req, res) => {
  res.json({ now: new Date().toISOString() });
});

// Places near ?lat=&lon=, looked up server-side so the Geoapify key never reaches the browser
app.get('/api/nearby', nearbyLimiter, async (req, res) => {
  const lat = parseCoordinate(req.query.lat, 90);
  const lon = parseCoordinate(req.query.lon, 180);
  if (lat === null || lon === null) {
    return res.status(400).json({ error: 'lat and lon must be numbers, e.g. /api/nearby?lat=41.25&lon=-95.93' });
  }

  // Read here, not at the top of the file: .env is loaded after app.js is imported
  const apiKey = process.env.GEOAPIFY_KEY;
  if (!apiKey) {
    console.error('GET /api/nearby: GEOAPIFY_KEY is not set');
    return res.status(500).json({ error: 'Something went wrong' });
  }

  // Geoapify wants longitude first
  const params = new URLSearchParams({
    categories: PLACE_CATEGORIES.map(([category]) => category).join(','),
    filter: `circle:${lon},${lat},${NEARBY_RADIUS_METERS}`,
    bias: `proximity:${lon},${lat}`,
    limit: String(NEARBY_LIMIT),
    apiKey,
  });

  try {
    // Never log this URL: it contains the API key
    const response = await fetch(`https://api.geoapify.com/v2/places?${params}`, {
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) {
      console.error(`GET /api/nearby: Geoapify responded ${response.status}`);
      return res.status(502).json({ error: 'Places service unavailable.' });
    }

    const data = await response.json();
    const features = Array.isArray(data?.features) ? data.features : [];
    const places = features
      .map((feature) => feature?.properties ?? {})
      .map((p) => ({
        name: p.name ?? null,
        type: stopTypeFor(Array.isArray(p.categories) ? p.categories : []),
        address: p.formatted ?? null,
        latitude: p.lat,
        longitude: p.lon,
        distanceKm: typeof p.distance === 'number' ? Math.round(p.distance / 10) / 100 : null,
      }))
      .filter((p) => p.type !== null && Number.isFinite(p.latitude) && Number.isFinite(p.longitude));

    res.json(places);
  } catch (err) {
    // Log only the error type: the message could include the request URL, which has the key
    console.error(`GET /api/nearby: request failed (${err.name})`);
    res.status(502).json({ error: 'Places service unavailable.' });
  }
});

app.use('/stops', stopsRouter);
app.use('/', authRouter);

// Error handler: must stay after all routes
app.use(errorHandler);

export default app;
