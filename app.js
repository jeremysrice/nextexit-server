import express from 'express';
import cors from 'cors';
import morgan from 'morgan';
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

app.use('/stops', stopsRouter);
app.use('/', authRouter);

// Error handler: must stay after all routes
app.use(errorHandler);

export default app;
