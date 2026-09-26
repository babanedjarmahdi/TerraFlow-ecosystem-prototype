// TerraFlow Gallery — Express server (Central Gallery + Branch Sync)
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');

const app = express();
const PORT = Number(process.env.PORT || 3001);
const PHOTO_ROOT = 'D:\\GPT immobilier\\صور وفيديوهات';
const ROOT = path.join(__dirname, '..', '..', '..');
const DATA_DIR = path.join(ROOT, 'data');
const PROPERTIES_FILE = path.join(DATA_DIR, 'properties.json');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const AUTH_FILE = path.join(DATA_DIR, 'auth.json');
const CACHE_DIR = path.join(DATA_DIR, 'photo-cache');
const THUMB_DIR = path.join(CACHE_DIR, 'thumbnails');
const WEB_DIR = path.join(CACHE_DIR, 'web');
const BRANCHES_FILE = path.join(DATA_DIR, 'branches.json');
const SYNC_LOG_FILE = path.join(DATA_DIR, 'sync-log.json');
const MANUAL_MATCHES_FILE = path.join(DATA_DIR, 'manual-matches.json');
const OVERRIDES_FILE = path.join(DATA_DIR, 'overrides.json');
const TRASH_FILE = path.join(DATA_DIR, 'trash.json');
const TRASH_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const SHARE_TOKENS_FILE = path.join(DATA_DIR, 'share-tokens.json');

// Resolve GALLERY_PUBLIC_URL at request time (so config file path works regardless of CWD)
function getGalleryPublicUrl() {
  let url = process.env.GALLERY_PUBLIC_URL || '';
  if (!url) {
    const configPath = path.join(DATA_DIR, 'gallery-config.json');
    console.log('[CONFIG] Reading config from:', configPath);
    console.log('[CONFIG] DATA_DIR:', DATA_DIR);
    try {
      const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      url = cfg.publicUrl || '';
    } catch (e) {
      console.log('[CONFIG] Failed to read config:', configPath, e.message);
    }
  }
  const finalUrl = url || 'https://desktop-tnjs54f.tail98aba6.ts.net';
  console.log('[CONFIG] GALLERY_PUBLIC_URL =', finalUrl);
  return finalUrl;
}

app.use(express.json());
// Do NOT auto-serve index.html for "/" — the gate handles it below.
app.use(express.static(path.join(ROOT, 'apps', 'web', 'public'), {
  index: false,
  setHeaders(res) { res.setHeader('Cache-Control', 'no-cache'); },  // always revalidate → no stale JS/CSS
}));

// ── Passcode authentication (simple shared office code) ──

let PASSCODE = '2026';
const SESSION_TOKENS = new Set();
const TOKEN_TTL = 1000 * 60 * 60 * 24 * 30; // 30 days

function loadAuth() {
  try {
    if (fs.existsSync(AUTH_FILE)) {
      const a = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8'));
      if (a && a.passcode) PASSCODE = String(a.passcode);
    }
  } catch (e) {
    console.error('[AUTH] Could not read auth.json:', e.message);
  }
  if (!fs.existsSync(AUTH_FILE)) {
    fs.writeFileSync(AUTH_FILE, JSON.stringify({ passcode: PASSCODE }, null, 2), 'utf8');
  }
}

function newToken() {
  return crypto.randomBytes(24).toString('hex');
}

function getCookie(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const kv = part.trim().split('=');
    if (kv[0] === name) return decodeURIComponent(kv.slice(1).join('='));
  }
  return null;
}

const sessionExpiry = {};

function isAuthed(req) {
  const tok = getCookie(req, 'tf_session');
  if (!tok || !SESSION_TOKENS.has(tok)) return false;
  const exp = sessionExpiry[tok];
  if (!exp || exp < Date.now()) {
    SESSION_TOKENS.delete(tok);
    delete sessionExpiry[tok];
    return false;
  }
  return true;
}

function requireApiAuth(req, res, next) {
  if (isAuthed(req)) return next();
  return res.status(401).json({ error: 'auth required' });
}

loadAuth();

// ── Branch registry + sync-agent authentication ──────
// The branch sync agent authenticates with a secret (not the employee passcode).
// Kept simple for the MVP: a shared SYNC_KEY in data/auth.json.

let SYNC_KEY = '';
let branches = [];

function loadSyncConfig() {
  try {
    if (fs.existsSync(AUTH_FILE)) {
      const a = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8'));
      if (a && a.syncKey) SYNC_KEY = String(a.syncKey);
    }
  } catch (e) {
    console.error('[SYNC] Could not read syncKey:', e.message);
  }
  if (!SYNC_KEY) {
    SYNC_KEY = crypto.randomBytes(24).toString('hex');
    const a = { passcode: PASSCODE, syncKey: SYNC_KEY };
    fs.writeFileSync(AUTH_FILE, JSON.stringify(a, null, 2), 'utf8');
    console.log('[SYNC] Generated new syncKey (written to data/auth.json)');
  }
  try {
    if (fs.existsSync(BRANCHES_FILE)) {
      const b = JSON.parse(fs.readFileSync(BRANCHES_FILE, 'utf8'));
      if (Array.isArray(b)) branches = b;
    }
  } catch (e) {
    console.error('[SYNC] Could not read branches:', e.message);
  }
}

function saveBranches() {
  fs.writeFileSync(BRANCHES_FILE, JSON.stringify(branches, null, 2), 'utf8');
}

function requireSyncAuth(req, res, next) {
  // Header: Authorization: Bearer <syncKey>
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : String(req.query.key || '');
  if (SYNC_KEY && token && token === SYNC_KEY) return next();
  return res.status(401).json({ error: 'sync auth required' });
}

// Registered branches (branchId -> branch record). If a branch is unknown and
// its payload carries a name, we auto-register it — keeps the MVP frictionless.
function registerBranch(branchId, branchName) {
  const existing = branches.find(b => b.id === branchId);
  if (!existing) {
    branches.push({ id: branchId, name: branchName || branchId, firstSeenAt: new Date().toISOString() });
  } else if (branchName && existing.name !== branchName) {
    existing.name = branchName;
  }
  saveBranches();
}

// ── Sync log (append-only, simple) ───────────────────
// Cap the in-memory + on-disk log to the most recent N entries.
const SYNC_LOG_CAP = 500;
let syncLog = [];

function loadSyncLog() {
  try {
    if (fs.existsSync(SYNC_LOG_FILE)) {
      const l = JSON.parse(fs.readFileSync(SYNC_LOG_FILE, 'utf8'));
      if (Array.isArray(l)) syncLog = l;
    }
  } catch (_) {}
}

function appendSyncLog(entry) {
  syncLog.push(entry);
  if (syncLog.length > SYNC_LOG_CAP) syncLog = syncLog.slice(-SYNC_LOG_CAP);
  try {
    fs.writeFileSync(SYNC_LOG_FILE, JSON.stringify(syncLog, null, 2), 'utf8');
  } catch (_) {}
}

// ── Page routes ─────────────────────────────────────

