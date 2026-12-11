import jwt from 'jsonwebtoken';

// Protects a route: expects "Authorization: Bearer <token>". On success the
// decoded token payload ({ sub, email, role, iat, exp }) is put on req.user.
export function requireAuth(req, res, next) {
  const header = req.headers.authorization;
  if (!header) {
    return res.status(401).json({ error: 'Authorization header is missing' });
  }

  const [scheme, token, ...rest] = header.trim().split(/\s+/);
  if (scheme.toLowerCase() !== 'bearer' || !token || rest.length > 0) {
    return res.status(401).json({ error: 'Authorization header must be in the format: Bearer <token>' });
  }

  // A missing secret is a server setup problem, not the caller's fault
  if (!process.env.JWT_SECRET) {
    console.error('requireAuth: JWT_SECRET is not set');
    return res.status(500).json({ error: 'Something went wrong' });
  }

  try {
    // Only accept HS256, the algorithm /login signs with
    req.user = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Token has expired. Please log in again.' });
    }
    return res.status(401).json({ error: 'Token is invalid' });
  }

  next();
}
