// Logs each incoming request as: [timestamp] METHOD path
export function requestTimer(req, res, next) {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`);
  next();
}
