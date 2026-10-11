// TerraFlow Gallery — configuration
// Single source of truth for file paths, tunables and env-overridable settings.
// All values keep the historic hard-coded defaults, so behavior is unchanged
// unless an environment variable is explicitly set.

const fs = require('fs');
const path = require('path');

// Repo root, derived from this file (apps/api/src → up three levels).
const ROOT = path.join(__dirname, '..', '..', '..');
// Data directory holds all JSON state. Overridable (TF_DATA_DIR) so tests and
// alternative installs can run against their own copy without touching live data.
const DATA_DIR = process.env.TF_DATA_DIR
  ? path.resolve(process.env.TF_DATA_DIR)
  : path.join(ROOT, 'data');

// JSON-file database + runtime state.
const PROPERTIES_FILE = path.join(DATA_DIR, 'properties.json');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const AUTH_FILE = path.join(DATA_DIR, 'auth.json');
const BRANCHES_FILE = path.join(DATA_DIR, 'branches.json');
const SYNC_LOG_FILE = path.join(DATA_DIR, 'sync-log.json');
const MANUAL_MATCHES_FILE = path.join(DATA_DIR, 'manual-matches.json');
const OVERRIDES_FILE = path.join(DATA_DIR, 'overrides.json');
const TRASH_FILE = path.join(DATA_DIR, 'trash.json');
const SHARE_TOKENS_FILE = path.join(DATA_DIR, 'share-tokens.json');
const GALLERY_CONFIG_FILE = path.join(DATA_DIR, 'gallery-config.json');

// The photo archive of original property photos (D-drive by default).
// Override: TF_PHOTO_ROOT=C:\path\to\photos
const PHOTO_ROOT = process.env.TF_PHOTO_ROOT || 'D:\\GPT immobilier\\صور وفيديوهات';

// Secondary media root: the sold archive sits beside the live tree, and a
// number of property folders live there (the ingest imported them directly,
// without the create-route root check). Their photos were unresolvable — every
// /api/photo request 404'd — because the read-side safety checks knew only the
// live root. READ paths accept any root in this list; WRITE paths (folder pin,
// upload, delete) still validate against PHOTO_ROOT alone, so nothing ever
// writes into the archive through the API. Roots that do not exist on this
// machine are dropped rather than becoming dead entries in the allow-list.
const SOLD_ARCHIVE_ROOT = path.join(path.dirname(PHOTO_ROOT), 'ض تم البيع');
const PHOTO_ROOTS = [PHOTO_ROOT, SOLD_ARCHIVE_ROOT].filter((root) => fs.existsSync(root));

// HTTP port (the autostart watchdog binds :3001).
const PORT = Number(process.env.PORT || 3001);

// Session + share-token lifetime: 30 days.
const TOKEN_TTL = 1000 * 60 * 60 * 24 * 30;
// Soft-delete (trash) retention window: 30 days.
const TRASH_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
// Max total bytes accepted per multipart upload request.
const MAX_UPLOAD_BYTES = 250 * 1024 * 1024;
// Sync log ring-buffer cap kept on disk + in memory.
const SYNC_LOG_CAP = 500;
// Login rate limiting: 5 failed attempts per IP per 15 minutes.
const LOGIN_MAX_ATTEMPTS = 5;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
// Fallback passcode only when data/auth.json is missing (it is auto-seeded).
const DEFAULT_PASSCODE = '2026';

// Last-resort public share URL when env + gallery-config.json are both unset.
const GALLERY_URL_FALLBACK = 'https://desktop-tnjs54f.tail98aba6.ts.net';

// Central branch used for local (non-synced) records.
const DEFAULT_BRANCH = { id: 'local-central', name: 'المركزي (مباشر)' };

// Resolve the public share base URL: env GALLERY_PUBLIC_URL → gallery-config.json
// → fallback. Memoized: read once per boot (was re-read + re-logged on every
// request). The config file is stable; restarts pick up changes.
let publicUrlValue;
function getGalleryPublicUrl() {
  if (publicUrlValue !== undefined) return publicUrlValue;
  let url = process.env.GALLERY_PUBLIC_URL || '';
  if (!url) {
    try {
      const raw = fs.readFileSync(GALLERY_CONFIG_FILE, 'utf8').replace(/^\uFEFF/, '');
      const cfg = JSON.parse(raw);
      url = (cfg && cfg.publicUrl) || '';
    } catch (e) {
      console.error('[CONFIG] Could not read ' + GALLERY_CONFIG_FILE + ': ' + e.message);
    }
  }
  publicUrlValue = url || GALLERY_URL_FALLBACK;
  console.log('[CONFIG] GALLERY_PUBLIC_URL = ' + publicUrlValue);
  return publicUrlValue;
}

module.exports = {
  ROOT,
  DATA_DIR,
  PROPERTIES_FILE,
  BACKUP_DIR,
  AUTH_FILE,
  BRANCHES_FILE,
  SYNC_LOG_FILE,
  MANUAL_MATCHES_FILE,
  OVERRIDES_FILE,
  TRASH_FILE,
  SHARE_TOKENS_FILE,
  GALLERY_CONFIG_FILE,
  GALLERY_URL_FALLBACK,
  PHOTO_ROOT,
  PHOTO_ROOTS,
  PORT,
  TOKEN_TTL,
  TRASH_KEEP_MS,
  MAX_UPLOAD_BYTES,
  SYNC_LOG_CAP,
  LOGIN_MAX_ATTEMPTS,
  LOGIN_WINDOW_MS,
  DEFAULT_PASSCODE,
  DEFAULT_BRANCH,
  getGalleryPublicUrl,
};