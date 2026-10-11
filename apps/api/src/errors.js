// TerraFlow Gallery — error handling primitives.
// Express 4 does not catch rejected promises: asyncRoute bridges that gap. The
// central errorHandler keeps every API failure a consistent JSON `{ error }`.

class HttpError extends Error {
  constructor(status, message) {
    super(message || ('HTTP ' + status));
    this.status = status;
  }
}

function isHttpError(e) {
  return e instanceof HttpError;
}

// Wrap an async handler so rejections reach the central error handler instead
// of crashing the process or hanging the request.
function asyncRoute(fn) {
  return (req, res, next) =>
    Promise.resolve(fn(req, res, next)).catch(next);
}

// Fallback 404 for unmatched routes (API → JSON, page → text).
function notFound(req, res) {
  res.status(404);
  if (String(req.path || '').startsWith('/api/')) return res.json({ error: 'Not found' });
  return res.send('Not found');
}

// Central error handler — registered last; keeps the response shape consistent.
function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);
  let status = 500;
  if (isHttpError(err)) status = err.status;
  else if (err && Number.isFinite(err.statusCode) && err.statusCode >= 400) status = err.statusCode;

  const message = (err && err.message) || 'Internal error';
  if (status >= 500) {
    console.error('[ERR] ' + (req && req.method) + ' ' + (req && req.originalUrl));
    if (err && err.stack) console.error(err.stack);
  }
  if (String((req && req.path) || '').startsWith('/api/')) {
    return res.status(status).json({ error: message });
  }
  return res.status(status).send(message);
}

module.exports = { HttpError, isHttpError, asyncRoute, notFound, errorHandler };