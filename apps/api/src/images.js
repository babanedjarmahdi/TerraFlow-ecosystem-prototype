// TerraFlow — optimized image variant pipeline (JPEG).
//
// Shared by apps/api/src/server.js (on-demand serving) and
// scripts/photo-migrate.js (eager warm-up of ALL existing photos).
//
// Design:
//   - Originals are NEVER touched. Variants are derived assets.
//   - One variant per configured size, stored under data/photo-cache/v2/<size>/.
//   - Variant key = sha1(absolute source path) → idempotent & decoupled from
//     folder names/subfolder moves (no re-encode churn on path changes).
//   - A variant is regenerated only when the SOURCE file is newer than it.
//   - Size-bound by `withoutEnlargement` (never upscale). Variants that would
//     collapse to an already-produced width are SKIPPED (no duplicate bytes).
//   - EXIF orientation is applied so portrait phone photos display upright.
//   - Alpha is flattened onto white (transparent PNG → light JPEG) since JPEG
//     has no alpha channel.
//   - JPEG quality: > smaller ≠ better; these values keep good visual quality.
//   - Corrupt/unsupported sources → written to a *.fail marker (fast-fail) and
//     callers fall back to streaming the original bytes.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');

const ROOT = path.join(__dirname, '..', '..', '..');
const V2_DIR = path.join(ROOT, 'data', 'photo-cache', 'v2');

// size key -> profile. URL tokens: sm|md|lg (aliases thumb→sm, web→md kept on
// the HTTP layer for backward compatibility).
const VARIANTS = {
  sm: { width: 400, quality: 78, dir: 'sm' },
  md: { width: 800, quality: 82, dir: 'md' },
  lg: { width: 1600, quality: 85, dir: 'lg' },
};
const SIZE_KEYS = Object.keys(VARIANTS); // ['sm','md','lg'] ascending width

// Cap concurrent sharp encodes in-process (server + migration share this).
let IMG_SLOTS = 4;
let imgActive = 0;
const imgWaiters = [];
function setImgConcurrency(n) { IMG_SLOTS = Math.max(1, Math.min(16, n || 4)); }
function acquireImgSlot() {
  if (imgActive < IMG_SLOTS) { imgActive++; return Promise.resolve(); }
  return new Promise(res => imgWaiters.push(res));
}
function releaseImgSlot() {
  const next = imgWaiters.shift();
  if (next) next(); else imgActive--;
}

function sha1Key(sourcePath) {
  return crypto.createHash('sha1').update(String(sourcePath).toLowerCase()).digest('hex');
}

function variantFile(sourcePath, sizeKey) {
  const v = VARIANTS[sizeKey];
  if (!v) throw new Error('unknown variant: ' + sizeKey);
  return path.join(V2_DIR, v.dir, sha1Key(sourcePath) + '.jpg');
}
function metaFile(sourcePath, sizeKey) {
  return path.join(V2_DIR, 'meta', VARIANTS[sizeKey].dir, sha1Key(sourcePath) + '.json');
}

function sourceNewerVariant(sourcePath, dest) {
  try {
    const srcM = fs.statSync(sourcePath).mtimeMs;
    const dstM = fs.statSync(dest).mtimeMs;
    return isFinite(srcM) && isFinite(dstM) && srcM <= dstM;
  } catch (_) { return false; }
}

const pending = new Map(); // dest path -> in-flight promise (dedupe concurrent)

