// TerraFlow — image inventory survey (Phase 1 / final metrics).
// Scans every property photo folder, aggregates file stats, and samples
// dimensions/format/orientation via sharp metadata (no pixel decode).
// Usage:  node scripts/photo-inventory.js [--sample N] [--out data/photo-inventory.json]
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const ROOT = path.join(__dirname, '..');
const PROPERTIES_FILE = path.join(ROOT, 'data', 'properties.json');
const IMG_RE = /\.(jpg|jpeg|png|webp|heic|heif)$/i;
const SAMPLE_N = Number(process.argv.find(a => a.startsWith('--sample='))?.split('=')[1] || 600);

function* walk(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (IMG_RE.test(e.name)) yield p;
  }
}

async function main() {
  const properties = JSON.parse(fs.readFileSync(PROPERTIES_FILE, 'utf8'));
  const files = [];
  for (const x of properties) {
    if (!x.photosDir || !fs.existsSync(x.photosDir)) continue;
    for (const f of walk(x.photosDir)) files.push(f);
  }

  let total = 0, largestByte = 0, largestFile = '', smallestByte = Infinity, smallestFile = '';
  const byExt = {}, extBytes = {};
  for (const f of files) {
    const st = fs.statSync(f);
    total += st.size;
    if (st.size > largestByte) { largestByte = st.size; largestFile = f; }
    if (st.size < smallestByte) { smallestByte = st.size; smallestFile = f; }
    const ext = path.extname(f).toLowerCase();
    byExt[ext] = (byExt[ext] || 0) + 1;
    extBytes[ext] = (extBytes[ext] || 0) + st.size;
  }

  // Deterministic sample (skip modulo) for stable reports.
  const step = Math.max(1, Math.floor(files.length / SAMPLE_N));
  const sample = files.filter((_, i) => i % step === 0).slice(0, SAMPLE_N);
  let dims = { count: 0, minW: Infinity, minH: Infinity, maxW: 0, maxH: 0 };
  let wSum = 0, hSum = 0, landscape = 0, portrait = 0, square = 0;
  const exifOrient = { none: 0, other: 0 };
  let heicOk = 0, heicBad = 0;
  let pngAlpha = 0, pngChecked = 0;

  const pool = [];
  for (const f of sample) {
    pool.push((async () => {
      try {
        const meta = await sharp(f, { failOn: 'none' }).metadata();
        if (!meta.width || !meta.height) { heicBad++; return; }
        dims.count++;
        dims.minW = Math.min(dims.minW, meta.width); dims.maxW = Math.max(dims.maxW, meta.width);
        dims.minH = Math.min(dims.minH, meta.height); dims.maxH = Math.max(dims.maxH, meta.height);
        wSum += meta.width; hSum += meta.height;
        if (meta.width > meta.height) landscape++; else if (meta.width < meta.height) portrait++; else square++;
        if (/heic$/i.test(f)) { if (meta.format) heicOk++; else heicBad++; }
        const ori = meta.orientation || 1;
        if (ori === 1) exifOrient.none++; else exifOrient.other++;
        if (/png$/i.test(f)) { pngChecked++; if (meta.hasAlpha) pngAlpha++; }
      } catch (_) { heicBad++; }
    })());
    if (pool.length >= 8) { await Promise.all(pool.splice(0)); }
  }
  if (pool.length) await Promise.all(pool);

  const out = {
    scannedAt: new Date().toISOString(),
    propertiesWithPhotos: files.length ? properties.filter(p => p.photosDir && fs.existsSync(p.photosDir)).length : 0,
    files: { count: files.length, byExtension: byExt, extBytes },
    bytes: { total, totalMB: +(total / 1048576).toFixed(1), avgKB: +(total / (files.length || 1) / 1024).toFixed(1) },
    largest: { bytes: largestByte, MB: +(largestByte / 1048576).toFixed(2), file: largestFile },
    smallest: { bytes: smallestByte, KB: +(smallestByte / 1024).toFixed(1), file: smallestFile },
    dimsSample: dims.count ? {
      count: dims.count, minW: dims.minW, maxW: dims.maxW, minH: dims.minH, maxH: dims.maxH,
      avgW: Math.round(wSum / dims.count), avgH: Math.round(hSum / dims.count),
      landscape, portrait, square, exifOrientation: exifOrient, heicOk, heicBad, pngAlpha, pngChecked,
    } : null,
  };
  console.log(JSON.stringify(out, null, 2));
  const outIdx = process.argv.indexOf('--out');
  if (outIdx !== -1 && process.argv[outIdx + 1]) {
    fs.writeFileSync(path.join(ROOT, process.argv[outIdx + 1]), JSON.stringify(out, null, 2), 'utf8');
  }
}

main().catch(e => { console.error(e); process.exit(1); });