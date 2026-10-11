// TerraFlow Gallery — HTTP/media layer for serving photo bytes.
// Size aliases, file resolution (with traversal protection), HTTP caching /
// conditional requests, MIME mapping and the cache-busting photo stamp.

const fs = require('fs');
const path = require('path');
const { PHOTO_ROOTS } = require('./config');
const { collectPhotosRecursive } = require('./photoTree');

// HTTP size tokens → variant keys. Backward-compatible: thumb→sm, web→md.
const SIZE_ALIASES = { thumb: 'sm', web: 'md', sm: 'sm', md: 'md', lg: 'lg' };
function normalizeSize(raw) {
  const k = String(raw || 'md').toLowerCase();
  return SIZE_ALIASES[k] || 'md';
}

// Latest photo mtime of a property (cheap TTL-cached) — used as a cache-busting
// stamp on photo URLs so dropped photos appear without clearing the browser cache.
// The photoStamp TTL is deliberately long (60s): /api/properties is polled every
// 6s by the live-sync, and re-scanning every photo dir (collectPhotosRecursive +
// stat) on each poll would burn CPU for no user-visible benefit.
const photoStampTTL = 60000;
const photoStampCache = new Map();
function photoStampOf(p) {
  if (!p || !p.photosDir) return 0;
  const now = Date.now();
  const hit = photoStampCache.get(p.id);
  if (hit && now - hit.t < photoStampTTL) return hit.val;
  let val = 0;
  try {
    for (const f of collectPhotosRecursive(p.photosDir)) {
      const m = fs.statSync(f).mtimeMs;
      if (m > val) val = m;
    }
  } catch (_) {}
  photoStampCache.set(p.id, { t: now, val });
  return val;
}

// Resolve a property photo to an actual file on disk. `filename` may include a
// relative subpath (e.g. "logo/pic.jpg"); traversal outside photosDir is blocked,
// and the resolved file must sit under one of the allowed media roots (see
// PHOTO_ROOTS in config — the live tree plus the sold archive).
function resolvePhotoFile(prop, filename) {
  if (!prop || !prop.photosDir) return null;
  const rel = String(filename || '').replace(/\\/g, '/');
  const safe = path.normalize(rel);
  if (path.isAbsolute(safe) || safe === '..' || safe.startsWith('..' + path.sep)) return null;
  const resolved = path.resolve(prop.photosDir, safe);
  const underAllowedRoot = PHOTO_ROOTS.some((root) => {
    const rootResolved = path.resolve(root);
    return resolved === rootResolved || resolved.startsWith(rootResolved + path.sep);
  });
  if (!underAllowedRoot) return null;
  let st;
  try { st = fs.statSync(resolved); } catch (_) { return null; }
  if (!st.isFile()) return null;
  return resolved;
}

// Stream an image file with aggressive HTTP caching + conditional requests.
// Every photo URL is already version-busted by the client (?v=<photoStamp>),
// so a versioned response may be marked immutable for the browser cache.
// Non-versioned responses revalidate cheaply via ETag/Last-Modified (304).
function streamFile(res, filePath, contentType, opts = {}) {
  let st;
  try { st = fs.statSync(filePath); } catch (_) { return res.status(404).send('Not found'); }
  const etag = `"${Math.floor(st.mtimeMs).toString(16)}-${st.size.toString(16)}"`;
  const req = res.req;
  if (req) {
    const inm = String(req.headers['if-none-match'] || '').split(',').map(s => s.trim());
    if (inm.includes(etag) || inm.includes('*')) return res.status(304).end();
    const ims = req.headers['if-modified-since'];
    if (ims && st.mtimeMs) {
      const t = Date.parse(ims);
      if (isFinite(t) && Math.floor(st.mtimeMs / 1000) <= Math.floor(t / 1000)) return res.status(304).end();
    }
  }
  res.setHeader('Content-Type', contentType);
  res.setHeader('ETag', etag);
  if (st.mtime) res.setHeader('Last-Modified', new Date(st.mtime).toUTCString());
  const maxAge = opts.immutable ? 31536000 : 86400;
  res.setHeader('Cache-Control', `public, max-age=${maxAge}` + (opts.immutable ? ', immutable' : ''));
  fs.createReadStream(filePath).pipe(res);
}

// Drop the cached stamp for a property so the next /api/properties poll
// re-scans its photo dir. Used after photo mutations (cover/delete) so the
// browser cache-busting stamp changes immediately.
function invalidatePhotoStamp(propId) {
  if (propId) photoStampCache.delete(propId);
}

function mimeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return {
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
    '.png': 'image/png', '.webp': 'image/webp', '.heic': 'image/heic', '.heif': 'image/heic',
  }[ext] || 'application/octet-stream';
}

module.exports = {
  SIZE_ALIASES,
  normalizeSize,
  photoStampOf,
  invalidatePhotoStamp,
  resolvePhotoFile,
  streamFile,
  mimeFor,
};