const noCache = { setHeaders: res => res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate') };

app.get('/', (req, res) => {
  if (!isAuthed(req)) return res.redirect('/login');
  const indexPath = path.join(ROOT, 'apps', 'web', 'public', 'index.html');
  const html = fs.readFileSync(indexPath, 'utf8')
    .replace('__GALLERY_PUBLIC_URL__', getGalleryPublicUrl());
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.send(html);
});

app.get('/login', (req, res) => {
  if (isAuthed(req)) return res.redirect('/');
  res.sendFile(path.join(ROOT, 'apps', 'web', 'public', 'login.html'), noCache);
});

app.get('/logout', (req, res) => {
  const tok = getCookie(req, 'tf_session');
  if (tok) { SESSION_TOKENS.delete(tok); delete sessionExpiry[tok]; }
  res.clearCookie('tf_session', { path: '/' });
  res.redirect('/login');
});

// ── Rate limiting for login attempts ─────────────────
// Simple in-memory rate limiter: max 5 failed attempts per IP per 15 minutes.
const loginAttempts = new Map(); // ip -> { count, resetAt }
const LOGIN_MAX_ATTEMPTS = 5;
const LOGIN_WINDOW_MS = 15 * 60 * 1000; // 15 minutes

function checkLoginRateLimit(ip) {
  const now = Date.now();
  const record = loginAttempts.get(ip);
  if (!record || now > record.resetAt) {
    loginAttempts.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    return true;
  }
  if (record.count >= LOGIN_MAX_ATTEMPTS) return false;
  record.count++;
  return true;
}

function resetLoginRateLimit(ip) {
  loginAttempts.delete(ip);
}

// Purge expired entries every 5 minutes
setInterval(() => {
  const now = Date.now();
  for (const [ip, record] of loginAttempts) {
    if (now > record.resetAt) loginAttempts.delete(ip);
  }
}, 5 * 60 * 1000);

app.post('/api/login', (req, res) => {
  const ip = req.ip || req.connection.remoteAddress || 'unknown';
  if (!checkLoginRateLimit(ip)) {
    return res.status(429).json({ error: 'too many attempts, try again later' });
  }
  const { passcode } = req.body || {};
  if (String(passcode).trim() === PASSCODE) {
    resetLoginRateLimit(ip);
    const tok = newToken();
    SESSION_TOKENS.add(tok);
    sessionExpiry[tok] = Date.now() + TOKEN_TTL;
    res.setHeader('Set-Cookie', `tf_session=${tok}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(TOKEN_TTL / 1000)}`);
    return res.json({ ok: true });
  }
  return res.status(401).json({ error: 'wrong passcode' });
});

// ── Load properties ──────────────────────────────────

let properties = [];

function loadProperties() {
  if (fs.existsSync(PROPERTIES_FILE)) {
    properties = JSON.parse(fs.readFileSync(PROPERTIES_FILE, 'utf8'));
    console.log(`[DB] Loaded ${properties.length} properties`);
  } else {
    console.error('[DB] properties.json not found. Run: node import.js');
    properties = [];
  }
}

let lastBackupAt = 0;
function saveProperties() {
  // At most one timestamped backup every 5 minutes — every PATCH/DELETE used to
  // write a new file and data/backups/ grew without bound.
  const now = Date.now();
  if (fs.existsSync(PROPERTIES_FILE) && now - lastBackupAt > 5 * 60 * 1000) {
    try {
      if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      fs.copyFileSync(PROPERTIES_FILE, path.join(BACKUP_DIR, `properties-${ts}.json`));
      lastBackupAt = now;
      // Keep only the newest 50 backups.
      const old = fs.readdirSync(BACKUP_DIR)
        .filter(f => /^properties-.*\.json$/.test(f))
        .sort();
      while (old.length > 50) {
        fs.unlinkSync(path.join(BACKUP_DIR, old.shift()));
      }
    } catch (e) {
      console.error('[DB] backup failed:', e.message);
    }
  }
  fs.writeFileSync(PROPERTIES_FILE, JSON.stringify(properties, null, 2), 'utf8');
  broadcastDbChange();
}

// ── Public share links ───────────────────────────────
// A property gets a single unguessable token; the token's public endpoints let
// anyone with the link view the optimized photos WITHOUT the passcode — this is
// what makes the WhatsApp "share link" path usable from any browser/device.
// Tokens are persisted to data/share-tokens.json so links survive restarts.
let shareTokens = {}; // { "<propertyId>": { token, at } }
function loadShareTokens() {
  try {
    if (fs.existsSync(SHARE_TOKENS_FILE)) {
      const s = JSON.parse(fs.readFileSync(SHARE_TOKENS_FILE, 'utf8'));
      if (s && typeof s === 'object') shareTokens = s;
    }
  } catch (e) {
    console.error('[SHARE] Could not read share-tokens.json:', e.message);
  }
}
function saveShareTokens() {
  fs.writeFileSync(SHARE_TOKENS_FILE, JSON.stringify(shareTokens, null, 2), 'utf8');
}
function getShareToken(propId) {
  const hit = shareTokens[propId];
  if (hit && hit.token) return hit.token;
  const token = crypto.randomBytes(18).toString('hex');
  shareTokens[propId] = { token, at: new Date().toISOString() };
  saveShareTokens();
  return token;
}
function propByShareToken(token) {
  for (const id of Object.keys(shareTokens)) {
    if (shareTokens[id].token === token) {
      const prop = properties.find(p => p.id === id);
      if (prop) return prop;
    }
  }
  return null;
}

// ── Manual overrides ledger ───────────────────────────
// Records human edits + newly-added properties so import.js re-applies them on
// top of the fresh Excel import every run — this is what makes edits/new
// properties PERSIST in properties.json across daily re-imports.
// shape: { edits: { "<propId>": { "<field>": value, ... } }, added: [ <propRecord> ],
//         remove: [ "<propId>" ], folderClaims: [ "<folder path>" ],
//         unmatch: [ "<propId>" ] }
function readOverrides() {
  try {
    if (fs.existsSync(OVERRIDES_FILE)) {
      const o = JSON.parse(fs.readFileSync(OVERRIDES_FILE, 'utf8'));
      return {
        edits: o.edits || {},
        added: Array.isArray(o.added) ? o.added : [],
        remove: Array.isArray(o.remove) ? o.remove : [],
        folderClaims: Array.isArray(o.folderClaims) ? o.folderClaims : [],
        unmatch: Array.isArray(o.unmatch) ? o.unmatch : [],
      };
    }
  } catch (_) {}
  return { edits: {}, added: [], remove: [], folderClaims: [], unmatch: [] };
}
function writeOverrides(o) {
  fs.writeFileSync(OVERRIDES_FILE, JSON.stringify(o, null, 2), 'utf8');
}
// Record a field edit so it survives the next import.
function recordEdit(propId, field, value) {
  const o = readOverrides();
  if (!o.edits[propId]) o.edits[propId] = {};
  if (value === undefined) delete o.edits[propId][field];
  else o.edits[propId][field] = value;
  if (Object.keys(o.edits[propId]).length === 0) delete o.edits[propId];
  writeOverrides(o);
}

// ── Trash (soft delete + 30-day restore) ─────────────
// Removed properties are kept in trash.json with a deletion timestamp. After 30
// days they are purged for good. Restoring within the window puts them back
// with a new manual override so the daily import does not resurrect an Excel
// row we deliberately removed.
// shape: { removed: [ { deletedAt, prop, ... } ], autoPurged: n }
function readTrash() {
  try {
    if (fs.existsSync(TRASH_FILE)) {
      const t = JSON.parse(fs.readFileSync(TRASH_FILE, 'utf8'));
      return { removed: Array.isArray(t.removed) ? t.removed : [], autoPurged: t.autoPurged || 0 };
    }
  } catch (_) {}
  return { removed: [], autoPurged: 0 };
}
function writeTrash(t) {
  fs.writeFileSync(TRASH_FILE, JSON.stringify(t, null, 2), 'utf8');
}
function purgeExpiredTrash() {
  const t = readTrash();
  const now = Date.now();
  const alive = t.removed.filter(r => now - Date.parse(r.deletedAt) < TRASH_KEEP_MS);
  if (alive.length !== t.removed.length) {
    t.removed = alive;
    t.autoPurged = (t.autoPurged || 0) + (t.removed.length === 0 ? 1 : 0);
    writeTrash(t);
    console.log(`[TRASH] Purged expired items (retained ${alive.length})`);
  }
}

loadProperties();
loadSyncConfig();
loadSyncLog();
loadShareTokens();

// Auto-reload whenever import.js (the --watch pipeline) rewrites properties.json
// — e.g. a photo folder or an Excel row was added. Keeps the website live without
// a manual restart. Poll is cheapest and safe across Windows/Office file churn;
// fs.watch triggers an immediate recheck (only the poll actually loads, so a
// half-written file is never read).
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
    broadcastDbChange();
  }
}
setInterval(reloadIfChanged, 1500);
try { fs.watch(PROPERTIES_FILE, () => reloadIfChanged()); } catch (_) {}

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

// Ensure every property carries a branchId. Existing (local) properties become
// the default "central" branch until a real branch syncs in.
const DEFAULT_BRANCH = { id: 'local-central', name: 'المركزي (مباشر)' };
if (!branches.some(b => b.id === DEFAULT_BRANCH.id)) {
  branches.push({ id: DEFAULT_BRANCH.id, name: DEFAULT_BRANCH.name, firstSeenAt: new Date().toISOString() });
  saveBranches();
}
let migratedBranchId = false;
for (const p of properties) {
  if (!p.branchId) { p.branchId = DEFAULT_BRANCH.id; migratedBranchId = true; }
}
if (migratedBranchId) {
  saveProperties();
  console.log('[SYNC] Migrated existing properties to branchId =', DEFAULT_BRANCH.id);
}

