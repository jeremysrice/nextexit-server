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
// Motorway exits, looked up on Overpass (OpenStreetMap) alongside the places to give each place its nearest exit number.
// If the main server fails or times out, the fallback is tried once.
const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
const OVERPASS_FALLBACK_URL = 'https://overpass.private.coffee/api/interpreter';
const OVERPASS_TIMEOUT_MS = 15000;
// How long /api/nearby waits for exits that aren't cached before sending places with exit null
const EXIT_WAIT_MS = 1500;
const EXIT_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const EXIT_CACHE_MAX_AREAS = 500;
const EARTH_RADIUS_KM = 6371;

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

// An exit's number as text, from an Overpass node's ref tag, or null if it has none
function exitNumber(tags) {
  const ref = tags?.ref;
  if (typeof ref === 'string' && ref.trim() !== '') return ref.trim();
  return null;
}

// Straight-line (great-circle) distance in km between two lat/lon points
function distanceKm(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(a));
}

// The number of the exit closest to a place, or null if there are no exits or that exit has no number
function nearestExitNumber(place, exits) {
  let nearest = null;
  let nearestKm = Infinity;
  for (const exit of exits) {
    const km = distanceKm(place.latitude, place.longitude, exit.latitude, exit.longitude);
    if (km < nearestKm) {
      nearest = exit;
      nearestKm = km;
    }
  }
  return nearest ? nearest.number : null;
}

// One Overpass attempt. Returns the exits, or null on any failure. Never throws.
// lat and lon are already validated numbers, so they're safe to put in the query.
// label is 'main' or 'fallback', so logs never need the URL.
async function fetchExitsFrom(url, label, lat, lon) {
  const query =
    `[out:json][timeout:${OVERPASS_TIMEOUT_MS / 1000}];` +
    `node["highway"="motorway_junction"]["ref"](around:${NEARBY_RADIUS_METERS},${lat},${lon});` +
    `out;`;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'NextExit-server' },
      body: new URLSearchParams({ data: query }),
      signal: AbortSignal.timeout(OVERPASS_TIMEOUT_MS),
    });
    if (!response.ok) {
      console.error(`GET /api/nearby: Overpass ${label} responded ${response.status}`);
      return null;
    }
    const data = await response.json();
    // Overpass can answer 200 with a remark instead of full results, e.g. when its own timeout hits
    if (!Array.isArray(data?.elements) || data.remark) {
      console.error(`GET /api/nearby: Overpass ${label} returned no usable result`);
      return null;
    }
    return data.elements
      .map((node) => ({ number: exitNumber(node?.tags), latitude: node?.lat, longitude: node?.lon }))
      .filter((e) => Number.isFinite(e.latitude) && Number.isFinite(e.longitude));
  } catch (err) {
    // Log only the error type, never the URL or the message
    console.error(`GET /api/nearby: Overpass ${label} request failed (${err.name})`);
    return null;
  }
}

// Exits around a point: the main server, then the fallback once.
// Never throws: returns null if both fail, so the caller knows not to cache.
async function fetchExits(lat, lon) {
  return (
    (await fetchExitsFrom(OVERPASS_URL, 'main', lat, lon)) ??
    (await fetchExitsFrom(OVERPASS_FALLBACK_URL, 'fallback', lat, lon))
  );
}

// Exits by area: the key is the search point rounded to 2 decimals (about 1 km).
// A Map keeps insertion order, so its first key is the oldest area.
const exitCache = new Map(); // key -> { exits, expiresAt }
// Lookups still running, by area, so one area never has two at once
const exitLookups = new Map(); // key -> Promise of exits

// The cached exits for an area, or null if there are none or they've expired
function cachedExits(key) {
  const entry = exitCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    exitCache.delete(key);
    return null;
  }
  return entry.exits;
}

// Stores an area's exits, dropping the oldest areas past EXIT_CACHE_MAX_AREAS
function cacheExits(key, exits) {
  exitCache.delete(key);
  exitCache.set(key, { exits, expiresAt: Date.now() + EXIT_CACHE_TTL_MS });
  while (exitCache.size > EXIT_CACHE_MAX_AREAS) {
    exitCache.delete(exitCache.keys().next().value);
  }
}

// Exits for /api/nearby, never waiting more than EXIT_WAIT_MS.
// Never throws: resolves [] if the exits aren't ready in time. A slow lookup keeps
// running in the background and fills the cache for the next request.
async function exitsFor(lat, lon) {
  const roundedLat = Math.round(lat * 100) / 100;
  const roundedLon = Math.round(lon * 100) / 100;
  const key = `${roundedLat},${roundedLon}`;

  const cached = cachedExits(key);
  if (cached !== null) return cached;

  let lookup = exitLookups.get(key);
  if (!lookup) {
    // Searched around the rounded point, so the cached exits fit every search in the area
    lookup = fetchExits(roundedLat, roundedLon)
      .then((exits) => {
        if (exits !== null) cacheExits(key, exits); // only successful results are cached
        return exits ?? [];
      })
      .catch(() => [])
      .finally(() => exitLookups.delete(key));
    exitLookups.set(key, lookup);
  }

  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve([]), EXIT_WAIT_MS);
  });
  try {
    return await Promise.race([lookup, timeout]);
  } finally {
    clearTimeout(timer);
  }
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

  // From the cache, or Overpass for at most EXIT_WAIT_MS. Started now so it runs at the same time as the places call below.
  const exitsPromise = exitsFor(lat, lon);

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

    const exits = await exitsPromise;
    res.json(places.map((place) => ({ ...place, exit: nearestExitNumber(place, exits) })));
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