// Ensure one variant exists, generating it if needed.
// Returns the variant file path. Throws on failure.
async function ensureVariant(sourcePath, sizeKey) {
  const v = VARIANTS[sizeKey];
  const dest = variantFile(sourcePath, sizeKey);
  if (fs.existsSync(dest) && sourceNewerVariant(sourcePath, dest)) return dest;
  if (pending.has(dest)) return pending.get(dest);

  const job = (async () => {
    const failFile = dest.replace(/\.jpg$/, '.fail');
    if (fs.existsSync(failFile)) {
      // A fail marker only counts if the source hasn't moved past it — if the
      // source is newer, the file may have been replaced/fixed: retry.
      const stale = (() => { try { return fs.statSync(failFile).mtimeMs < fs.statSync(sourcePath).mtimeMs; } catch (_) { return false; } })();
      if (!stale) throw new Error('cache-failed:' + sourcePath);
      try { fs.unlinkSync(failFile); } catch (_) {}
    }
    await acquireImgSlot();
    try {
      const srcMeta = await sharp(sourcePath, { failOn: 'none', density: 72 }).metadata();
      if (!srcMeta.width || !srcMeta.height) {
        throw new Error('unreadable image: ' + sourcePath);
      }
      const targetW = Math.min(v.width, srcMeta.width);
      // Dedupe: if this variant's constrained width is not strictly larger than
      // the previous smaller variant's, the bytes would be identical — skip the
      // encode and serve the (existing) previous variant instead.
      const prevSize = SIZE_KEYS[SIZE_KEYS.indexOf(sizeKey) - 1];
      if (prevSize) {
        const prevW = Math.min(VARIANTS[prevSize].width, srcMeta.width);
        if (targetW <= prevW) {
          const prevFile = variantFile(sourcePath, prevSize);
          if (fs.existsSync(prevFile)) return prevFile;
        }
      }

      let piped = sharp(sourcePath, { failOn: 'none', density: 72 })
        .rotate()                                     // correct EXIF orientation
        .resize({ width: targetW, withoutEnlargement: true }) // preserve aspect ratio
        .flatten({ background: { r: 255, g: 255, b: 255 } }) // transparent PNG → white (no alpha in JPEG)
        .jpeg({ quality: v.quality, mozjpeg: true })
        .toBuffer();

      const buf = await piped;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const tmp = dest + '.tmp';
      fs.writeFileSync(tmp, buf);
      try {
        const st = fs.statSync(sourcePath);
        fs.utimesSync(tmp, st.atime, st.mtime);
      } catch (_) {}
      fs.renameSync(tmp, dest);

      // Record real output dimensions for verification / reports.
      try {
        const outMeta = await sharp(buf).metadata();
        fs.mkdirSync(path.dirname(metaFile(sourcePath, sizeKey)), { recursive: true });
        fs.writeFileSync(metaFile(sourcePath, sizeKey), JSON.stringify({
          w: outMeta.width, h: outMeta.height, bytes: buf.length,
          format: outMeta.format, sizeKey, builtAt: new Date().toISOString(),
        }, null, 2), 'utf8');
      } catch (_) {}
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
  pending.set(dest, job);
  job.catch(() => {}).then(() => pending.delete(dest));
  return job;
}

// Ensure all configured variants for a source (used by the migration).
async function ensureAllVariants(sourcePath) {
  const out = {};
  for (const key of SIZE_KEYS) {
    try {
      const f = await ensureVariant(sourcePath, key);
      out[key] = fs.existsSync(f) ? f : null;
    } catch (e) {
      out[key] = null;
      out.error = e && e.message || String(e);
    }
  }
  return out;
}

// True if a variant for this source already exists and is up to date.
function hasVariant(sourcePath, sizeKey) {
  const dest = variantFile(sourcePath, sizeKey);
  return fs.existsSync(dest) && !fs.existsSync(dest.replace(/\.jpg$/, '.fail')) && sourceNewerVariant(sourcePath, dest);
}
function hasAllVariants(sourcePath) {
  return SIZE_KEYS.every(k => hasVariant(sourcePath, k));
}

function variantStats() {
  const out = { sm: 0, md: 0, lg: 0, meta: 0, bytes: { sm: 0, md: 0, lg: 0 } };
  for (const k of SIZE_KEYS) {
    const dir = path.join(V2_DIR, VARIANTS[k].dir);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.jpg')) continue;
      try { out.bytes[k] += fs.statSync(path.join(dir, f)).size; } catch (_) {}
      out[k]++;
    }
  }
  const metaDir = path.join(V2_DIR, 'meta');
  if (fs.existsSync(metaDir)) {
    for (const d of fs.readdirSync(metaDir)) {
      const dd = path.join(metaDir, d);
      try { if (fs.statSync(dd).isDirectory()) out.meta += fs.readdirSync(dd).length; } catch (_) {}
    }
  }
  return out;
}

module.exports = {
  VARIANTS, SIZE_KEYS, V2_DIR,
  setImgConcurrency, ensureVariant, ensureAllVariants,
  hasVariant, hasAllVariants, variantStats, sha1Key, variantFile, metaFile,
};