// ── Optimized image cache (thumbnails / web) ────────
// Originals are NEVER touched. Cache entries are generated once and reused;
// a cache entry is regenerated only when the source file is newer.

const IMAGE_RE = /\.(jpg|jpeg|png|webp|heic|heif)$/i;
const PRIORITY_DIRS = new Set(['logo', 'logos', 'processed', 'traitement']);

// Collect every image inside a property folder RECURSIVELY. Photo folders often
// hold subfolders ("logo", "processed", …); we dig all the way down until we find
// images. Order: priority subfolders (logo/processed) first, then other
// subfolders, then files at the top level.
function collectPhotosRecursive(dir, depth = 0) {
  const out = [];
  if (depth > 5 || !fs.existsSync(dir)) return out;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return out; }
  const dirs = [], files = [];
  for (const e of entries) {
    if (e.isDirectory()) dirs.push(e.name);
    else if (IMAGE_RE.test(e.name)) files.push(e.name);
  }
  dirs.sort((a, b) => {
    const pa = PRIORITY_DIRS.has(a.toLowerCase()) ? 0 : 1;
    const pb = PRIORITY_DIRS.has(b.toLowerCase()) ? 0 : 1;
    return pa - pb || a.localeCompare(b, 'en');
  });
  for (const d of dirs) out.push(...collectPhotosRecursive(path.join(dir, d), depth + 1));
  files.sort((a, b) => a.localeCompare(b, 'en'));
  for (const f of files) out.push(path.join(dir, f));
  return out;
}

function relativePhotoList(prop) {
  if (!prop || !prop.photosDir || !fs.existsSync(prop.photosDir)) return [];
  return collectPhotosRecursive(prop.photosDir).map(p => path.relative(prop.photosDir, p));
}

// The property's *displayed* photos come from ONE place only:
//  1. a "logo"/"logos" subfolder  → its photos only
//  2. a "processed"/"traitement" subfolder → its photos only
//  3. no logo/processed → the NEWEST subfolder (by newest file date)
//  4. no subfolders at all → root folder files
// Used by /api/photos/:id and the property cover so the gallery shows ONLY that
// folder's photos (never a mix of root + every subfolder).
const SHARE_SOURCE_DIRS = ['logo', 'logos', 'processed', 'traitement'];
function sourcePhotoList(prop) {
  if (!prop || !prop.photosDir || !fs.existsSync(prop.photosDir)) return [];
  const dir = prop.photosDir;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return []; }
  const subDirs = entries.filter(e => e.isDirectory()).map(d => d.name);

  // 1) logo → logos → processed → traitement, in that order.
  let chosen = null;
  for (const name of SHARE_SOURCE_DIRS) {
    const hit = subDirs.find(d => d.toLowerCase() === name);
    if (hit) { chosen = hit; break; }
  }

  // 2) No logo/processed → the newest subfolder by newest image mtime.
  if (!chosen && subDirs.length > 0) {
    let best = null, bestMs = -1;
    for (const d of subDirs) {
      let maxMs = -1;
      try {
        const files = fs.readdirSync(path.join(dir, d));
        for (const f of files) {
          if (!IMAGE_RE.test(f)) continue;
          try { const ms = fs.statSync(path.join(dir, d, f)).mtimeMs; if (ms > maxMs) maxMs = ms; } catch (_) {}
        }
      } catch (_) {}
      if (maxMs > bestMs) { bestMs = maxMs; best = d; }
    }
    chosen = best;
  }

  const base = chosen ? path.join(dir, chosen) : dir;
  let files;
  try { files = fs.readdirSync(base); } catch (_) { return []; }
  if (chosen) files = files.map(f => path.join(chosen, f));
  return files
    .filter(f => IMAGE_RE.test(path.basename(f)))
    .sort((a, b) => a.localeCompare(b, 'en'));
}
const pendingCache = new Map();

// Image processing is bounded to a few workers so a first page load (or a
// property with dozens of photos) doesn't launch hundreds of sharp encodes at
// once. Waiting jobs queue up and run as slots free.
const IMG_SLOTS = 4;
let imgActive = 0;
const imgWaiters = [];
function acquireImgSlot() {
  if (imgActive < IMG_SLOTS) { imgActive++; return Promise.resolve(); }
  return new Promise(res => imgWaiters.push(res));
}
function releaseImgSlot() {
  const next = imgWaiters.shift();
  if (next) next(); else imgActive--;
}

function cacheDestFor(sourcePath, size) {
  const key = crypto.createHash('sha1').update(String(sourcePath).toLowerCase()).digest('hex');
  const dir = size === 'thumb' ? THUMB_DIR : WEB_DIR;
  return path.join(dir, key + '.jpg');
}

// Returns the cached file path (generating it if needed). Throws on failure.
async function ensureCached(sourcePath, size) {
  const dest = cacheDestFor(sourcePath, size);
  if (fs.existsSync(dest)) {
    try {
      const srcM = fs.statSync(sourcePath).mtimeMs;
      const dstM = fs.statSync(dest).mtimeMs;
      if (isFinite(srcM) && isFinite(dstM) && srcM <= dstM) return dest;
    } catch (_) {}
  }
  if (pendingCache.has(dest)) return pendingCache.get(dest);

  const job = (async () => {
    // fast-fail if a previous attempt marked this source unprocessable
    const failFile = dest.replace(/\.jpg$/, '.fail');
    if (fs.existsSync(failFile)) throw new Error('cache-failed:' + sourcePath);
    await acquireImgSlot();
    try {
      const opts = size === 'thumb'
        ? { width: 400 }
        : { width: 1400, withoutEnlargement: true };
      const quality = 82;
      const buf = await sharp(sourcePath, { failOn: 'none', density: 72 })
        // NOTE: no .rotate() → do NOT apply EXIF auto-rotation; keep photo orientation as-is
        .resize(opts)
        .jpeg({ quality, mozjpeg: true })
        .toBuffer();
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const tmp = dest + '.tmp';
      fs.writeFileSync(tmp, buf);
      try {
        const st = fs.statSync(sourcePath);
        fs.utimesSync(tmp, st.atime, st.mtime);
      } catch (_) {}
      fs.renameSync(tmp, dest);
      return dest;
    } catch (e) {
      try {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(failFile, String(e && e.message || 'processing-failed'));
      } catch (_) {}
      throw e;
    } finally {
      releaseImgSlot();
    }
  })();
  pendingCache.set(dest, job);
  job.catch(() => {}).then(() => pendingCache.delete(dest));
  return job;
}

