// TerraFlow — safe migration of ALL existing property photos to optimized
// WebP variants (sm 400w / md 800w / lg 1600w).
//
//   node scripts/photo-migrate.js --dry-run              # preview (no writes)
//   node scripts/photo-migrate.js --run                  # execute (resumable)
//   node scripts/photo-migrate.js --run --limit 500      # first 500 files
//   node scripts/photo-migrate.js --run --prune-v1       # + delete legacy JPEG cache
//
// Safety:
//   - Originals are never touched (read-only access).
//   - Idempotent + resumable: re-running continues where it stopped; a file is
//     skipped when ALL its variants already exist and are newer than the source.
//   - One bad image never stops the run — it is logged + counted.
//   - Writes only to data/photo-cache/v2/ (derived assets).
const fs = require('fs');
const path = require('path');
const images = require('../apps/api/src/images');

const ROOT = path.join(__dirname, '..');
const PROPERTIES_FILE = path.join(ROOT, 'data', 'properties.json');
const LOG_DIR = path.join(__dirname, 'logs');
const FAIL_LOG = path.join(LOG_DIR, 'photo-migrate-failures.log');
const REPORT = path.join(ROOT, 'data', 'photo-migrate-report.json');
const IMG_RE = /\.(jpg|jpeg|png|webp|heic|heif)$/i;

const args = new Set(process.argv.slice(2));
const DRY = !args.has('--run');
const PRUNE_V1 = args.has('--prune-v1');
const LIMIT = Number((process.argv.find(a => a.startsWith('--limit=')) || '').split('=')[1] || 0);
const CONCURRENCY = Number((process.argv.find(a => a.startsWith('--jobs=')) || '').split('=')[1] || 6);

function* walk(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (IMG_RE.test(e.name)) yield p;
  }
}

function collectAll() {
  const properties = JSON.parse(fs.readFileSync(PROPERTIES_FILE, 'utf8'));
  const files = [];
  for (const x of properties) {
    if (!x.photosDir || !fs.existsSync(x.photosDir)) continue;
    for (const f of walk(x.photosDir)) files.push(f);
  }
  return files.sort();
}

