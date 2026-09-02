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

app.use(express.json());
// Do NOT auto-serve index.html for "/" — the gate handles it below.
app.use(express.static(path.join(ROOT, 'apps', 'web', 'public'), { index: false }));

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

app.get('/', (req, res) => {
  if (isAuthed(req)) return res.sendFile(path.join(ROOT, 'apps', 'web', 'public', 'index.html'));
  // Gate: unauthenticated users land on /login.
  res.redirect('/login');
});

app.get('/login', (req, res) => {
  if (isAuthed(req)) return res.redirect('/');
  res.sendFile(path.join(ROOT, 'apps', 'web', 'public', 'login.html'));
});

app.get('/logout', (req, res) => {
  const tok = getCookie(req, 'tf_session');
  if (tok) { SESSION_TOKENS.delete(tok); delete sessionExpiry[tok]; }
  res.clearCookie('tf_session', { path: '/' });
  res.redirect('/login');
});

app.post('/api/login', (req, res) => {
  const { passcode } = req.body || {};
  if (String(passcode).trim() === PASSCODE) {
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

function saveProperties() {
  if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  fs.copyFileSync(PROPERTIES_FILE, path.join(BACKUP_DIR, `properties-${ts}.json`));
  fs.writeFileSync(PROPERTIES_FILE, JSON.stringify(properties, null, 2), 'utf8');
}

// ── Manual overrides ledger ───────────────────────────
// Records human edits + newly-added properties so import.js re-applies them on
// top of the fresh Excel import every run — this is what makes edits/new
// properties PERSIST in properties.json across daily re-imports.
// shape: { edits: { "<propId>": { "<field>": value, ... } }, added: [ <propRecord> ] }
function readOverrides() {
  try {
    if (fs.existsSync(OVERRIDES_FILE)) {
      const o = JSON.parse(fs.readFileSync(OVERRIDES_FILE, 'utf8'));
      return { edits: o.edits || {}, added: Array.isArray(o.added) ? o.added : [] };
    }
  } catch (_) {}
  return { edits: {}, added: [] };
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

loadProperties();
loadSyncConfig();
loadSyncLog();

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
const pendingCache = new Map();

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
    try {
      const opts = size === 'thumb'
        ? { width: 400 }
        : { width: 1280, withoutEnlargement: true };
      const quality = size === 'thumb' ? 72 : 70;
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
    }
  })();
  pendingCache.set(dest, job);
  job.catch(() => {}).then(() => pendingCache.delete(dest));
  return job;
}

// Resolve a property photo to an actual file on disk. Returns null when unsafe/absent.
function resolvePhotoFile(prop, filename) {
  if (!prop || !prop.photosDir) return null;
  const resolved = path.resolve(path.join(prop.photosDir, path.basename(filename)));
  const rootResolved = path.resolve(PHOTO_ROOT);
  if (!resolved.startsWith(rootResolved)) return null;
  if (!fs.existsSync(resolved)) return null;
  return resolved;
}

function streamFile(res, filePath, contentType) {
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'public, max-age=86400');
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
  res.json(properties);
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
  const allowed = [
    'visibility', 'notes', 'description', 'googleEarthUrl',
    'type', 'status', 'location', 'area', 'priceOriginal', 'priceNum',
    'priceType', 'owner', 'seller', 'phone', 'googleMapsUrl', 'coords',
    'dateAdded', 'saleDate', 'propertyName',
  ];
  let changed = false;
  for (const key of allowed) {
    if (req.body[key] !== undefined) {
      properties[idx][key] = req.body[key];
      recordEdit(req.params.id, key, req.body[key]); // persist across re-import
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
        photoCount = fs.readdirSync(dir).filter(f => IMAGE_RE.test(f)).length;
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
  prop.matchManual = true;
  prop.updatedAt = new Date().toISOString();
  const manual = readManualMatches();
  manual[prop.id] = dirResolved;
  writeManualMatches(manual);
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

// List photos for a property
app.get('/api/photos/:propertyId', requireApiAuth, (req, res) => {
  const prop = properties.find(p => p.id === req.params.propertyId);
  if (!prop || !prop.photosDir) return res.json([]);

  const dir = prop.photosDir;
  if (!fs.existsSync(dir)) return res.json([]);

  try {
    const files = fs.readdirSync(dir)
      .filter(f => /\.(jpg|jpeg|png|heic|webp)$/i.test(f))
      .sort((a, b) => {
        // Sort by date-like patterns in filename, fallback alphabetical
        return a.localeCompare(b, 'en');
      });
    res.json(files);
  } catch (e) {
    res.json([]);
  }
});

// Serve an optimized photo.
// - default            → web image (max 1800px) for the gallery viewer
// - ?size=thumb        → thumbnail (400px) for cards / thumbnail strip
app.get('/api/photo/:propertyId/:filename', requireApiAuth, async (req, res) => {
  const prop = properties.find(p => p.id === req.params.propertyId);
  const filePath = resolvePhotoFile(prop, req.params.filename);
  if (!filePath) return res.status(404).send('Not found');

  const size = req.query.size === 'thumb' ? 'thumb' : 'web';
  try {
    const cached = await ensureCached(filePath, size);
    return streamFile(res, cached, 'image/jpeg');
  } catch (e) {
    // Could not optimize (e.g. corrupt HEIC) → fall back to the original bytes
    return streamFile(res, filePath, mimeFor(filePath));
  }
});

// Cover thumbnail shortcut (first photo of the property) — for property cards
app.get('/api/photo/:propertyId', requireApiAuth, async (req, res) => {
  const prop = properties.find(p => p.id === req.params.propertyId);
  if (!prop || !prop.photosDir) return res.status(404).send('No photos');
  const dir = prop.photosDir;
  if (!fs.existsSync(dir)) return res.status(404).send('No photos');

  let files = [];
  try {
    files = fs.readdirSync(dir).filter(f => IMAGE_RE.test(f));
  } catch (e) {
    return res.status(404).send('Error reading photos');
  }
  if (files.length === 0) return res.status(404).send('No photos');

  const filePath = path.join(dir, files[0]);
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(path.resolve(PHOTO_ROOT))) return res.status(403).send('Forbidden');

  try {
    const cached = await ensureCached(filePath, 'thumb');
    return streamFile(res, cached, 'image/jpeg');
  } catch (e) {
    return streamFile(res, filePath, mimeFor(filePath));
  }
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

// Download the ORIGINAL photo (never the optimized version)
app.get('/api/original/:propertyId/:filename', requireApiAuth, (req, res) => {
  const prop = properties.find(p => p.id === req.params.propertyId);
  const filePath = resolvePhotoFile(prop, req.params.filename);
  if (!filePath) return res.status(404).send('Not found');

  const safe = path.basename(filePath);
  const enc = encodeURIComponent(safe).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16));
  res.setHeader('Content-Disposition', `attachment; filename="${safe}"; filename*=UTF-8''${enc}`);
  res.setHeader('Cache-Control', 'private, no-store');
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
    'photos', 'sourceUpdatedAt',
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
});