// Background pre-warm: cache the cover (thumb + web) of every property that has
// photos so the gallery and first modal open are already warm. Runs on boot and
// can be re-triggered via POST /api/cache/prewarm after new photos arrive.
function prewarmCache() {
  let done = 0, failed = 0, skipped = 0;
  for (const p of properties) {
    if (!p.photosDir || !fs.existsSync(p.photosDir)) { skipped++; continue; }
    let photos;
    try { photos = collectPhotosRecursive(p.photosDir); } catch (_) { photos = []; }
    if (photos.length === 0) { skipped++; continue; }
    const fp = photos[0];
    (async () => {
      try {
        await Promise.all([
          ensureCached(fp, 'thumb'),
          ensureCached(fp, 'web'),
        ]);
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
// relative subpath (e.g. "logo/pic.jpg"); traversal outside photosDir is blocked.
function resolvePhotoFile(prop, filename) {
  if (!prop || !prop.photosDir) return null;
  const rel = String(filename || '').replace(/\\/g, '/');
  const safe = path.normalize(rel);
  if (path.isAbsolute(safe) || safe === '..' || safe.startsWith('..' + path.sep)) return null;
  const resolved = path.resolve(prop.photosDir, safe);
  const rootResolved = path.resolve(PHOTO_ROOT);
  if (resolved !== rootResolved && !resolved.startsWith(rootResolved + path.sep)) return null;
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

function mimeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return {
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
    '.png': 'image/png', '.webp': 'image/webp', '.heic': 'image/heic', '.heif': 'image/heic',
  }[ext] || 'application/octet-stream';
}

// ── Minimal multipart/form-data parser ─────────────────
// Self-contained so we don't pull in multer/busboy. Reads the raw streaming body,
// walks the parts and extracts the file fields. Returns { files: [ { field, filename, buffer, mime } ], fields: {} }
const MAX_UPLOAD_BYTES = 250 * 1024 * 1024; // 250 MB per request

function parseMultipart(req, maxBytes = MAX_UPLOAD_BYTES) {
  return new Promise((resolve, reject) => {
    const ctype = req.headers['content-type'] || '';
    const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(ctype);
    if (!m || !ctype.includes('multipart/form-data')) {
      return reject(new Error('not multipart/form-data'));
    }
    const boundary = '--' + (m[1] || m[2]);
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) {
        reject(new Error('upload too large'));
        req.removeAllListeners('data');
        req.removeAllListeners('end');
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('error', (e) => reject(e));
    req.on('end', () => {
      try {
        // latin1 preserves every byte 1:1 so binary bodies survive the split.
        const body = Buffer.concat(chunks).toString('latin1');
        const pieces = body.split(boundary);
        const files = [];
        const fields = {};
        for (let i = 1; i < pieces.length - 1; i++) { // skip preamble (0) + terminator (last)
          const piece = pieces[i];
          const headerEnd = piece.indexOf('\r\n\r\n');
          if (headerEnd === -1) continue;
          const headerBlock = piece.slice(0, headerEnd);
          const nameM = /name="([^"]*)"/i.exec(headerBlock);
          if (!nameM) continue;
          const fileM = /filename="([^"]*)"/i.exec(headerBlock);
          // Body is everything after the header separator; trim one trailing CRLF
          // (that CRLF is the delimiter separating this part from the next boundary).
          let dataStr = piece.slice(headerEnd + 4);
          dataStr = dataStr.replace(/\r\n$/, '');
          const dataB = Buffer.from(dataStr, 'latin1');
          if (fileM) {
            let filename = fileM[1].replace(/\\/g, '/').split('/').pop();
            if (filename === 'blob' || filename === '') filename = '';
            const mimeRaw = /content-type:\s*([^\r\n]+)/i.exec(headerBlock);
            files.push({
              field: nameM[1],
              filename,
              mime: mimeRaw ? mimeRaw[1].trim() : 'application/octet-stream',
              buffer: dataB,
            });
          } else {
            fields[nameM[1]] = dataStr;
          }
        }
        resolve({ files, fields });
      } catch (e) {
        reject(e);
      }
    });
    req.resume();
  });
}

// ── API Routes ───────────────────────────────────────

// Get all properties (auth required)
app.get('/api/properties', requireApiAuth, (req, res) => {
  res.json(properties.map(p => {
    const stamp = photoStampOf(p);
    return stamp ? Object.assign({}, p, { photoStamp: stamp }) : p;
  }));
});

// Get single property (auth required)
app.get('/api/properties/:id', requireApiAuth, (req, res) => {
  const prop = properties.find(p => p.id === req.params.id);
  if (!prop) return res.status(404).json({ error: 'Not found' });
  res.json(prop);
});

// Update property — auth required. Editing is allowed for the human-editable
// fields (not identity/branch fields, which are owned by the branch source of
// truth for synced properties). Manual edits are recorded so import.js keeps
// them across daily re-runs.
app.patch('/api/properties/:id', requireApiAuth, (req, res) => {
  const idx = properties.findIndex(p => p.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  const VALID_STATUSES = ['متوفر', 'محجوز', 'مباع', 'للإيجار', 'مؤرشف', 'متاح'];
  const allowed = [
    'visibility', 'notes', 'description', 'googleEarthUrl',
    'type', 'status', 'location', 'area', 'priceOriginal', 'priceNum',
    'priceType', 'owner', 'seller', 'phone', 'googleMapsUrl', 'coords',
    'dateAdded', 'saleDate', 'propertyName',
  ];
  let changed = false;
  for (const key of allowed) {
    if (req.body[key] !== undefined) {
      let value = req.body[key];
      if (key === 'status' && !VALID_STATUSES.includes(value)) {
        value = 'متوفر'; // Default to available for invalid statuses
      }
      properties[idx][key] = value;
      recordEdit(req.params.id, key, value); // persist across re-import
      changed = true;
    }
  }
  if (changed) {
    properties[idx].updatedAt = new Date().toISOString();
    saveProperties();
  }
  res.json(properties[idx]);
});

// Create a new property manually (the user adds a listing that isn't in Excel).
// Auth required. Recorded in the overrides ledger so it persists across imports.
app.post('/api/properties', requireApiAuth, (req, res) => {
  const body = req.body || {};
  const type = String(body.type || '').trim();
  const owner = String(body.owner || '').trim();
  if (!type || !owner) return res.status(400).json({ error: 'type and owner are required' });

  // Auto-generate a unique human-facing id, e.g. "N1", "N2", … skipping conflicts
  // against BOTH the in-memory store and any persisted manual additions, so ids
  // are never reused across restarts / re-imports.
  const taken = new Set();
  properties.forEach(p => taken.add(p.id));
  readOverrides().added.forEach(p => { if (p && p.id) taken.add(p.id); });
  let id, n = 1;
  do { id = `N${n++}`; } while (taken.has(id));

  const now = new Date();
  const prop = {
    id,
    branchId: DEFAULT_BRANCH.id,
    branchName: DEFAULT_BRANCH.name,
    type,
    status: body.status || 'متوفر',
    owner,
    seller: body.seller || 'مع المالك',
    propertyName: body.propertyName || owner,
    location: body.location || '',
    area: body.area != null && !isNaN(Number(body.area)) ? Number(body.area) : null,
    priceOriginal: body.priceOriginal || '',
    priceNum: body.priceNum != null ? Number(body.priceNum) : null,
    priceType: body.priceType || null,
    phone: body.phone || '',
    notes: body.notes || '',
    description: body.description || '',
    googleMapsUrl: body.googleMapsUrl || '',
    googleEarthUrl: body.googleEarthUrl || '',
    coords: body.coords || '',
    dateAdded: body.dateAdded || now.toISOString().slice(0, 10),
    listedAt: body.dateAdded || now.toISOString().slice(0, 10),
    saleDate: body.saleDate || '',
    photosDir: null,
    visibility: body.visibility || 'private',
    manualAdded: true,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };

  // Optional photo folder chosen at creation time (same single-claim rule as the
  // photos endpoint). Validated against the photo root for path-traversal safety.
  let chosenDir = String((body || {}).photosDir || '').trim();
  if (chosenDir) {
    const rootResolved = path.resolve(PHOTO_ROOT);
    const dirResolved = path.resolve(chosenDir);
    if (!dirResolved.startsWith(rootResolved + path.sep) || !fs.existsSync(dirResolved) || !fs.statSync(dirResolved).isDirectory()) {
      return res.status(400).json({ error: 'photosDir must be an existing folder inside the photo root' });
    }
    // Release the folder from any other property currently claiming it.
    for (const p of properties) {
      if (p.photosDir === dirResolved) { p.photosDir = null; delete p.matchManual; }
    }
    prop.photosDir = dirResolved;
    prop.matchManual = true;
    delete prop.ownerMismatchFlag;
    const manual = readManualMatches();
    manual[id] = dirResolved;
    writeManualMatches(manual);
  }

  properties.push(prop);
  // Persist in the ledger so import.js re-appends it after every re-import.
  const o = readOverrides();
  o.added = o.added.filter(p => p.id !== id);
  o.added.push(prop);
  writeOverrides(o);
  saveProperties();
  res.status(201).json(prop);
});

// Delete a property. Two modes via `mode` query/body:
//   mode=front        → soft delete: removes from the current list only. The
//                       original Excel row will reappear on the next import.
//   mode=db           → full delete + suppress further recovery from Excel.
//                       Removed property goes to trash and can be restored for 30
//                       days (POST /api/trash/:id/restore); after that it's purged.
// Both are reversible from the trash within 30 days.
app.delete('/api/properties/:id', requireApiAuth, (req, res) => {
  purgeExpiredTrash();
  const idx = properties.findIndex(p => p.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  const prop = properties[idx];
  const mode = (req.body && req.body.mode) || req.query.mode || 'front';
  const deletedAt = new Date().toISOString();

  // Do not erase identity/branch source-of-truth for synced rows; only the
  // removable fields are voided so this row stays distinct from a fresh import.
  const removeFields = m => {
    const voided = ['visibility', 'notes', 'description', 'owner', 'seller', 'phone', 'priceOriginal', 'priceNum', 'priceType', 'propertyName', 'area', 'location'];
    for (const k of voided) delete prop[k];
    delete prop.newMatch;
    delete prop.folderDate;
    prop.removed = { mode, deletedAt };
    prop._fromExcel = m === 'front' || prop._fromExcel;
  };

  if (mode === 'db') {
    properties.splice(idx, 1);
    // Suppress recovery from the Excel ledger.
    const o = readOverrides();
    if (!o.remove) o.remove = [];
    if (!o.remove.includes(prop.id)) o.remove.push(prop.id);
    o.edits[prop.id] = o.edits[prop.id] || {};
    o.edits[prop.id].removed = { mode, deletedAt };
    o.added = (o.added || []).filter(p => p.id !== prop.id);
    writeOverrides(o);
    // Release any pinned photo folder so it never claims this property.
    const manual = readManualMatches();
    if (prop.photosDir && manual[prop.id]) { delete manual[prop.id]; writeManualMatches(manual); }
    const t = readTrash();
    t.removed.push({ deletedAt, mode: 'db', prop });
    writeTrash(t);
    saveProperties();
    return res.json({ ok: true, id: prop.id, mode, trash: true, deletedAt });
  }

  // mode 'front' → keep the listing but clear its content so it vanishes from
  // the active view; a fresh Excel import fills the row back in.
  removeFields('front');
  prop.updatedAt = deletedAt;
  const t2 = readTrash();
  t2.removed.push({ deletedAt, mode: 'front', prop: Object.assign({}, prop) });
  writeTrash(t2);
  saveProperties();
  res.json({ ok: true, id: prop.id, mode, trash: true, deletedAt });
});

// List removable (trashed) properties within the 30-day window, newest first.
app.get('/api/trash', requireApiAuth, (req, res) => {
  purgeExpiredTrash();
  const t = readTrash();
  const now = Date.now();
  const list = t.removed
    .filter(r => now - Date.parse(r.deletedAt) < TRASH_KEEP_MS)
    .map(r => ({
      id: r.prop && r.prop.id,
      mode: r.mode,
      deletedAt: r.deletedAt,
      daysLeft: Math.max(0, Math.ceil((TRASH_KEEP_MS - (now - Date.parse(r.deletedAt))) / 86400000)),
      title: (r.prop && (r.prop.propertyName || r.prop.owner || r.prop.type)) || '',
    }))
    .sort((a, b) => Date.parse(b.deletedAt) - Date.parse(a.deletedAt));
  res.json(list);
});

// Restore a trashed property within 30 days. Works for both modes.
app.post('/api/trash/:id/restore', requireApiAuth, (req, res) => {
  const t = readTrash();
  const idx = t.removed.findIndex(r => r.prop && r.prop.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found in trash' });
  const entry = t.removed[idx];
  if (Date.now() - Date.parse(entry.deletedAt) >= TRASH_KEEP_MS) {
    t.removed.splice(idx, 1);
    writeTrash(t);
    return res.status(410).json({ error: 'Restore window expired' });
  }
  const restored = Object.assign({}, entry.prop);
  delete restored.removed;
  restored.updatedAt = new Date().toISOString();
  restored.restoredAt = restored.updatedAt;

  // If the listing still exists (front mode) restore its deleted fields.
  const liveIdx = properties.findIndex(p => p.id === restored.id);
  if (liveIdx !== -1) {
    properties[liveIdx] = Object.assign(properties[liveIdx], restored);
  } else {
    properties.push(restored);
  }

  // Lift the removal suppression so the row/Excel link is active again.
  const o = readOverrides();
  o.remove = (o.remove || []).filter(id => id !== restored.id);
  if (o.edits[restored.id] && o.edits[restored.id].removed) delete o.edits[restored.id].removed;
  if (o.edits[restored.id] && Object.keys(o.edits[restored.id]).length === 0) delete o.edits[restored.id];
  if (!o.edits[restored.id]) o.edits[restored.id] = {};
  writeOverrides(o);

  // If it had a manual photo pin, restore the claim too.
  if (restored.photosDir) {
    const manual = readManualMatches();
    manual[restored.id] = restored.photosDir;
    writeManualMatches(manual);
  }

  t.removed.splice(idx, 1);
  writeTrash(t);
  saveProperties();
  res.json({ ok: true, id: restored.id });
});

// List available photo folders (for manual assignment). Auth required.
app.get('/api/folders', requireApiAuth, (req, res) => {
  const claim = {};
  for (const p of properties) {
    if (p.photosDir) claim[path.resolve(p.photosDir)] = p.id;
  }
  const out = [];
  try {
    const entries = fs.readdirSync(PHOTO_ROOT, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const dir = path.join(PHOTO_ROOT, e.name);
      let photoCount = 0;
      try {
        photoCount = collectPhotosRecursive(dir).length;
      } catch (_) {}
      out.push({ path: dir, name: e.name, photoCount, claimedBy: claim[path.resolve(dir)] || null });
    }
  } catch (_) {}
  out.sort((a, b) => b.photoCount - a.photoCount || a.name.localeCompare(b.name));
  res.json(out);
});

// Read/write manual folder pin (format: { "<propertyId>": "<folder path>" })
function readManualMatches() {
  try {
    if (fs.existsSync(MANUAL_MATCHES_FILE)) return JSON.parse(fs.readFileSync(MANUAL_MATCHES_FILE, 'utf8'));
  } catch (_) {}
  return {};
}
function writeManualMatches(m) {
  fs.writeFileSync(MANUAL_MATCHES_FILE, JSON.stringify(m, null, 2), 'utf8');
}

// Manually assign a photo folder to a property (durable pin).
app.post('/api/properties/:id/photos', requireApiAuth, (req, res) => {
  const prop = properties.find(p => p.id === req.params.id);
  if (!prop) return res.status(404).json({ error: 'Not found' });
  const dir = String((req.body || {}).photosDir || '').trim();
  if (!dir) return res.status(400).json({ error: 'photosDir required' });
  // Only allow folders under the photo root (path traversal safety).
  const rootResolved = path.resolve(PHOTO_ROOT);
  const dirResolved = path.resolve(dir);
  if (!dirResolved.startsWith(rootResolved + path.sep)) {
    return res.status(400).json({ error: 'Folder outside photo root' });
  }
  if (!fs.existsSync(dirResolved) || !fs.statSync(dirResolved).isDirectory()) {
    return res.status(400).json({ error: 'Folder not found' });
  }
  // Release the folder from any other property currently claiming it (single claim).
  for (const p of properties) {
    if (p !== prop && p.photosDir === dirResolved) {
      p.photosDir = null;
      delete p.matchManual;
    }
  }
  prop.photosDir = dirResolved;
  delete prop.ownerMismatchFlag;
  delete prop.unmatched;
  prop.matchManual = true;
  prop.updatedAt = new Date().toISOString();
  const manual = readManualMatches();
  manual[prop.id] = dirResolved;
  writeManualMatches(manual);
  // Manual assignment overrides any permanent unmatch block.
  const o = readOverrides();
  o.unmatch = o.unmatch.filter(id => id !== prop.id);
  writeOverrides(o);
  saveProperties();
  res.json(prop);
});

// Remove a photo folder assignment (durable — removes the pin too).
app.delete('/api/properties/:id/photos', requireApiAuth, (req, res) => {
  const prop = properties.find(p => p.id === req.params.id);
  if (!prop) return res.status(404).json({ error: 'Not found' });
  prop.photosDir = null;
  delete prop.matchManual;
  delete prop.ownerMismatchFlag;
  prop.updatedAt = new Date().toISOString();
  const manual = readManualMatches();
  if (manual[prop.id]) {
    delete manual[prop.id];
    writeManualMatches(manual);
  }
  saveProperties();
  res.json(prop);
});

// UNMATCH a property from a wrongly-attached photo folder — PERMANENT.
// Removes the folder link AND records the property id in overrides.unmatch so
// the auto-matcher never re-links it on the next import. The user can still
// manually assign a folder later (POST /api/properties/:id/photos), which
// clears the block (manual choice always wins).
app.post('/api/properties/:id/unmatch', requireApiAuth, (req, res) => {
  const prop = properties.find(p => p.id === req.params.id);
  if (!prop) return res.status(404).json({ error: 'Not found' });
  prop.photosDir = null;
  delete prop.matchManual;
  delete prop.ownerMismatchFlag;
  prop.unmatched = true;
  prop.updatedAt = new Date().toISOString();
  const manual = readManualMatches();
  if (manual[prop.id]) {
    delete manual[prop.id];
    writeManualMatches(manual);
  }
  const o = readOverrides();
  if (!o.unmatch.includes(prop.id)) o.unmatch.push(prop.id);
  writeOverrides(o);
  saveProperties();
  res.json(prop);
});

// List photos for a property (recursive — includes subfolder photos like
// "logo"/"processed", priority folders first so they appear first in the modal).
app.get('/api/photos/:propertyId', requireApiAuth, (req, res) => {
  const prop = properties.find(p => p.id === req.params.propertyId);
  if (!prop || !prop.photosDir) return res.json([]);
  try {
    if (req.query.all === '1') return res.json(relativePhotoList(prop));
    res.json(sourcePhotoList(prop));
  } catch (e) {
    res.json([]);
  }
});

// Return metadata about immediate subfolders in a property's photo directory.
// Used by the WhatsApp share to pick the best photo source: logo/processed first,
// then the newest subfolder, then root only if no subfolders exist.
app.get('/api/photos/:propertyId/subfolders', requireApiAuth, (req, res) => {
  const prop = properties.find(p => p.id === req.params.propertyId);
  if (!prop || !prop.photosDir) return res.json([]);
  const dir = prop.photosDir;
  if (!fs.existsSync(dir)) return res.json([]);
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return res.json([]); }
  const subs = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const subDir = path.join(dir, e.name);
    let newestMs = 0, count = 0;
    try {
      const files = fs.readdirSync(subDir);
      for (const f of files) {
        if (!IMAGE_RE.test(f)) continue;
        count++;
        try {
          const ms = fs.statSync(path.join(subDir, f)).mtimeMs;
          if (ms > newestMs) newestMs = ms;
        } catch (_) {}
      }
    } catch (_) {}
    if (count > 0) subs.push({ name: e.name, count, newestMs });
  }
  subs.sort((a, b) => b.newestMs - a.newestMs);
  res.json(subs);
});

// Serve an optimized photo.
// - default            → web image (max 1800px) for the gallery viewer
// - ?size=thumb        → thumbnail (400px) for cards / thumbnail strip
// filename may be a relative subpath ("logo/pic.jpg"), hence the catch-all route.
app.get('/api/photo/:propertyId/*', requireApiAuth, async (req, res) => {
  const prop = properties.find(p => p.id === req.params.propertyId);
  const filePath = resolvePhotoFile(prop, req.params[0]);
  if (!filePath) return res.status(404).send('Not found');

  const size = req.query.size === 'thumb' ? 'thumb' : 'web';
  try {
    const cached = await ensureCached(filePath, size);
    return streamFile(res, cached, 'image/jpeg', { immutable: !!req.query.v });
  } catch (e) {
    // Could not optimize (e.g. corrupt HEIC) → fall back to the original bytes
    return streamFile(res, filePath, mimeFor(filePath), { immutable: !!req.query.v });
  }
});

// Cover thumbnail shortcut (first photo of the property) — for property cards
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
  if (!resolved.startsWith(path.resolve(PHOTO_ROOT))) return res.status(403).send('Forbidden');

  try {
    const cached = await ensureCached(filePath, 'thumb');
    return streamFile(res, cached, 'image/jpeg', { immutable: true });
  } catch (e) {
    return streamFile(res, filePath, mimeFor(filePath), { immutable: true });
  }
});

