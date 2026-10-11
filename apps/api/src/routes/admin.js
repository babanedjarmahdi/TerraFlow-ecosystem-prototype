'use strict';

// Admin surface: live DB-change push (Server-Sent Events) and the cover
// pre-warm trigger. Also owns the background variant pre-warm worker and the
// SSE broadcaster so the rest of the app can pre-warm / broadcast without
// knowing socket details.

const fs = require('fs');
const {
  ensureVariant, hasVariant, SIZE_KEYS,
} = require('../images');
const { requireApiAuth } = require('../auth');
const { getProperties, setDbListener } = require('../store/properties');
const { collectPhotosRecursive } = require('../photoTree');

const properties = getProperties();

// ── Live DB-change push (Server-Sent Events) ────────
// Every browser tab subscribes to /api/events and re-fetches /api/properties the
// moment the database changes — whether that change comes from this server's own
// API (saveProperties), from the import monitor rewriting properties.json, or
// from a sync peer. The 30s client poll stays as a connectivity failsafe; the
// push makes rebuilds/imports appear instantly.
const sseClients = new Set();
let notifyTimer = null;
function broadcastDbChange() {
  if (notifyTimer) return;
  notifyTimer = setTimeout(() => {
    notifyTimer = null;
    const frame = `event: db\ndata: ${JSON.stringify({ updatedAt: new Date().toISOString(), count: properties.length })}\n\n`;
    for (const res of sseClients) {
      try { res.write(frame); } catch (_) { sseClients.delete(res); }
    }
  }, 800); // coalesce: an API save + its own mtime recheck = one notification
}
setDbListener(broadcastDbChange); // store.saveProperties() → live SSE push

// ── Background pre-warm ──────────────────────────────
// Generate the responsive WebP variants (sm + md + lg) for every property cover
// so the grid and first modal open are instant. Runs on boot and can be
// re-triggered via POST /api/cache/prewarm after new photos arrive.
function prewarmCache() {
  let done = 0, failed = 0, skipped = 0;
  for (const p of properties) {
    if (!p.photosDir || !fs.existsSync(p.photosDir)) { skipped++; continue; }
    let photos;
    try { photos = collectPhotosRecursive(p.photosDir); } catch (_) { photos = []; }
    if (photos.length === 0) { skipped++; continue; }
    const fp = photos[0];
    const alreadyWarm = SIZE_KEYS.every(k => hasVariant(fp, k));
    if (alreadyWarm) { done++; continue; }
    (async () => {
      try {
        await Promise.all(SIZE_KEYS.map(k => ensureVariant(fp, k)));
        done++;
      } catch (_) {
        failed++;
      }
    })();
  }
  const check = setInterval(() => {
    const remaining = properties.filter(p => p.photosDir && fs.existsSync(p.photosDir)).length;
    if (done + failed >= Math.max(0, remaining - skipped)) {
      clearInterval(check);
      console.log(`[CACHE] pre-warm finished: ${done} ok, ${failed} failed, ${skipped} empty`);
    }
  }, 2000);
  console.log(`[CACHE] pre-warming covers for ${Math.max(0, properties.length - skipped)} properties…`);
}

function register(app) {
  app.get('/api/events', requireApiAuth, (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    res.write('retry: 3000\n\n');
    sseClients.add(res);
    const heartbeat = setInterval(() => {
      try { res.write(': ping\n\n'); } catch (_) { sseClients.delete(res); clearInterval(heartbeat); }
    }, 25000);
    req.on('close', () => { sseClients.delete(res); clearInterval(heartbeat); });
    if (req.socket) req.socket.setTimeout(0);
    console.log(`[SSE] client connected (${sseClients.size} total)`);
  });

  // Re-generate missing cache entries for every property cover (thumbs + web).
  app.post('/api/cache/prewarm', requireApiAuth, (req, res) => {
    prewarmCache();
    res.json({ started: true, properties: properties.length });
  });
}

module.exports = { register, broadcastDbChange, prewarmCache };