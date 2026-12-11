// Error handler: must be registered after all routes. Logs the full error
// on the server but sends the caller only a generic message.
// Express spots error handlers by their four arguments, so keep `next`.
export function errorHandler(err, req, res, next) {
  console.error(err);
  res.status(500).json({ error: 'Something went wrong. Please try again later.' });
}
