'use strict';

// Photo serving routes: optimized JPEG variants (on-demand via images.js) and
// original-byte downloads. Handles the cover shortcut, responsive sizes and the
// catch-all relative subpath (e.g. "logo/pic.jpg").

const fs = require('fs');
const path = require('path');
const { PHOTO_ROOTS } = require('../config');
const { requireApiAuth } = require('../auth');
const { getProperties } = require('../store/properties');
const { resolvePhotoFile, normalizeSize, streamFile, mimeFor } = require('../media');
const { ensureVariant } = require('../images');
const { sourcePhotoList } = require('../photoTree');

const properties = getProperties();

function register(app) {
  // Serve an optimized photo.
  // - default            → responsive JPEG variant (sm 400 / md 800 / lg 1600)
  // - ?size=thumb        → thumbnail (400px) for cards / thumbnail strip
  // filename may be a relative subpath ("logo/pic.jpg"), hence the catch-all route.
  app.get('/api/photo/:propertyId/*', requireApiAuth, async (req, res) => {
    const prop = properties.find(p => p.id === req.params.propertyId);
    const filePath = resolvePhotoFile(prop, req.params[0]);
    if (!filePath) return res.status(404).send('Not found');

    const size = normalizeSize(req.query.size);
    try {
      const cached = await ensureVariant(filePath, size);
      return streamFile(res, cached, 'image/jpeg', { immutable: !!req.query.v });
    } catch (e) {
      // Could not optimize (e.g. corrupt HEIC) → fall back to the original bytes
      return streamFile(res, filePath, mimeFor(filePath), { immutable: !!req.query.v });
    }
  });

  // Cover thumbnail shortcut (first photo of the property) — for property cards.
  // Honors ?size= for responsive srcset (defaults to sm, the card thumbnail).
  app.get('/api/photo/:propertyId', requireApiAuth, async (req, res) => {
    const prop = properties.find(p => p.id === req.params.propertyId);
    if (!prop || !prop.photosDir) return res.status(404).send('No photos');
    const dir = prop.photosDir;
    if (!fs.existsSync(dir)) return res.status(404).send('No photos');

    const photos = sourcePhotoList(prop);
    if (photos.length === 0) return res.status(404).send('No photos');

    const coverRel = prop.coverPhoto && photos.includes(prop.coverPhoto)
      ? prop.coverPhoto
      : photos[0];
    const filePath = path.join(prop.photosDir, coverRel);
    const resolved = path.resolve(filePath);
    const underAllowedRoot = PHOTO_ROOTS.some((root) => {
      const rootResolved = path.resolve(root);
      return resolved === rootResolved || resolved.startsWith(rootResolved + path.sep);
    });
    if (!underAllowedRoot) return res.status(403).send('Forbidden');

    const size = normalizeSize(req.query.size || 'sm');
    try {
      const cached = await ensureVariant(filePath, size);
      return streamFile(res, cached, 'image/jpeg', { immutable: true });
    } catch (e) {
      return streamFile(res, filePath, mimeFor(filePath), { immutable: true });
    }
  });

  // Download the ORIGINAL photo (never the optimized version).
  // filename may be a relative subpath, hence the catch-all route.
  app.get('/api/original/:propertyId/*', requireApiAuth, (req, res) => {
    const prop = properties.find(p => p.id === req.params.propertyId);
    const filePath = resolvePhotoFile(prop, req.params[0]);
    if (!filePath) return res.status(404).send('Not found');

    const safe = path.basename(filePath);
    const enc = encodeURIComponent(safe).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16));
    res.setHeader('Content-Disposition', `attachment; filename="${safe}"; filename*=UTF-8''${enc}`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Type', mimeFor(filePath));
    fs.createReadStream(filePath).pipe(res);
  });
}

module.exports = { register };