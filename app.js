import express from 'express';
import cors from 'cors';
import morgan from 'morgan';
import { requestTimer } from './middleware/logger.js';
import { errorHandler } from './middleware/errorHandler.js';
import tasksRouter from './routes/tasks.js';
import usersRouter from './routes/users.js';
import authRouter from './routes/auth.js';
import { UPLOADS_DIR } from './services/storage.js';

// Only the frontend's origin may call this API from a browser.
// CLIENT_URL is read on each request, not when this file loads: server.js
// imports app.js before loadConfig() has loaded .env.
const corsOptions = {
  origin(origin, callback) {
    const allowedOrigin = process.env.CLIENT_URL || 'http://localhost:3000';
    callback(null, origin === allowedOrigin ? origin : false);
  },
};

const app = express();
app.use(morgan('dev'));
app.use(requestTimer);
app.use(cors(corsOptions));
app.use(express.json());

// Serves uploaded files at /uploads/<name>. nosniff makes browsers trust the
// file's image type instead of guessing, so an upload can't run as a web page.
app.use('/uploads', express.static(UPLOADS_DIR, {
  setHeaders(res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
  },
}));

app.get('/api/hello', (req, res) => {
  res.json({ message: 'hello' });
});

app.get('/api/time', (req, res) => {
  res.json({ now: new Date().toISOString() });
});

// Current weather for ?city=..., fetched server-side so the API key never reaches the browser
app.get('/api/weather', async (req, res) => {
  const { city } = req.query;
  if (typeof city !== 'string' || city.trim() === '') {
    return res.status(400).json({ error: 'city query parameter is required, e.g. /api/weather?city=London' });
  }

  // Read here, not at the top of the file: .env is loaded after app.js is imported
  const apiKey = process.env.OWM_KEY;
  if (!apiKey) {
    console.error('GET /api/weather: OWM_KEY is not set');
    return res.status(500).json({ error: 'Something went wrong' });
  }

  const url =
    'https://api.openweathermap.org/data/2.5/weather' +
    `?q=${encodeURIComponent(city.trim())}` +
    `&appid=${encodeURIComponent(apiKey)}` +
    '&units=imperial';

  try {
    // Never log `url`: it contains the API key
    const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (response.status === 404) {
      return res.status(404).json({ error: 'City not found' });
    }
    if (!response.ok) {
      console.error(`GET /api/weather: OpenWeatherMap responded ${response.status}`);
      return res.status(502).json({ error: 'Weather service unavailable' });
    }

    const data = await response.json();
    res.json({
      city: data.name,
      temperature: data.main?.temp,
      description: data.weather?.[0]?.description ?? '',
    });
  } catch (err) {
    // Log only the error type, not err.message, so nothing about the request leaks into logs
    console.error(`GET /api/weather: request failed (${err.name})`);
    res.status(502).json({ error: 'Weather service unavailable' });
  }
});

app.use('/tasks', tasksRouter);
app.use('/users', usersRouter);
app.use('/', authRouter);

// Error handler: must stay after all routes
app.use(errorHandler);

export default app;
