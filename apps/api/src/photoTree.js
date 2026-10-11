// TerraFlow Gallery — photo folder tree helpers.
// Everything about which files count as photos, how subfolders are ordered, and
// which subfolder a property *displays* is owned here.

const fs = require('fs');
const path = require('path');

const IMAGE_RE = /\.(jpg|jpeg|png|webp|heic|heif)$/i;
const PRIORITY_DIRS = new Set(['logo', 'logos', 'processed', 'traitement']);
const SHARE_SOURCE_DIRS = ['logo', 'logos', 'processed', 'traitement'];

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

module.exports = {
  IMAGE_RE,
  PRIORITY_DIRS,
  SHARE_SOURCE_DIRS,
  collectPhotosRecursive,
  relativePhotoList,
  sourcePhotoList,
};