// Set the card cover to a specific photo (relative path already in the list).
app.post('/api/properties/:id/cover', requireApiAuth, (req, res) => {
  const prop = properties.find(p => p.id === req.params.id);
  if (!prop) return res.status(404).json({ error: 'Not found' });
  const file = String((req.body && req.body.file) || '').replace(/\\/g, '/');
  if (!file) return res.status(400).json({ error: 'file required' });
  const abs = resolvePhotoFile(prop, file);
  if (!abs) return res.status(404).json({ error: 'Photo not found' });
  prop.coverPhoto = path.relative(prop.photosDir, abs).replace(/\\/g, '/');
  prop.updatedAt = new Date().toISOString();
  photoStampCache.delete(prop.id);
  saveProperties();
  res.json({ ok: true, coverPhoto: prop.coverPhoto });
});

// Delete a single photo — moved to data/photo-trash/ (recoverable), not unlinked.
app.delete('/api/properties/:id/photo/*', requireApiAuth, (req, res) => {
  const prop = properties.find(p => p.id === req.params.id);
  if (!prop) return res.status(404).json({ error: 'Not found' });
  const abs = resolvePhotoFile(prop, req.params[0]);
  if (!abs) return res.status(404).json({ error: 'Photo not found' });
  const trashDir = path.join(DATA_DIR, 'photo-trash', prop.id);
  try {
    fs.mkdirSync(trashDir, { recursive: true });
    const base = path.basename(abs);
    const dest = path.join(trashDir, `${Date.now()}-${base}`);
    fs.renameSync(abs, dest);
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
  if (prop.coverPhoto) {
    const rel = path.relative(prop.photosDir, abs).replace(/\\/g, '/');
    if (prop.coverPhoto === rel) delete prop.coverPhoto;
  }
  prop.updatedAt = new Date().toISOString();
  photoStampCache.delete(prop.id);
  saveProperties();
  res.json({ ok: true, photos: relativePhotoList(prop) });
});

// Upload photos for a property (multipart/form-data). Files are written into the
// property's photo folder so the gallery picks them up immediately. If the property
// has no folder yet, a dedicated folder is auto-created under the photo root.
app.post('/api/properties/:id/photos/upload', requireApiAuth, async (req, res) => {
  let parsed;
  try {
    parsed = await parseMultipart(req);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }

  const prop = properties.find(p => p.id === req.params.id);
  if (!prop) return res.status(404).json({ error: 'Not found' });

  // Ensure a destination folder exists for this property.
  let dir = prop.photosDir || null;
  if (!dir) {
    const uploadBase = path.join(PHOTO_ROOT, '_uploads');
    fs.mkdirSync(uploadBase, { recursive: true });
    dir = path.join(uploadBase, String(prop.id).replace(/[^A-Za-z0-9_-]/g, '_'));
    fs.mkdirSync(dir, { recursive: true });
    prop.photosDir = dir;
    prop.matchManual = true;
    const manual = readManualMatches();
    manual[prop.id] = dir;
    writeManualMatches(manual);
  }
  const rootResolved = path.resolve(PHOTO_ROOT);
  const dirResolved = path.resolve(dir);
  if (!dirResolved.startsWith(rootResolved + path.sep)) {
    return res.status(400).json({ error: 'Folder outside photo root' });
  }

  const accepted = [];
  for (const file of parsed.files) {
    // Only accept image files by their extension (matches IMAGE_RE / gallery filter).
    if (!IMAGE_RE.test(file.filename) || file.buffer.length === 0) continue;
    // Sanitize the name and avoid collisions.
    let base = path.basename(file.filename).replace(/[^\w.\- ]+/g, '_');
    let target = path.join(dirResolved, base);
    if (fs.existsSync(target)) {
      const ext = path.extname(base);
      const name = path.basename(base, ext);
      let n = 2;
      while (fs.existsSync(target)) target = path.join(dirResolved, `${name} (${n++})${ext}`);
    }
    fs.writeFileSync(target, file.buffer);
    accepted.push(path.basename(target));
  }

  if (accepted.length > 0) {
    prop.updatedAt = new Date().toISOString();
    saveProperties();
  }

  // Refresh the served photo list for this property.
  let list = [];
  try {
    if (prop.photosDir && fs.existsSync(prop.photosDir)) {
      list = fs.readdirSync(prop.photosDir)
        .filter(f => /\.(jpg|jpeg|png|heic|webp)$/i.test(f))
        .sort((a, b) => a.localeCompare(b, 'en'));
    }
  } catch (_) {}
  appendSyncLog({
    at: new Date().toISOString(),
    branch: prop.branchId,
    sourceId: prop.sourceId || prop.id,
    action: 'photos-upload',
    photosAdded: accepted.length,
  });
  res.json({ uploaded: accepted, photos: list, photosDir: prop.photosDir });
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

// ── Public share links (no passcode needed) ──────────
// POST /api/share/:propertyId  → returns { token, url } (authed)
// GET  /share/:token           → standalone gallery page anyone can open
// GET  /api/public/share/:token→ JSON { id, title, files }
// GET  /api/public/share/:token/photo/*      → optimized web JPEG
// GET  /api/public/share/:token/original/*   → original bytes (attachment)

const SHARE_PAGE = `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#0d1f17">
<title>مشاركة معرض العقار</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;700;800&display=swap">
<style>
  :root{--bg:#0d1f17;--card:#14301f;--text:#e8f3ec;--muted:#9fb8a8;--accent:#34d399;}
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:'Tajawal','Segoe UI',Tahoma,Arial,sans-serif;background:var(--bg);color:var(--text);min-height:100vh}
  .wrap{max-width:960px;margin:0 auto;padding:20px}
  h1{font-size:1.4rem;color:var(--accent);margin-bottom:4px}
  .sub{color:var(--muted);font-size:.85rem;margin-bottom:16px}
  .det{background:var(--card);border:1px solid rgba(52,211,153,.15);border-radius:14px;padding:12px 16px;margin-bottom:18px}
  .det .row{display:grid;grid-template-columns:120px 1fr;gap:8px;padding:5px 0;border-bottom:1px dashed rgba(159,184,168,.12);font-size:.95rem}
  .det .row:last-child{border-bottom:none}
  .det .k{color:var(--muted)}
  .det .v{color:var(--text);font-weight:500;white-space:pre-wrap;word-break:break-word}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:12px}
  .item{background:var(--card);border-radius:12px;overflow:hidden;border:1px solid rgba(52,211,153,.15)}
  .item img{width:100%;height:180px;object-fit:cover;display:block;background:#0a2416}
  .empty{padding:60px 10px;text-align:center;color:var(--muted)}
  .footer{color:var(--muted);font-size:.72rem;margin-top:18px;text-align:center}
</style>
</head>
<body><div class="wrap">
  <h1 id="t">معرض العقار</h1>
  <div class="sub" id="s">جارٍ التحميل…</div>
  <div id="d" class="det" style="display:none"></div>
  <div class="grid" id="g"></div>
  <div class="footer">نُشر عبر نظام TerraFlow</div>
</div>
<script>
(function(){
  var T='/api/public/share/';
  (function(){var m=location.pathname.match(/([a-f0-9]{32,64})\/?$/i);if(m)T+=m[1];})();
  function esc(x){return String(x==null?'':x).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];});}
  function rows(d){
    if(!d) return '';
    var R=[];
    if(d.status) R.push(['الحالة',d.status]);
    if(d.type) R.push(['النوع',d.type]);
    if(d.area) R.push(['المساحة',d.area+' م²']);
    var price=d.priceOriginal ? (d.priceOriginal+(d.priceType==='per_m2'?' /م²':''))
      : (d.priceNum?Number(d.priceNum).toLocaleString('ar-DZ')+' دج':'');
    if(price) R.push(['السعر',price]);
    if(d.location) R.push(['الموقع',d.location]);
    if(d.owner) R.push(['المالك',d.owner]);
    if(d.seller&&d.seller!=='مع المالك') R.push(['البائع',d.seller]);
    if(d.phone) R.push(['الهاتف',d.phone]);
    if(d.notes) R.push(['البيان',d.notes]);
    if(d.saleDate) R.push(['تاريخ البيع',d.saleDate]);
    R.push(['المرجع',d.id||'']);
    var h='';R.forEach(function(r){h+='<div class="row"><div class="k">'+esc(r[0])+'</div><div class="v">'+esc(r[1])+'</div></div>';});
    return h;
  }
  fetch(T).then(function(r){return r.ok?r.json():Promise.reject(r.status)})
    .then(function(d){
      document.title=(d.title||'معرض العقار')+' — TerraFlow';
      document.getElementById('t').textContent=d.title||'معرض العقار';
      document.getElementById('s').textContent=d.count+' صورة'+(d.at?(' • '+d.at):'');
      var dh=rows(d.details);
      if(dh){var dd=document.getElementById('d');dd.innerHTML=dh;dd.style.display='block';}
      var g=document.getElementById('g');
      if(!d.files||!d.files.length){g.innerHTML='<div class="empty">لا توجد صور</div>';return}
      d.files.forEach(function(f){
        var a=document.createElement('a');a.className='item';
        a.href=T+'/original/'+encodeURIComponent(f);
        a.target='_blank';
        var img=document.createElement('img');
        img.loading='lazy';
        img.src=T+'/photo/'+encodeURIComponent(f);
        img.alt='';
        a.appendChild(img);g.appendChild(a);
      });
    })
    .catch(function(){document.getElementById('s').textContent='تعذر تحميل المعرض — رابط غير صالح.'});
})();
</script>
</body></html>`;

app.post('/api/share/:propertyId', requireApiAuth, (req, res) => {
  const prop = properties.find(p => p.id === req.params.propertyId);
  if (!prop) return res.status(404).json({ error: 'Not found' });
  const token = getShareToken(prop.id);
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim() || 'http';
  const url = `${proto}://${req.get('host')}/share/${token}`;
  res.json({ token, url });
});

app.get('/share/:token', (req, res) => {
  const prop = propByShareToken(req.params.token);
  if (!/^[a-f0-9]{32,64}$/.test(req.params.token) || !prop || prop.visibility === 'private') {
    return res.status(404).send('Invalid share link');
  }
  res.setHeader('Cache-Control', 'no-cache');
  res.send(SHARE_PAGE);
});

app.get('/api/public/share/:token', (req, res) => {
  const prop = propByShareToken(req.params.token);
  if (!prop || prop.visibility === 'private' || !prop.photosDir || !fs.existsSync(prop.photosDir)) {
    return res.status(404).json({ error: 'Not found' });
  }
  const files = collectPhotosRecursive(prop.photosDir)
    .map(f => path.relative(prop.photosDir, f))
    .sort((a, b) => a.localeCompare(b, 'en'));
  let photoDate = prop.photoDate || prop.listedAt || prop.dateAdded || null;
  const at = photoDate ? String(photoDate).slice(0, 10) : null;
  // Public page keeps contact phone but never ships internal notes.
  res.json({
    id: prop.id,
    title: prop.propertyName || prop.owner || prop.type || prop.id,
    details: {
      propertyName: prop.propertyName || '',
      type: prop.type || '', area: prop.area || '',
      status: prop.status || '', location: prop.location || '',
      owner: prop.owner || '', seller: prop.seller || '',
      phone: prop.phone || '', notes: '',
      priceOriginal: prop.priceOriginal || '', priceNum: prop.priceNum || '',
      priceType: prop.priceType || '',
      saleDate: prop.saleDate ? String(prop.saleDate).slice(0, 10) : ''
    },
    count: files.length, at, files
  });
});

app.get('/api/public/share/:token/photo/*', async (req, res) => {
  const prop = propByShareToken(req.params.token);
  if (!prop || prop.visibility === 'private') return res.status(404).send('Not found');
  const filePath = resolvePhotoFile(prop, req.params[0]);
  if (!filePath) return res.status(404).send('Not found');
  try {
    const cached = await ensureCached(filePath, 'web');
    return streamFile(res, cached, 'image/jpeg');
  } catch (e) {
    return streamFile(res, filePath, mimeFor(filePath));
  }
});

app.get('/api/public/share/:token/original/*', (req, res) => {
  const prop = propByShareToken(req.params.token);
  if (!prop || prop.visibility === 'private') return res.status(404).send('Not found');
  const filePath = resolvePhotoFile(prop, req.params[0]);
  if (!filePath) return res.status(404).send('Not found');
  const safe = path.basename(filePath);
  const enc = encodeURIComponent(safe).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16));
  res.setHeader('Content-Disposition', `attachment; filename="${safe}"; filename*=UTF-8''${enc}`);
  res.setHeader('Content-Type', mimeFor(filePath));
  fs.createReadStream(filePath).pipe(res);
});

// ── Branch Synchronization API ───────────────────────
// The branch agent authenticates with the syncKey and pushes property records.
// Sync is IDEMPOTENT: a property is keyed by branchId + a stable source id
// (defaulting to the record's own "id"). Re-syncing the same record updates
// instead of duplicating.
//
// Payload fields a branch may send (all optional except identity):
//   sourceId  (required if we are to match an existing record — else uses .id)
//   id        property id (used as source key when sourceId absent)
//   branchId  (required)
//   branchName, propertyName, type, status, price, priceOriginal, priceNum,
//   priceType, area, location, latitude, longitude, googleMapsUrl,
//   googleEarthUrl, owner, phone, description, notes, visibility, photos,
//   sourceUpdatedAt, and any extra fields.
//
// Photo sync is INCREMENTAL: the branch sends its photo manifest (array of
// { relativePath, size, mtime }) so the central server can decide which are
// new/changed. Actual bytes are transferred via a separate endpoint.

function normalizeSyncSourceId(record) {
  return String(record.sourceId != null ? record.sourceId : (record.id != null ? record.id : '')).trim();
}

function findCentralProperty(branchId, sourceId) {
  return properties.find(p => p.branchId === branchId && p.sourceId === sourceId) ||
         properties.find(p => p.branchId === branchId && p.sourceId == null && p.id === sourceId);
}

// Shared upsert logic. Returns { status: 'created'|'updated'|'nochange', prop }.
function upsertSyncedProperty(record) {
  const branchId = String(record.branchId || '').trim();
  if (!branchId) return { status: 'error', error: 'branchId required' };

  const sourceId = normalizeSyncSourceId(record);
  if (!sourceId) return { status: 'error', error: 'sourceId (or id) required' };

  // Auto-register unknown branches for a frictionless MVP.
  registerBranch(branchId, record.branchName);

  let prop = findCentralProperty(branchId, sourceId);
  const now = new Date().toISOString();

  // Build the merged field set, preserving unknown/extra fields from the branch.
  const ALLOWED = [
    'propertyName', 'type', 'status', 'price', 'priceOriginal', 'priceNum',
    'priceType', 'area', 'location', 'latitude', 'longitude', 'googleMapsUrl',
    'googleEarthUrl', 'owner', 'phone', 'description', 'notes', 'visibility',
    'photos', 'sourceUpdatedAt', 'listedAt',
  ];
  const changed = {};

  for (const key of ALLOWED) {
    if (record[key] !== undefined) {
      const a = JSON.stringify(prop ? prop[key] : undefined);
      const b = JSON.stringify(record[key]);
      if (a !== b) changed[key] = record[key];
      if (prop) prop[key] = record[key];
    }
  }
  // Preserve extra unknown fields from the branch payload.
  for (const key of Object.keys(record)) {
    if (ALLOWED.includes(key) || key === 'branchId' || key === 'id' || key === 'sourceId') continue;
    if (JSON.stringify(prop ? prop[key] : undefined) !== JSON.stringify(record[key])) changed[key] = record[key];
    if (prop) prop[key] = record[key];
  }

  if (!prop) {
    const draft = Object.assign({}, record);
    delete draft.branchId;
    delete draft.sourceId;
    if (draft.id === sourceId) delete draft.id; // id is reassigned below
    prop = Object.assign({}, draft, {
      id: sourceId,
      sourceId,
      branchId,
      branchName: record.branchName || branchId,
      visibility: record.visibility || 'private',
      photos: Array.isArray(record.photos) ? record.photos : [],
      listedAt: record.listedAt || record.dateAdded || now.toISOString().slice(0, 10),
      updatedAt: now,
      lastSyncedAt: now,
      sourceUpdatedAt: record.sourceUpdatedAt || now,
    });
    properties.push(prop);
    saveProperties();
    return { status: 'created', prop };
  }

  // Update timestamps. Only bump updatedAt when content actually changed.
  prop.branchName = record.branchName || prop.branchName || branchId;
  prop.lastSyncedAt = now;
  if (record.sourceUpdatedAt) prop.sourceUpdatedAt = record.sourceUpdatedAt;
  if (Object.keys(changed).length > 0) prop.updatedAt = now;

  if (Object.keys(changed).length === 0) {
    return { status: 'nochange', prop };
  }
  saveProperties();
  return { status: 'updated', prop };
}

// Upsert a single property (idempotent).
app.post('/api/sync/properties', requireSyncAuth, (req, res) => {
  const record = req.body || {};
  const { status, prop, error } = upsertSyncedProperty(record);
  if (error) return res.status(400).json({ error });
  appendSyncLog({
    at: new Date().toISOString(),
    branch: prop.branchId,
    sourceId: prop.sourceId,
    action: status,
    phExact: prop.photos ? prop.photos.length : 0,
    photosAdded: null,
  });
  res.json({ status, property: prop });
});

// Update an existing property — same upsert semantics (idempotent).
app.patch('/api/sync/properties/:id', requireSyncAuth, (req, res) => {
  // :id in the route is the human-facing id; we still rely on branchId + sourceId
  const body = Object.assign({}, req.body, { id: req.params.id });
  const { status, prop, error } = upsertSyncedProperty(body);
  if (error) return res.status(400).json({ error });
  appendSyncLog({
    at: new Date().toISOString(),
    branch: prop.branchId,
    sourceId: prop.sourceId,
    action: status,
    phExact: prop.photos ? prop.photos.length : 0,
    photosAdded: null,
  });
  res.json({ status, property: prop });
});

// List branches (auth required — for the gallery branch filter).
app.get('/api/branches', requireApiAuth, (req, res) => {
  const counts = {};
  properties.forEach(p => { counts[p.branchId] = (counts[p.branchId] || 0) + 1; });
  res.json(branches.map(b => ({
    id: b.id,
    name: b.name,
    propertyCount: counts[b.id] || 0,
  })));
});

// Read the sync log (auth required — debugging aid).
app.get('/api/sync/log', requireApiAuth, (req, res) => {
  res.json(syncLog.slice(-200));
});

// ── Batch sync: multiple property changes in one request ──
// Body: { branchId, branchName, properties: [ { ...record, action?: 'upsert'|'delete' }, ... ] }
app.post('/api/sync/batch', requireSyncAuth, (req, res) => {
  const body = req.body || {};
  const branchId = String(body.branchId || '').trim();
  const records = Array.isArray(body.properties) ? body.properties : [];
  if (!branchId) return res.status(400).json({ error: 'branchId required' });
  if (!records.length) return res.status(400).json({ error: 'empty properties array' });

  const out = { created: 0, updated: 0, nochange: 0, deleted: 0, errors: [], details: [] };
  for (const rec of records) {
    const full = Object.assign({}, rec, { branchId, branchName: rec.branchName || body.branchName });
    if (rec.action === 'delete' || rec.action === 'archive') {
      const sourceId = normalizeSyncSourceId(full);
      const found = sourceId ? findCentralProperty(branchId, sourceId) : null;
      if (found) {
        found.status = found.status && /محجوز|حجز/i.test(found.status) ? found.status : (full.status || 'مؤرشف');
        found.updatedAt = new Date().toISOString();
        out.deleted++;
        out.details.push({ sourceId, action: 'delete' });
      }
      continue;
    }
    const { status, prop, error } = upsertSyncedProperty(full);
    if (error) { out.errors.push(error); continue; }
    if (status === 'created') out.created++;
    else if (status === 'updated') out.updated++;
    else out.nochange++;
    out.details.push({ sourceId: prop.sourceId, status });
  }
  saveProperties();
  appendSyncLog({
    at: new Date().toISOString(),
    branch: branchId,
    action: 'batch',
    created: out.created,
    updated: out.updated,
    nochange: out.nochange,
    deleted: out.deleted,
    errorCount: out.errors.length,
  });
  res.json(out);
});

// ── Start ────────────────────────────────────────────

app.listen(PORT, '0.0.0.0', () => {
  const nets = require('os').networkInterfaces();
  let lanIP = 'localhost';
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) { lanIP = net.address; break; }
    }
  }
  console.log('');
  console.log('  ╔══════════════════════════════════════════╗');
  console.log('  ║   TerraFlow Gallery                     ║');
  console.log('  ╚══════════════════════════════════════════╝');
  console.log('');
  console.log(`  Local:   http://localhost:${PORT}  (passcode protected)`);
  console.log(`  LAN:     http://${lanIP}:${PORT}`);
  console.log('');
  console.log('  Passcode: file data/auth.json  (edit or use change-passcode.cmd)');
  console.log('');
  console.log('  Public internet access: run start-tunnel.cmd (Cloudflare)');
  console.log('');
  console.log(`  Properties: ${properties.length}`);
  console.log(`  Photo root: ${PHOTO_ROOT}`);
  console.log('');
  setTimeout(() => {
    try { prewarmCache(); } catch (e) { console.error('[CACHE] pre-warm error:', e.message); }
  }, 2500);
  try { purgeExpiredTrash(); } catch (e) { console.error('[TRASH] boot purge error:', e.message); }
});

// Re-generate missing cache entries for every property cover (thumbs + web).
app.post('/api/cache/prewarm', requireApiAuth, (req, res) => {
  prewarmCache();
  res.json({ started: true, properties: properties.length });
});