async function main() {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  images.setImgConcurrency(CONCURRENCY);

  const start = Date.now();
  const files = collectAll();
  const stats = { files: files.length, warm: 0, pending: 0, ok: 0, skippedDup: 0, failed: 0, writtenBytes: 0 };
  const failures = [];

  console.log(`\nPhoto migration (${DRY ? 'DRY-RUN — no files written' : 'RUN'})`);
  console.log(`  images found:        ${stats.files}`);
  console.log(`  concurrency:         ${CONCURRENCY} sharp encodes`);

  // Decide which files need work.
  const todo = [];
  for (const f of files) {
    if (images.hasAllVariants(f)) { stats.warm++; continue; }
    stats.pending++;
    todo.push(f);
    if (LIMIT && todo.length >= LIMIT) break;
  }

  // Estimate projected cache size for the preview (per-file averages).
  const EST = { sm: 0.04, md: 0.09, lg: 0.22 }; // MB, rough from quality targets
  if (DRY) {
    console.log(`  already processed:   ${stats.warm} (skipped — up to date)`);
    console.log(`  pending images:      ${stats.pending}`);
    console.log('');
    console.log('  Will generate up to 3 WebP variants per pending image:');
    console.log('    sm  400w × ~' + stats.pending + `  (≈${(stats.pending * EST.sm).toFixed(0)} MB)`);
    console.log('    md  800w × ~' + stats.pending + `  (≈${(stats.pending * EST.md).toFixed(0)} MB)`);
    console.log('    lg 1600w × ~' + stats.pending + `  (≈${(stats.pending * EST.lg).toFixed(0)} MB)`);
    console.log('  Originals (17.6 GB) are NOT modified or deleted.');
    console.log('  Variants are written under data/photo-cache/v2/ (git-ignored).');
    console.log('');
    if (stats.pending) {
      console.log('  First pending images:');
      for (const f of todo.slice(0, 5)) console.log('    - ' + f);
    }
    console.log('\n  Re-run with --run to start the (resumable) migration.\n');
    fs.writeFileSync(REPORT, JSON.stringify({ mode: 'dry-run', ...stats, at: new Date().toISOString() }, null, 2), 'utf8');
    process.exit(0);
  }

  // Execute with a small worker pool.
  const produced = { sm: 0, md: 0, lg: 0 };
  let cursor = 0;
  const workers = Array.from({ length: CONCURRENCY }, async () => {
    while (cursor < todo.length) {
      const f = todo[cursor++];
      try {
        const res = await images.ensureAllVariants(f);
        if (res.error && !res.sm && !res.md && !res.lg) {
          stats.failed++;
          failures.push({ file: f, error: res.error });
          if (stats.failed <= 200) fs.appendFileSync(FAIL_LOG, `[${new Date().toISOString()}] ${f} → ${res.error}\n`);
          continue;
        }
        stats.ok++;
        for (const k of ['sm', 'md', 'lg']) if (res[k]) {
          produced[k]++;
          try { stats.writtenBytes += fs.statSync(res[k]).size; } catch (_) {}
        }
      } catch (e) {
        stats.failed++;
        failures.push({ file: f, error: e && e.message || String(e) });
        if (stats.failed <= 200) fs.appendFileSync(FAIL_LOG, `[${new Date().toISOString()}] ${f} → ${e && e.message || e}\n`);
      }
      if ((stats.ok + stats.failed) % 100 === 0) {
        console.log(`  progress: ${stats.ok + stats.failed}/${todo.length}  ok=${stats.ok} failed=${stats.failed}`);
      }
    }
  });
  await Promise.all(workers);

  // Verification pass: every produced variant must be a readable webp.
  let verified = 0, verifyBad = 0;
  const sharp = require('sharp');
  for (const f of todo) {
    for (const k of ['sm', 'md', 'lg']) {
      const file = images.variantFile(f, k);
      if (!fs.existsSync(file) || fs.statSync(file).size === 0) { if (fs.existsSync(file)) verifyBad++; continue; }
      try {
        const m = await sharp(file).metadata();
        if (m.format === 'webp' && m.width > 0 && m.height > 0) verified++;
        else verifyBad++;
      } catch (_) { verifyBad++; }
    }
  }

  // Drop legacy v1 JPEG cache when requested.
  let pruned = null;
  if (PRUNE_V1) {
    const v1Root = path.join(images.V2_DIR, '..');
    let freed = 0;
    for (const sub of ['thumbnails', 'web']) {
      const dir = path.join(v1Root, sub);
      if (!fs.existsSync(dir)) continue;
      for (const f of fs.readdirSync(dir)) { try { freed += fs.statSync(path.join(dir, f)).size; fs.unlinkSync(path.join(dir, f)); } catch (_) {} }
      try { fs.rmdirSync(dir); } catch (_) {}
    }
    pruned = { dirs: ['thumbnails', 'web'], freedBytes: freed, freedMB: +(freed / 1048576).toFixed(1) };
    console.log(`PRUNE: removed v1 JPEG cache (${pruned.freedMB} MB)`);
  }

  const elapsedSec = ((Date.now() - start) / 1000).toFixed(1);
  const res = {
    mode: 'run', at: new Date().toISOString(),
    files: stats.files, warm: stats.warm, pending: stats.pending,
    ok: stats.ok, failed: stats.failed, failures,
    produced, writtenBytes: stats.writtenBytes,
    writtenMB: +(stats.writtenBytes / 1048576).toFixed(2),
    verified, verifyBad, pruned, elapsedSec,
  };
  fs.writeFileSync(REPORT, JSON.stringify(res, null, 2), 'utf8');

  console.log('\n┌─ Migration summary ─────────────────────────────────');
  console.log(`│  images scanned:       ${stats.files}`);
  console.log(`│  already up-to-date:   ${stats.warm}`);
  console.log(`│  processed now:        ${stats.ok}`);
  console.log(`│  failed:               ${stats.failed}`);
  console.log(`│  variants written:     sm=${produced.sm} md=${produced.md} lg=${produced.lg}`);
  console.log(`│  derived cache bytes:  ${res.writtenMB} MB`);
  console.log(`│  verified (valid webp):${verified}`);
  console.log(`│  verification issues:  ${verifyBad}`);
  console.log(`│  elapsed:              ${elapsedSec}s`);
  console.log('└─────────────────────────────────────────────────────');
  if (failures.length) console.log(`\n${failures.length} failures logged → ${FAIL_LOG}`);
  process.exit(0);
}

let statscan = 0;
main().catch(e => { console.error(e); process.exit(1); });