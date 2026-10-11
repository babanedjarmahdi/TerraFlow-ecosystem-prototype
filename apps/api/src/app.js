'use strict';

// Express app assembly for the TerraFlow Gallery API.
// Builds the middleware stack + page routes, mounts the route modules, performs
// the one-time boot loads (properties, auth, branches, sync log, share tokens),
// and starts the properties.json auto-reload monitor + dev DB migration.

const express = require('express');
const fs = require('fs');
const path = require('path');
const {
  ROOT, PROPERTIES_FILE, DEFAULT_BRANCH,
  getGalleryPublicUrl,
} = require('./config');
const { init: initAuth, isAuthed, mountAuthRoutes } = require('./auth');
const { notFound, errorHandler } = require('./errors');
const { loadBranches } = require('./store/branches');
const {
  getProperties, loadProperties, saveProperties,
} = require('./store/properties');
const { loadSyncLog } = require('./store/syncLog');
const { loadShareTokens } = require('./store/shareTokens');
const adminRoutes = require('./routes/admin');
const { register: registerGallery } = require('./routes/gallery');
const { register: registerPhoto } = require('./routes/photo');
const { register: registerShare } = require('./routes/share');
const { register: registerSync } = require('./routes/sync');

const properties = getProperties();

const app = express();

// Security headers (safe, standard; no CSP — index.html relies on inline styles).
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

// Request log: one line per non-static request with status + duration.
app.use((req, res, next) => {
  if (req.path === '/') return next();
  const t0 = Date.now();
  res.on('finish', () => {
    if (req.path.startsWith('/app') || (req.path.startsWith('/assets/') && res.statusCode < 400)) return;
    console.log(`[HTTP] ${res.statusCode} ${req.method} ${req.originalUrl} ${Date.now() - t0}ms`);
  });
  next();
});

app.use(express.json());
// Do NOT auto-serve index.html for "/" — the gate handles it below.
app.use(express.static(path.join(ROOT, 'apps', 'web', 'public'), {
  index: false,
  setHeaders(res) { res.setHeader('Cache-Control', 'no-cache'); },  // always revalidate → no stale JS/CSS
}));

// ── Page routes ─────────────────────────────────────
app.get('/', (req, res) => {
  if (!isAuthed(req)) return res.redirect('/login');
  const indexPath = path.join(ROOT, 'apps', 'web', 'public', 'index.html');
  const html = fs.readFileSync(indexPath, 'utf8')
    .replace('__GALLERY_PUBLIC_URL__', getGalleryPublicUrl());
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.send(html);
});

mountAuthRoutes(app);

// ── Route modules ───────────────────────────────────
adminRoutes.register(app);
registerGallery(app);
registerPhoto(app);
registerShare(app);
registerSync(app);

// ── Terminal middleware: 404 + central error handler ──
app.use(notFound);
app.use(errorHandler);

// ── Boot: load runtime state ────────────────────────
loadProperties();
initAuth();
loadBranches();
loadSyncLog();
loadShareTokens();

// ── Auto-reload monitor ─────────────────────────────
// Reloads properties whenever import.js (the --watch pipeline) rewrites
// properties.json — e.g. a photo folder or an Excel row was added. Keeps the
// website live without a manual restart. Poll is cheapest and safe across
// Windows/Office file churn; fs.watch triggers an immediate recheck (only the
// poll actually loads, so a half-written file is never read).
let propsMtime = 0;
try { propsMtime = fs.statSync(PROPERTIES_FILE).mtimeMs; } catch (_) {}
function reloadIfChanged() {
  let m;
  try { m = fs.statSync(PROPERTIES_FILE).mtimeMs; } catch (_) { return; }
  if (m && m !== propsMtime) {
    const prev = properties.length;
    propsMtime = m;
    try { loadProperties(); } catch (e) {
      console.error('[DB] reload failed (will retry):', e.message);
      return;
    }
    console.log(`[DB] properties.json changed — reloaded ${properties.length} properties (was ${prev})`);
    adminRoutes.broadcastDbChange();
  }
}
setInterval(reloadIfChanged, 1500);
try { fs.watch(PROPERTIES_FILE, () => reloadIfChanged()); } catch (_) {}

// ── Dev DB migration ────────────────────────────────
// Ensure every property carries a branchId. Existing (local) properties become
// the default "central" branch until a real branch syncs in.
let migratedBranchId = false;
for (const p of properties) {
  if (!p.branchId) { p.branchId = DEFAULT_BRANCH.id; migratedBranchId = true; }
}
if (migratedBranchId) {
  saveProperties();
  console.log('[SYNC] Migrated existing properties to branchId =', DEFAULT_BRANCH.id);
}

module.exports = { app };