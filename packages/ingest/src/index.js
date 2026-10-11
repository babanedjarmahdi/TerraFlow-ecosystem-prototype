#!/usr/bin/env node
// TerraFlow Gallery — Import Excel → properties.json + photo folder matching
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const XLSX = require('xlsx');
const llm = require('../../ai/src');
const tfengine = require('./tfengine');

// LLM layer is OPTIONAL & NEVER auto-assigns photos — it only enriches the
// manual-review tier as a second opinion on name extraction. If llm-key.json is
// absent, every llm.* call is a no-op and matching stays purely rule-based.
llm.loadConfig();

const EXCEL_PATH = 'C:/Users/USER/Desktop/CRM_GPT_Immobilier_Employees_V8_10_2_2.xlsx';
const PHOTO_ROOT = 'D:/GPT immobilier/صور وفيديوهات';
// Sold-photos root: folders here feed matching like the main root, but any
// property linked to a folder inside it is marked "مباع" (sold) by default.
const SOLD_PHOTOS_ROOT = 'D:/GPT immobilier/ض تم البيع';
const OUT_ROOT = path.join(__dirname, '..', '..', '..');
const OUTPUT_DIR = path.join(OUT_ROOT, 'data');
const OUTPUT_FILE = path.join(OUTPUT_DIR, 'properties.json');
const BACKUP_DIR = path.join(OUTPUT_DIR, 'backups');
const BRANCH_SOURCES_FILE = path.join(OUTPUT_DIR, 'branch-sources.json');

const SHEET_NAME = 'العقارات';

// Multi-branch source config. Each branch points at its own Excel + photos root
// (updated daily). The active single-branch globals (EXCEL_PATH / PHOTO_ROOT /
// SHEET_NAME / ACTIVE_BRANCH) stay for the legacy pipeline path; main() runs the
// loop over ALL configured branches so both "الفرع 1 GPT immobilier" and
// "الفرع 2 المبدع للعقار" import & match independently.
let ACTIVE_BRANCH = null;

function loadBranchSources() {
  try {
    if (fs.existsSync(BRANCH_SOURCES_FILE)) {
      const raw = JSON.parse(fs.readFileSync(BRANCH_SOURCES_FILE, 'utf8'));
      if (Array.isArray(raw.branches) && raw.branches.length) {
        const list = raw.branches
          .filter(b => b && b.id && b.excel && b.photos)
          .map(b => ({ id: String(b.id).trim(), name: b.name || b.id, excel: b.excel, photos: b.photos, sheet: b.sheet || 'العقارات' }));
        if (list.length) return list;
      }
    }
  } catch (e) {
    console.error('[CONFIG] Could not read branch-sources.json:', e.message);
  }
  // Fallback: single legacy GPT branch hardcoded above.
  return [{ id: 'local-central', name: 'GPT immobilier', excel: EXCEL_PATH, photos: PHOTO_ROOT, sheet: SHEET_NAME }];
}
const BRANCH_SOURCES = loadBranchSources();

// `--rematch`: force a FULL re-match of every property against every source
// (both photo folders, Google Earth KML, Excel, DB) instead of only the new or
// previously-unmatched records. Explicit manual pins in manual-matches.json are
// preserved and their folders are protected from being grabbed by other matches.
let REMATCH = process.argv.includes('--rematch');
const OVERRIDES_FILE_READ = path.join(OUTPUT_DIR, 'overrides.json');
const MANUAL_MATCHES_FILE = path.join(OUTPUT_DIR, 'manual-matches.json');

// Always-on monitor mode (--watch): runs the full pipeline forever, watching
// every source, with compact output and a crash-proof loop.
const MONITOR_MODE = process.argv.includes('--watch');
let UI_QUIET = MONITOR_MODE;
const MONITOR_LOG = path.join(OUTPUT_DIR, 'import-watch.log');
function mlog(msg) { try { fs.appendFileSync(MONITOR_LOG, `[${new Date().toISOString()}] ${msg}\n`, 'utf8'); } catch (_) {} }

// Read the DB (data/properties.json). It is the MASTER store: the Excel import
// only merges NEW rows in and never deletes or replaces existing records.
// Absent/corrupt file → empty list.
function readPropsFile() {
  try { return JSON.parse(fs.readFileSync(OUTPUT_FILE, 'utf8')); } catch (_) { return []; }
}

// ── Helpers ──────────────────────────────────────────

function clean(s) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
}

function excelDate(v) {
  if (typeof v !== 'number' || !isFinite(v)) return null;
  const ms = Math.round((v - 25569) * 86400 * 1000);
  const d = new Date(ms);
  if (isNaN(d.getTime())) return null;
  const y = d.getUTCFullYear();
  if (y < 2020 || y > 2035) return null;
  return d.toISOString().slice(0, 10);
}

// ── Price parsing (from extract.js) ──────────────────

function parsePriceTokens(s) {
  const out = [];
  const re = /(\d+(?:[.,]\d+)?)\s*(B|b|مليار)|(\d+(?:[.,]\d+)?)\s*(M|م(?!تر))|(\d+(?:\s?\d+)*)/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    if (m[1] !== undefined) out.push(parseFloat(m[1].replace(',', '.')) * 1e9);
    else if (m[3] !== undefined) out.push(parseFloat(m[3].replace(',', '.')) * 1e6);
    else { const n = parseFloat(m[5].replace(/\s/g, '')); if (isFinite(n)) out.push(n); }
  }
  return out;
}

function parsePrice(v) {
  if (typeof v === 'number') return isFinite(v) && v > 0 ? v : null;
  const s = String(v).trim();
  if (!s) return null;
  const vals = parsePriceTokens(s);
  if (!vals.length) return null;
  const mn = Math.min(...vals), mx = Math.max(...vals);
  return Math.round((mn + mx) / 2);
}

function priceConfidence(v) {
  if (typeof v === 'number') return v >= 100000 ? 'high' : 'low';
  const s = String(v).trim();
  if (!s) return null;
  if (/B|M/i.test(s)) return 'high';
  const n = parseFloat(String(v).replace(/[^\d.]/g, ''));
  if (!isFinite(n)) return 'low';
  return n >= 100000 ? 'high' : 'low';
}

function isPerM2(s) {
  return /للمتر|\/م|م²|per\s*m/i.test(String(s));
}

// ── Folder name parsing ──────────────────────────────

// Canonical property types — ONLY values that appear in the Excel (العقارات sheet).
const EXCEL_TYPES = ['منزل', 'أرض', 'كركاس', 'محل', 'محل تجاري', 'محل + منزل', 'كراج', 'شقة', 'سومي فيني افونسي', 'منزل سومي فيني', 'مزرعة'];

// Folder-name aliases → canonical Excel type (used for photo-folder matching).
const TYPE_ALIASES = {
  'أرض': 'أرض', 'ارض': 'أرض', 'اراضي': 'أرض',
  'منزل': 'منزل', 'دوار': 'منزل', 'دار': 'منزل',
  'فيلا': 'فيلا',
  'شقة': 'شقة', 'أبارتمون': 'شقة', 'ابارتمون': 'شقة', 'أبارتمن': 'شقة', 'ابارتمن': 'شقة', 'أبارتمو': 'شقة', 'ابارتمو': 'شقة',
  'محل': 'محل',
  'مكتب': 'مكتب',
  'كركاس': 'كركاس', 'كاركاس': 'كركاس',
  'كراج': 'كراج', 'قراج': 'كراج',
  'جنان': 'جنان',
  'مشروع': 'مشروع',
  'محل تجاري': 'محل تجاري',
  'محل + منزل': 'محل + منزل',
  'سومي فيني افونسي': 'سومي فيني افونسي',
  'منزل سومي فيني': 'منزل سومي فيني',
  'مزرعة': 'مزرعة',
};

function normalizeType(t) {
  const s = clean(t);
  if (TYPE_ALIASES[s]) return TYPE_ALIASES[s];
  // Multi-word Excel types may appear inside a longer folder name.
  for (const et of EXCEL_TYPES) {
    if (et.split(/\s+/).length > 1 && s.includes(et)) return et;
  }
  return s || 'أخرى';
}

// Strict variant for the Excel نوع العقار column: the result must be one of
// the types that actually exist in the Excel, otherwise 'أخرى' (no type).
function excelType(t) {
  const n = normalizeType(t);
  return EXCEL_TYPES.includes(n) ? n : 'أخرى';
}

// A type is "known" when it is a real Arabic property type and not a code-like word.
function isTypeKnown(t) {
  const s = clean(t);
  if (!s || s === 'أخرى') return false;
  if (/^[A-Za-z0-9]+$/.test(s)) return false;
  return true;
}

// ── Arabic text normalization ────────────────────────

function normalizeArabic(s) {
  return clean(s)
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[ًٌٍَُِّْٰٓٔ]/g, '')
    .replace(/[«»"'،,.;:!؟?()\[\]{}|/\\]/g, ' ')
    .replace(/[éèêë]/g, 'e')
    .replace(/\s+/g, ' ')
    .trim();
}

// Generic filler / non-identifying tokens
const STOP_WORDS = new Set([
  'العقد', 'عقد', 'المالك', 'مالك', 'السعر', 'سعر', 'قابل', 'التفاوض', 'تفاوض', 'لتفاوض',
  'للتفاوض', 'عرفي', 'مسجل', 'بوتيكي', 'كارني', 'كتابي', 'دوبل', 'البيع', 'بيع', 'المبادلة',
  'مبادلة', 'ناحية', 'الموقع', 'مليون', 'الف', 'دينار', 'دج', 'شارع', 'المتر', 'الطريق',
  'قبل', 'بعد', 'عند', 'فيه', 'فيها', 'مع', 'هذا', 'هذه', 'ليس', 'على', 'الى', 'إلى',
  'بين', 'ان', 'أن', 'كل', 'لا', 'منه', 'لها', 'وله', 'التي', 'الذي', 'هناك', 'لكن',
  'واحد', 'واحدة', 'حي', 'حي', 'وسط', 'عرض', 'الشارع', 'شارع', 'العقار', 'ديار', 'التنقيل',
]);

function sigTokens(s) {
  const norm = normalizeArabic(s);
  const out = [];
  for (const t of norm.split(/\s+/)) {
    if (!t) continue;
    if (t.length < 3) continue;
    if (/^\d+([.,]\d+)?م?$/.test(t)) continue; // area-like numbers (60م, 100)
    if (STOP_WORDS.has(t)) continue;
    out.push(t);
  }
  return [...new Set(out)];
}

// ── Photo folder scanning ────────────────────────────

const FOLDER_CODE_RE = /^([A-Za-z]{1,4}\d+(?:[.,]\d+)?[A-Za-z]*)\s+/;
const TYPE_AREA_RE = /^(\S+)\s+(\d+(?:[.,]\d+)?)\s*(م|هكتار|ه\s*)/i;

function parseFolderName(name) {
  let code = '';
  let rest = name;
  const codeMatch = name.match(FOLDER_CODE_RE);
  if (codeMatch) { code = codeMatch[1].toUpperCase(); rest = name.slice(codeMatch[1].length); }

  let type, area;
  const m = rest.match(TYPE_AREA_RE);
  if (m) {
    type = normalizeType(m[1]);
    area = parseFloat(m[2].replace(',', '.'));
    if (/هكتار|^ه\s*$/i.test(m[3])) area = area * 10000; // hectares → m²
  } else {
    const words = rest.split(/\s+/);
    type = normalizeType(words[0] || '');
  }
  if (!isFinite(area)) area = null;

  const typeNorm = normalizeType(type);
  return { type: typeNorm, typeKnown: isTypeKnown(typeNorm), area, code, raw: name };
}

// Significant identity tokens of a folder (type word, area and the row-code stripped)
function folderSigTokens(folder) {
  const parsed = parseFolderName(folder.name);
  let rest = folder.name;
  if (parsed.code) rest = folder.name.slice(FOLDER_CODE_RE.exec(folder.name)[1].length);
  const typeTok = normalizeArabic(parsed.type);
  const toks = sigTokens(rest).filter(t => t !== typeTok);
  return toks;
}

// Does the property folder hold a primary sub-folder ("logo", "processed", …)?
function hasPrioritySubfolder(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return false; }
  for (const ev of entries) {
    if (ev.isDirectory() && PRIORITY_DIRS.has(ev.name.toLowerCase())) return true;
  }
  return false;
}

function scanPhotoFolders(src = null) {
  const root = src ? src.photos : PHOTO_ROOT;
  const branchId = src ? src.id : (ACTIVE_BRANCH ? ACTIVE_BRANCH.id : 'local-central');
  if (!fs.existsSync(root)) {
    console.error('[WARN] Photo root not found:', root);
    return [];
  }
  // Recursive image count: property folders often contain subfolders ("logo",
  // "processed", …), so count images at every depth until we find photos.
  const countPhotos = dir => {
    let n = 0;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return n; }
    for (const ev of entries) {
      const fp = path.join(dir, ev.name);
      if (ev.isDirectory()) n += countPhotos(fp);
      else if (/\.(jpg|jpeg|png|heic|webp|heif)$/i.test(ev.name)) n++;
    }
    return n;
  };
  const scanOneRoot = (base, sold) => {
    const out = [];
    let entries = [];
    try { entries = fs.readdirSync(base, { withFileTypes: true }); } catch (_) { return out; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const parsed = parseFolderName(e.name);
      const fullPath = path.join(base, e.name);
      const photoCount = countPhotos(fullPath);
      out.push({
        name: e.name,
        path: fullPath,
        branchId,
        type: parsed.type,
        typeKnown: parsed.typeKnown,
        area: parsed.area,
        code: parsed.code,
        photoCount,
        prioritySub: hasPrioritySubfolder(fullPath),
        sold,
      });
    }
    return out;
  };
  const folders = scanOneRoot(root, false);
  // The sold-photos root belongs to the legacy/central GPT branch. Folders found
  // there are matched against Excel/DB properties exactly like the main root, and
  // properties linked to them are marked "مباع" (sold) in main()'s final sweep.
  const isCentral = !src || src.id === 'local-central';
  if (isCentral && fs.existsSync(SOLD_PHOTOS_ROOT)) {
    const soldFolders = scanOneRoot(SOLD_PHOTOS_ROOT, true);
    if (soldFolders.length) console.log(`[IMPORT] Found ${soldFolders.length} photo folder(s) in sold root: ${SOLD_PHOTOS_ROOT}`);
    folders.push(...soldFolders);
  }
  return folders;
}

// Every photo folder that matched NO Excel property becomes its own property,
// so photos are never lost and a folder never silently disappears. Rerun-safe:
// ids are reused from the previous run (keyed by folder path); a folder-only
// record is only created for folders no Excel property claimed this run, so if
// the folder later gets an Excel row it stops being duplicated.
function folderOnlyProperties(properties, folders, protectedPaths) {
  const usedIds = new Set(properties.map(p => p.id));

  const prevFolderToId = new Map();
  const prevByIdFolder = new Map();
  if (fs.existsSync(OUTPUT_FILE)) {
    try {
      for (const p of JSON.parse(fs.readFileSync(OUTPUT_FILE, 'utf8'))) {
        if (p.source === 'folder' && p.photosDir) prevByIdFolder.set(p.id, path.normalize(p.photosDir));
      }
      for (const [id, fp] of prevByIdFolder) prevFolderToId.set(fp, id);
    } catch (_) {}
  }

  // A folder already held by an existing DB property (an auto-match or a
  // previous folder-only record) is never duplicated — the DB is the master.
  const usedPaths = new Set(properties.filter(p => p.photosDir).map(p => path.normalize(p.photosDir)));
  for (const fp of prevFolderToId.keys()) usedPaths.add(fp);

  // Folders merged away as same-image duplicates (persisted claims) must NEVER
  // become folder-only properties again — otherwise the duplicate resurrects.
  const OVERRIDES_FILE = path.join(OUTPUT_DIR, 'overrides.json');
  try {
    if (fs.existsSync(OVERRIDES_FILE)) {
      const ov = JSON.parse(fs.readFileSync(OVERRIDES_FILE, 'utf8'));
      for (const fp of (ov.folderClaims || [])) usedPaths.add(path.normalize(String(fp)));
    }
  } catch (_) {}

  // User-pinned folders (manual matches) are never mirrored as folder-only —
  // they already belong to a property by explicit choice.
  if (protectedPaths) {
    for (const fp of protectedPaths) usedPaths.add(path.normalize(fp));
  }

  const branchNameOf = id => (BRANCH_SOURCES.find(s => s.id === id) || {}).name || id;
  const created = [];
  let counter = 1;
  for (const f of folders) {
    // Folders from the sold root are NEVER mirrored into the gallery. A folder
    // there that has no DB/Excel property is a sold listing — the gallery must
    // not show it at all (only DB-matched properties stay, marked "مباع").
    if (f.sold) continue;
    if (usedPaths.has(path.normalize(f.path)) || !(f.photoCount > 0)) continue;
    let id = prevFolderToId.get(path.normalize(f.path));
    if (!id && f.code && !usedIds.has(f.code)) id = f.code;
    if (!id) { while (usedIds.has('FOLDER-' + counter)) counter++; id = 'FOLDER-' + counter++; }
    usedIds.add(id);
    created.push({
      id,
      type: f.typeKnown ? f.type : 'أخرى',
      status: 'متوفر',
      location: f.location || null,
      area: f.area || null,
      priceOriginal: '', priceNum: null, priceType: null,
      owner: '', seller: 'مع المالك', phone: '',
      notes: '', description: '',
      dateAdded: new Date().toISOString().slice(0, 10),
      listedAt: new Date().toISOString().slice(0, 10),
      saleDate: '', coords: null, googleMapsUrl: '', googleEarthUrl: '',
      photosDir: f.path,
      visibility: 'public',
      branchId: f.branchId,
      branchName: branchNameOf(f.branchId),
      source: 'folder',
      propertyName: f.name,
    });
  }
  return created;
}

// NAME-HOME: folder-only records whose photo folder is missing (moved to the
// sold root, renamed, or never linked at creation) are re-attached by NAME to
// whichever photo folder currently matches — scanning BOTH roots. matchPhotos
// is corpus-based (owner/notes) and recoverUnclaimedFolders only considers
// Excel/DB records, so an empty-corpus folder-only stub like "ارض 110م ناحية
// التزوز الفلاحة قبل الميدان" would otherwise stay permanently unlinked while
// its folder idles as an orphan. Rerun-safe + DB-master: only folders NO
// property currently owns are eligible, so a healthy link is never disturbed
// and a bounds-folder that belongs to somebody else is never stolen.
// Returns the number of records re-linked.
function nameHomeFolderStubs(prevProps, folders, keepPaths) {
  const OVERRIDES_FILE = path.join(OUTPUT_DIR, 'overrides.json');
  const persisted = new Set(); // folders merged away as same-image duplicates — never resurface
  try {
    if (fs.existsSync(OVERRIDES_FILE)) {
      const ov = JSON.parse(fs.readFileSync(OVERRIDES_FILE, 'utf8'));
      for (const fp of (ov.folderClaims || [])) persisted.add(path.normalize(String(fp)));
    }
  } catch (_) {}

  const normKey = s => normalizeArabic(s).replace(/\s+/g, ' ');
  const tokenOverlap = (a, b) => {
    const ta = sigTokens(a), tb = sigTokens(b);
    if (!ta.length || !tb.length) return 0;
    const sa = new Set(ta);
    let inter = 0;
    for (const t of tb) if (sa.has(t)) inter++;
    return inter / Math.max(ta.length, tb.length);
  };
  const areaOk = (p, f) => !p.area || !f.area || Math.abs(p.area - f.area) <= 0.06 * Math.max(p.area, f.area);

  // Folders no property currently owns → fair game for name-homing.
  const owned = new Set();
  for (const p of prevProps) if (p.photosDir) owned.add(path.normalize(p.photosDir));
  const unclaimed = folders.filter(f => {
    if (f.photoCount <= 0) return false;
    const n = path.normalize(f.path);
    if (owned.has(n)) return false;
    if (persisted.has(n)) return false;
    if (keepPaths && keepPaths.has(n)) return false;
    return true;
  });
  if (!unclaimed.length) return 0;

  // Candidates: folder-only records with a missing or dead photo link.
  const candidates = prevProps.filter(p => p.source === 'folder' && (!p.photosDir || !fs.existsSync(p.photosDir)));
  if (!candidates.length) return 0;

  let linked = 0;

  // Phase 1 — exact normalized name equality (folder name == display name).
  const byKey = new Map();
  for (const f of unclaimed) {
    const k = normKey(f.name);
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(f);
  }
  const unclaimedPool = new Set(unclaimed);
  for (const p of candidates) {
    if (p.photosDir) continue;
    const key = normKey(p.propertyName || p.owner || '');
    if (!key) continue;
    const bucket = (byKey.get(key) || []).slice().sort((a, b) => b.photoCount - a.photoCount);
    if (!bucket.length) continue;
    const best = bucket[0];
    p.photosDir = best.path;
    p.matchAuto = false;
    linked++;
    unclaimedPool.delete(best);
    byKey.get(key).splice(byKey.get(key).indexOf(best), 1);
  }

  // Phase 2 — token overlap ≥ 50% with area sanity for the leftovers.
  const rest = candidates.filter(p => !p.photosDir);
  if (rest.length && unclaimedPool.size) {
    const pool = [...unclaimedPool];
    for (const p of rest) {
      const name = normKey(p.propertyName || p.owner || '');
      if (!name) continue;
      let best = null, bestSim = 0.5;
      for (const f of pool) {
        if (!areaOk(p, f)) continue;
        const sim = tokenOverlap(f.name, name);
        if (sim > bestSim) { bestSim = sim; best = f; }
      }
      if (!best) continue;
      p.photosDir = best.path;
      p.matchAuto = false;
      linked++;
      pool.splice(pool.indexOf(best), 1);
    }
  }
  return linked;
}

// NAME-RECOVERY: an unmatched photo folder that carries the owner's name of an
// unmatched Excel/DB property is attached to THAT property instead of becoming a
// folder-only gallery entry. Enforces the user rule: one folder ↔ one property,
// and a matched property never appears twice in the gallery. Rerun-safe (only
// folders no property claimed this run are considered); folders permanently
// claimed via overrides.folderClaims (merged away as same-image duplicates) are
// never resurrected. Folders with a "processed"/"logo" sub-folder win over
// generic ones when several folders could match the same owner.
function recoverUnclaimedFolders(properties, folders, folderClaims, keepPaths) {
  const OVERRIDES_FILE = path.join(OUTPUT_DIR, 'overrides.json');
  const persistedClaims = new Set();
  const blocked = new Set();
  try {
    if (fs.existsSync(OVERRIDES_FILE)) {
      const ov = JSON.parse(fs.readFileSync(OVERRIDES_FILE, 'utf8'));
      for (const fp of (ov.folderClaims || [])) persistedClaims.add(path.normalize(String(fp)));
      for (const id of (ov.unmatch || [])) if (id) blocked.add(String(id));
    }
  } catch (_) {}

  const claimedPaths = new Set(); // folders a property already owns this run
  if (folderClaims) {
    for (const [fp, ids] of folderClaims) {
      if (ids && ids.length) claimedPaths.add(fp);
    }
  }
  const targets = folders.filter(f =>
    f.photoCount > 0 && !claimedPaths.has(f.path) && !persistedClaims.has(path.normalize(f.path)) && !f.protected
    && !(keepPaths && keepPaths.has(path.normalize(f.path))));

  const unmatched = properties.filter(p => !p.photosDir && p.source !== 'folder' && !blocked.has(p.id));
  if (!targets.length || !unmatched.length) return [];

  // Rehydrate the identity tokens matchPhotos cleans up, so scoring is reused.
  for (const f of targets) {
    f.__sigTokens = folderSigTokens(f);
    f.__tokenSet = new Set(f.__sigTokens);
  }
  for (const p of unmatched) {
    p.__ownerTokens = sigTokens(p.owner || '');
    p.__ownerSet = new Set(p.__ownerTokens);
    p.__sellerTokens = sigTokens(p.seller || '');
    p.__sellerSet = new Set(p.__sellerTokens);
    p.__tokens = sigTokens([p.owner, p.seller, p.location, p.description, p.notes].filter(Boolean).join(' '));
    p.__tokenSet = new Set(p.__tokens);
  }

  const candidates = [];
  for (const f of targets) {
    for (const p of unmatched) {
      const r = scoreCandidate(p, f);
      const ownerCount = p.__ownerTokens.length + p.__sellerTokens.length;
      const coverage = r.ownerScore; // uncapped name coverage
      // The folder must carry at least half of the registered owner's name —
      // same identity confirmation as the name gate, applied here to skip the
      // duplicate folder-only entry.
      if (!ownerCount || coverage < 0.5) continue;
      if (!isEligible(r, p.area, p.branchId, true)) continue;
      candidates.push({ p, f, conf: effConf(r.conf, f), coverage, priority: f.prioritySub ? 1 : 0 });
    }
  }
  // Highest name coverage first → priority sub-folder folders → highest confidence.
  candidates.sort((a, b) => b.coverage - a.coverage || b.priority - a.priority || b.conf - a.conf);

  const folderTaken = new Set(), propTaken = new Set();
  const recovered = [];
  for (const c of candidates) {
    if (folderTaken.has(c.f.path) || propTaken.has(c.p.id)) continue;
    c.p.photosDir = c.f.path;
    c.p.matchAuto = true;
    c.p.matchConfidence = Math.round(c.conf * 100) / 100;
    folderTaken.add(c.f.path);
    propTaken.add(c.p.id);
    if (folderClaims) {
      if (!folderClaims.has(c.f.path)) folderClaims.set(c.f.path, []);
      folderClaims.get(c.f.path).push(c.p.id);
    }
    recovered.push(c.p);
  }

  // Remove the temporary scoring fields.
  for (const p of unmatched) {
    delete p.__ownerTokens;
    delete p.__ownerSet;
    delete p.__sellerTokens;
    delete p.__sellerSet;
    delete p.__tokens;
    delete p.__tokenSet;
  }
  return recovered;
}

// ── Real photo dates + same-image duplicate detection ──
// The photo folder is the freshest evidence of when a property was listed:
// photos carry EXIF capture dates (DateTimeOriginal) and, when absent, file
// times. A folder's photo creation date = the EARLIEST of those. Same-image
// folders (identical photo content across two different folder names) are the
// same property — used to merge cross-source duplicates (folder vs Excel/DB).
const IMG_RE = /\.(jpe?g|png|gif|webp|tiff?|bmp)$/i;
const photoMetaCache = new Map();

function exifDateOf(buf) {
  try {
    let tiffBase = -1;
    const head4 = buf.toString('latin1', 0, 4);
    if (buf.length > 8 && (head4 === 'II*\u0000' || head4 === 'MM\u0000*')) tiffBase = 0;
    else {
      let i = 2;
      while (i + 4 < buf.length) {
        if (buf[i] !== 0xFF) break;
        const len = buf.readUInt16BE(i + 2);
        if (len < 2) break;
        if (buf[i + 1] === 0xE1 && len >= 8 && buf.toString('latin1', i + 4, i + 10) === 'Exif\u0000\u0000') { tiffBase = i + 10; break; }
        i += 2 + len;
      }
    }
    if (tiffBase < 0) return null;
    const ii = buf.toString('latin1', tiffBase, tiffBase + 2);
    if (ii !== 'II' && ii !== 'MM') return null;
    const le = ii === 'II';
    const rd = o => le ? buf.readUInt16LE(tiffBase + o) : buf.readUInt16BE(tiffBase + o);
    const rdl = o => le ? buf.readUInt32LE(tiffBase + o) : buf.readUInt32BE(tiffBase + o);
    if (rd(2) !== 42) return null;
    const ifd0 = tiffBase + rdl(4);
    const n0 = rd(ifd0 - tiffBase);
    let exifPos = -1;
    for (let k = 0; k < n0; k++) {
      const e = ifd0 + 2 + k * 12;
      if (rd(e - tiffBase) === 0x8769) { exifPos = e - tiffBase; break; }
    }
    if (exifPos < 0) return null;
    const exBase = tiffBase + rdl(exifPos + 8);
    const nEx = rd(exBase - tiffBase);
    for (let k = 0; k < nEx; k++) {
      const e = exBase + 2 + k * 12;
      if (rd(e - tiffBase) !== 0x9003) continue;
      const type = rd(e - tiffBase + 2);
      const cnt = rdl(e - tiffBase + 4);
      if (type !== 2 || cnt < 1) return null;
      const off = cnt <= 4 ? e + 8 : tiffBase + rdl(e - tiffBase + 8);
      const s = buf.toString('latin1', off, off + Math.min(cnt, 64)).replace(/\u0000.*$/, '').trim();
      const m = s.match(/^(\d{4}):(\d{2}):(\d{2})/);
      if (m) return m[1] + '-' + m[2] + '-' + m[3];
      return null;
    }
    return null;
  } catch (_) { return null; }
}

function sha(b) { return crypto.createHash('sha256').update(b).digest('hex'); }

// Walk a photo folder (recursively) and collect, per image, its EXIF date (or
// file time when EXIF is absent). Returns { createdDate, sigSet, count } where
// createdDate = the EARLIEST photo date in the folder — the day the property was
// first photographed (its true photo creation date), not the last photo added.
// Same-image folders (identical photo content across two different folder
// names) are the same property — used to merge cross-source duplicates
// (folder vs Excel/DB).
function scanPhotoFolder(dir) {
  const cacheKey = path.normalize(dir);
  if (photoMetaCache.has(cacheKey)) return photoMetaCache.get(cacheKey);
  const dates = [];
  const sigSet = [];
  let count = 0;
  const walk = d => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const ev of entries) {
      const fp = path.join(d, ev.name);
      if (ev.isDirectory()) { walk(fp); continue; }
      if (!ev.isFile() || !IMG_RE.test(ev.name)) continue;
      let st;
      try { st = fs.statSync(fp); } catch (_) { continue; }
      if (st.size < 1) continue;
      count++;
      const fd = fs.openSync(fp, 'r');
      const head = Buffer.alloc(Math.min(st.size, 24 * 1024));
      const nh = fs.readSync(fd, head, 0, head.length, 0);
      let tail = Buffer.alloc(0);
      if (st.size > 24 * 1024) { tail = Buffer.alloc(24 * 1024); fs.readSync(fd, tail, 0, tail.length, st.size - tail.length); }
      fs.closeSync(fd);
      const ex = exifDateOf(head.subarray(0, nh));
      if (ex) dates.push(ex);
      else {
        const t = st.mtimeMs || st.birthtimeMs || st.ctimeMs;
        if (t > 0) dates.push(new Date(t).toISOString().slice(0, 10));
      }
      if (st.size >= 1024) sigSet.push(sha(Buffer.concat([head.subarray(0, nh), tail])));
    }
  };
  walk(dir);
  // Earliest photo date = when the property was first photographed/created.
  const createdDate = dates.length ? dates.sort()[0] : null;
  const result = { createdDate, sigSet: sigSet, count };
  photoMetaCache.set(cacheKey, result);
  return result;
}

const sigOverlap = (a, b) => {
  const sa = new Set(a.sigSet), sb = new Set(b.sigSet);
  let inter = 0;
  for (const h of sa) if (sb.has(h)) inter++;
  const minLen = Math.min(a.sigSet.length, b.sigSet.length);
  return minLen >= 2 ? inter / minLen : 0;
};

// Merges properties that share identical photos across DIFFERENT folder paths
// (a photo folder vs an Excel/DB duplicate of the same property). Uses the best
// record (same ranking as folder reconciliation); for the duplicate's upload
// date it keeps the NEWEST of sub-original dates. Reuses reconcileFolderDuplicates
// semantics so dedupe, suppression, overrides cleanup & folders-blacklist stay
// consistent. Returns number of merged properties.
function reconcileImageDuplicates(props) {
  const groups = new Map();
  for (const p of props) {
    if (!p.photosDir || !fs.existsSync(p.photosDir)) continue;
    const meta = scanPhotoFolder(p.photosDir);
    if (meta.sigSet.length < 2 || meta.count < 2) continue;
    const key = path.normalize(p.photosDir).toLowerCase();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }
  if (groups.size < 2) return 0;

  // Cluster folders by image-signature overlap.
  const dirs = [...groups.keys()];
  const clusters = [];
  const used = new Set();
  for (let i = 0; i < dirs.length; i++) {
    if (used.has(dirs[i])) continue;
    const c = [dirs[i]];
    used.add(dirs[i]);
    const ma = scanPhotoFolder(groups.get(dirs[i])[0].photosDir);
    for (let j = i + 1; j < dirs.length; j++) {
      if (used.has(dirs[j])) continue;
      const mb = scanPhotoFolder(groups.get(dirs[j])[0].photosDir);
      if (sigOverlap(ma, mb) >= 0.8) { c.push(dirs[j]); used.add(dirs[j]); }
    }
    if (c.length > 1) clusters.push(c);
  }
  if (!clusters.length) return 0;

  const mergeFields = ['owner', 'seller', 'phone', 'notes', 'description', 'propertyName',
    'priceOriginal', 'priceNum', 'priceType', 'location', 'area', 'saleDate',
    'coords', 'googleMapsUrl', 'googleEarthUrl', 'folderDate', 'dateAdded', 'updatedAt'];
  const rank = p => {
    let r = 0;
    if (p.removed) r -= 600;
    if (p.matchManual) r += 1000;
    if (p.propertyName || p.owner) r += 400;
    if (/^FOLDER-\d+/.test(p.id)) r -= 400;
    if (p.source === 'folder') r -= 150;
    if (p.id.startsWith('?')) r -= 100;
    if (/^[A-Za-z]{1,3}\d+[A-Za-z@]*$/.test(p.id)) r += 120;
    return r;
  };

  let removedCount = 0;
  const removedIds = [];
  const removedFolders = [];
  for (const cluster of clusters) {
    const list = cluster.flatMap(d => groups.get(d));
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => rank(b) - rank(a) || String(a.id).localeCompare(String(b.id)));
    const keep = sorted[0];
    for (const dup of sorted.slice(1)) {
      for (const f of mergeFields) {
        const dv = dup[f], kv = keep[f];
        if (dv === undefined || dv === null || dv === '') continue;
        if (kv === undefined || kv === null || kv === '') keep[f] = dv;
        else if (String(dv).length > String(kv).length && f !== 'updatedAt') keep[f] = dv;
      }
      // Newest upload date of the same property wins.
      if (String(dup.dateAdded || '') > String(keep.dateAdded || '')) keep.dateAdded = dup.dateAdded;
      // Keep the LATER photo creation date of the merged copies (the fresher shoot).
      if (dup.photoDate) {
        if (String(dup.photoDate) > String(keep.photoDate || '')) keep.photoDate = dup.photoDate;
        delete dup.photoDate;
      }
      if (dup.photosDir) removedFolders.push(path.normalize(dup.photosDir).toLowerCase());
      removedIds.push(dup.id);
      removedCount++;
    }
  }
  if (!removedCount) return 0;

  const removedSet = new Set(removedIds);
  for (let i = props.length - 1; i >= 0; i--) {
    if (removedSet.has(props[i].id)) props.splice(i, 1);
  }

  const OVERRIDES_FILE = path.join(OUTPUT_DIR, 'overrides.json');
  try {
    const ov = fs.existsSync(OVERRIDES_FILE) ? JSON.parse(fs.readFileSync(OVERRIDES_FILE, 'utf8')) : {};
    ov.remove = ov.remove || [];
    for (const id of removedIds) if (!ov.remove.includes(id)) ov.remove.push(id);
    ov.folderClaims = ov.folderClaims || [];
    for (const folder of removedFolders) {
      if (!ov.folderClaims.some(f => path.normalize(String(f)).toLowerCase() === folder)) ov.folderClaims.push(folder.replace(/\\/g, '/'));
    }
    if (Array.isArray(ov.added)) ov.added = ov.added.filter(p => p && !removedSet.has(p.id));
    fs.writeFileSync(OVERRIDES_FILE, JSON.stringify(ov, null, 2), 'utf8');
  } catch (e) { console.error('[IMPORT] Could not persist image-duplicate suppression:', e.message); }

  const MM_FILE = path.join(OUTPUT_DIR, 'manual-matches.json');
  try {
    if (fs.existsSync(MM_FILE)) {
      const mm = JSON.parse(fs.readFileSync(MM_FILE, 'utf8'));
      let changed = false;
      for (const id of removedIds) if (id in mm) { delete mm[id]; changed = true; }
      if (changed) fs.writeFileSync(MM_FILE, JSON.stringify(mm, null, 2), 'utf8');
    }
  } catch (_) {}

  console.log(`[IMPORT] Same-image duplicate ids suppressed: ${removedIds.join(', ')}`);
  return removedCount;
}

// ── Confidence-based photo matching ──────────────────
// Philosophy: a false positive is worse than no photos at all.
// Only HIGH-confidence matches are assigned automatically. Everything else
// is either reported for manual review or left unmatched.

// NAME-FIRST matching. The registered owner name is the primary identity signal:
// a folder is matched to a property ONLY when that owner's name actually appears
// in the folder's name. A completely different name is NEVER matched — it can only
// show up in the manual review list. Type/area/location just confirm the match.
// Weights: name 0.50 (hard gate), type 0.20, area 0.15, context tokens 0.15.
const MATCH_W = { name: 0.50, type: 0.20, area: 0.15, token: 0.15 };
const AUTO_THRESHOLD = 0.72;   // ≥72% → automatic match
const REVIEW_THRESHOLD = 0.40; // below auto → report for manual review

// Sub-folder names that mark the office's REAL edited image set of a property
// ("processed", "logo", …). Folders carrying such a sub-folder are the primary
// image folder of that property, so they get a confidence boost at MATCH time
// (they also sort first in the photo gallery). Mirrors apps/api server library.
const PRIORITY_DIRS = new Set(['logo', 'logos', 'processed', 'traitement']);
const PRIORITY_BOOST = 0.08; // added to a prior-sub-folder folder's confidence
const effConf = (conf, folder) => Math.min(0.95, conf + (folder && folder.prioritySub ? PRIORITY_BOOST : 0));

// How much of the property's registered owner name appears in the folder name.
// Tries both owner and seller columns and keeps the best coverage.
// Arabic variants (أ/ا، ى/ي، ة/ه… variations) are folded by normalizeArabic.
function nameCoverage(prop, folder) {
  let best = 0;
  const sources = [prop.__ownerTokens || [], prop.__sellerTokens || []];
  for (const toks of sources) {
    if (!toks.length) continue;
    let hits = 0;
    for (const t of toks) if (folder.__tokenSet.has(t)) hits++;
    best = Math.max(best, hits / toks.length);
  }
  return best;
}

function scoreCandidate(prop, folder) {
  // 1) Type
  const pT = normalizeType(prop.type);
  const pTypeKnown = isTypeKnown(pT);
  const fTypeKnown = folder.typeKnown;
  let typeScore;
  if (pTypeKnown && fTypeKnown) typeScore = pT === folder.type ? 1 : 0;
  else if (pTypeKnown !== fTypeKnown) typeScore = 0.6;
  else typeScore = 0.5;

  // 2) Area
  const pa = prop.area, fa = folder.area;
  let areaScore;
  if (pa && pa > 0 && fa && fa > 0) {
    const rd = Math.abs(pa - fa) / Math.max(pa, fa);
    if (rd <= 0.05) areaScore = 1;
    else if (rd <= 0.15) areaScore = 0.75;
    else if (rd <= 0.25) areaScore = 0.4;
    else areaScore = 0;
  } else {
    areaScore = 0.5;
  }

  // 3) OWNER NAME — the primary, dominant signal.
  const nameScore = nameCoverage(prop, folder);
  // A single-token owner (محمد، عيسى، صالح…) is too common to trust: cap its
  // score so it can never reach the auto threshold on its own — it will go to
  // review, where a human can confirm it (or اسناد it manually).
  const ownerTokenCount = (prop.__ownerTokens || []).length;
  const cappedName = ownerTokenCount <= 1 ? Math.min(nameScore, 0.55) : nameScore;

  // 4) Surrounding context: how much of the folder name appears in the prop corpus
  // (location/description/notes/owner). Deliberately the LIGHTEST signal.
  const propSet = prop.__tokenSet;
  let hit = 0;
  for (const t of folder.__sigTokens) if (propSet.has(t)) hit++;
  let tokenScore = folder.__sigTokens.length ? hit / folder.__sigTokens.length : 0;

  // A matching row-code (e.g. folder "A4 ..." ↔ prop id "A4") is a strong signal
  let codeMatch = false;
  if (folder.code && prop.id.trim().toUpperCase() === folder.code) {
    codeMatch = true;
    tokenScore = Math.max(tokenScore, 0.85);
  }

  const conf = (MATCH_W.name * cappedName + MATCH_W.type * typeScore +
                MATCH_W.area * areaScore + MATCH_W.token * tokenScore)
    / (MATCH_W.name + MATCH_W.type + MATCH_W.area + MATCH_W.token);

  return {
    folder,
    conf,
    codeMatch,
    nameScore: Math.round(cappedName * 100) / 100,
    ownerScore: Math.round(nameScore * 100) / 100, // uncapped, for review reports
    ownerTokenCount,
    typeScore,
    areaScore,
    tokenScore,
    folderTokenCount: folder.__sigTokens.length,
    typeCompatible: typeScore > 0 || !(pTypeKnown && fTypeKnown),
  };
}

function isEligible(r, propArea, propBranchId, propHasName) {
  const f = r.folder;
  if (f.photoCount === 0) return false;
  if (!r.typeCompatible) return false;
  // Branch barrier: a property only claims folders from its OWN branch's photo
  // root. This keeps "الفرع 1 GPT immobilier" and "الفرع 2 المبدع للعقار"
  // independent even when folder names collide across branches.
  if (propBranchId && f.branchId && propBranchId !== f.branchId) return false;
  // NAME GATE: when the property has a strong registered owner name (≥2 tokens),
  // the folder must contain at least half of it — a folder naming a completely
  // different owner is rejected outright. Properties WITHOUT a multi-token owner
  // (empty or single-word owner) do not block the match: type/area/location
  // evidence is enough, otherwise the country would never see its photos.
  if (propHasName && r.nameScore < 0.5) return false;
  if (propArea && propArea > 0 && f.area && f.area > 0) {
    if (Math.abs(propArea - f.area) / Math.max(propArea, f.area) > 0.35) return false;
  }
  return true;
}

function matchPhotos(properties, folders, opts) {
  const keepPaths = opts && opts.keepPaths; // Set of existing linked folder paths
  const blocked = opts && opts.blocked;     // Set of permanently-unmatched property ids
  // Precompute per-folder signature tokens once
  for (const f of folders) {
    f.__sigTokens = folderSigTokens(f);
    f.__tokenSet = new Set(f.__sigTokens);
  }

  // Build a text corpus per property: owner + location + notes + seller
  for (const p of properties) {
    if (blocked && blocked.has(p.id)) {
      // A permanently-unmatched property never gets photos re-assigned here.
      p.photosDir = null;
      delete p.matchAuto;
      delete p.matchConfidence;
    }
    const corpus = [
      p.owner,
      p.seller,
      p.location && !/^[\d.,\s]+$/.test(p.location) ? p.location : '',
      p.description,
      p.notes,
    ].filter(Boolean).join(' ');
    p.__tokens = sigTokens(corpus);
    p.__tokenSet = new Set(p.__tokens);
    // Owner-name tokens are an explicit, high-value identity signal.
    p.__ownerTokens = sigTokens(p.owner || '');
    p.__ownerSet = new Set(p.__ownerTokens);
    // Seller column sometimes carries the real owner — keep as a secondary name source.
    p.__sellerTokens = sigTokens(p.seller || '');
    p.__sellerSet = new Set(p.__sellerTokens);
  }

  const results = [];
  for (const prop of properties) {
    if (blocked && blocked.has(prop.id)) continue; // permanently unmatched → never re-scored
    const propHasName = (prop.__ownerTokens || []).length >= 2;
    let best = null;
    let nameMiss = null; // best folder rejected ONLY on the name gate (type+area aligned)
    for (const folder of folders) {
      if (folder.protected) continue; // user-pinned folder → never auto-claimed
      const r = scoreCandidate(prop, folder);
      if (!isEligible(r, prop.area, prop.branchId, propHasName)) {
        // Remember the strongest "type+area aligned but owner name not found"
        // folder per property — a candidate the LLM may re-inspect for the name.
        if (r.nameScore < 0.5 && r.typeScore === 1 && r.folder.photoCount > 0) {
          if (!nameMiss || r.conf > nameMiss.conf) nameMiss = r;
        }
        continue;
      }
      if (!best || r.conf > best.conf) best = r;
    }
    results.push({ prop, best, nameMiss });
  }

  // Claim folders greedily by descending confidence. A folder is assigned to at
  // MOST ONE property — photos belong to exactly one owner, never shared.
  // Confidence is effective (priority sub-folder folders get a boost and win over
  // a generic folder when they compete).
  const claimed = new Map(); // folder.path -> { prop, conf }
  // Every currently-linked folder is seeded as an unstealable holder: no other
  // property may claim it (and a holder never loses it) unless — per the DB-is-
  // master rule — it should keep its owner. Rematch = fill gaps, never churn.
  if (keepPaths && keepPaths.size) {
    for (const f of folders) {
      if (keepPaths.has(path.normalize(f.path)) && !claimed.has(f.path)) {
        claimed.set(f.path, { prop: null, conf: Infinity });
      }
    }
  }
  results.sort((a, b) => (b.best ? effConf(b.best.conf, b.best.folder) : 0) - (a.best ? effConf(a.best.conf, a.best.folder) : 0));

  for (const { prop, best } of results) {
    if (!best) continue;
    // A property that already owns a protected link never churns folders.
    if (keepPaths && prop.photosDir && keepPaths.has(path.normalize(prop.photosDir))) continue;
    const eff = effConf(best.conf, best.folder);
    if (eff < AUTO_THRESHOLD) continue;
    // The name gate in isEligible already rejects folders naming a different
    // owner, so any folder reaching here shares the owner's name.
    prop.__ownerMismatch = false;

    const holder = claimed.get(best.folder.path);
    if (!holder) {
      claimed.set(best.folder.path, { prop, conf: eff });
      prop.matchAuto = true;
      prop.matchConfidence = Math.round(eff * 100) / 100;
      prop.photosDir = best.folder.path;
      continue;
    }
    const sameArea = false; // folders are exclusive — never shared between properties
    if (eff > holder.conf) {
      if (holder.prop.photosDir === best.folder.path) {
        holder.prop.photosDir = null;
        holder.prop.matchAuto = false;
      }
      claimed.set(best.folder.path, { prop, conf: eff });
      prop.matchAuto = true;
      prop.matchConfidence = Math.round(eff * 100) / 100;
      prop.photosDir = best.folder.path;
    }
  }

  // Cleanup: finalize matched/unmatched, drop working fields
  let matched = 0, unmatched = 0;
  for (const p of properties) {
    if (p.__ownerMismatch) p.ownerMismatchFlag = true;
    delete p.__tokens;
    delete p.__tokenSet;
    delete p.__ownerTokens;
    delete p.__ownerSet;
    delete p.__sellerTokens;
    delete p.__sellerSet;
    delete p.__ownerMismatch;
    delete p.matchAuto;
    delete p.matchConfidence;
    if (p.photosDir && fs.existsSync(p.photosDir)) {
      matched++;
      // NOTE: folder names are matching hints only — Excel/DB stays the source
      // of truth for every property field. No folder-derived data is written back.
    }
    else {
      p.photosDir = null;
      unmatched++;
    }
  }

  // folder.path -> array of prop ids that auto-matched to it
  const folderClaims = new Map();
  for (const p of properties) {
    if (!p.photosDir) continue;
    if (!folderClaims.has(p.photosDir)) folderClaims.set(p.photosDir, []);
    folderClaims.get(p.photosDir).push(p.id);
  }

  return { matched, unmatched, results, folderClaims };
}

function reasonLines(prop, r) {
  const lines = [];
  if (r.typeScore === 1) lines.push('Type match');
  else if (r.typeScore === 0) lines.push('Type mismatch');
  else lines.push('Type unknown');
  if (prop.area && prop.area > 0 && r.folder.area && r.folder.area > 0) {
    const diff = Math.abs(prop.area - r.folder.area);
    lines.push(diff <= 0.05 * Math.max(prop.area, r.folder.area)
      ? 'Area match'
      : `Area differs (${prop.area} vs ${r.folder.area})`);
  } else {
    lines.push('Area unknown');
  }
  if (r.tokenScore >= 0.5) lines.push('Name/location matches');
  else if (r.tokenScore > 0) lines.push('Partial name/location match');
  else lines.push('Name/location mismatch');
  if (r.ownerScore >= 0.5) lines.push('Owner name matches folder');
  else if (r.ownerScore > 0) lines.push('Owner name partially matches');
  return lines;
}

function propertyTitle(p) {
  const parts = [];
  if (p.type) parts.push(p.type);
  if (p.area) parts.push(p.area + 'م');
  let extra = clean(p.notes || '')
    .replace(/^المالك:.*?[|]/g, '')
    .replace(/السعر:.*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (p.location && !/^[\d.,\s]+$/.test(p.location)) extra += ' ' + p.location;
  if (extra) parts.push(extra.slice(0, 70));
  return parts.join(' ');
}

// ── Excel import ─────────────────────────────────────

function importFromExcel(src = null) {
  const excel = src ? src.excel : EXCEL_PATH;
  const sheet = src ? src.sheet : SHEET_NAME;
  const branchId = src ? src.id : (ACTIVE_BRANCH ? ACTIVE_BRANCH.id : 'local-central');
  const branchName = src ? src.name : (ACTIVE_BRANCH ? ACTIVE_BRANCH.name : 'GPT immobilier');
  if (!fs.existsSync(excel)) {
    console.error('[ERROR] Excel file not found:', excel);
    if (MONITOR_MODE) { console.error('[IMPORT] Skipping branch this run (Excel temporarily unavailable) — monitor keeps running'); return []; }
    process.exit(1);
  }
  console.log(`[IMPORT] Reading Excel (${branchName}): ${excel}`);
  const wb = XLSX.readFile(excel);
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheet], { header: 1, defval: '' });

  const properties = [];
  for (let i = 3; i < rows.length; i++) {
    const r = rows[i];
    if (!r.some(c => clean(c))) continue;
    const id = clean(r[0]);
    if (!id) continue;

    const priceRaw = clean(r[5]);
    const conf = priceConfidence(r[5]);
    const num = parsePrice(r[5]);
    const perM2 = isPerM2(priceRaw);

    const coords = clean(r[14]);
    let googleMapsUrl = '';
    if (coords) {
      const parts = coords.split(',').map(s => parseFloat(s.trim()));
      if (parts.length === 2 && isFinite(parts[0]) && isFinite(parts[1])) {
        googleMapsUrl = `https://www.google.com/maps?q=${parts[0]},${parts[1]}`;
      }
    }

    const VALID_STATUSES = ['متوفر', 'محجوز', 'مباع', 'للإيجار', 'مؤرشف', 'متاح'];
    const rawStatus = clean(r[2]) || 'متوفر';
    const status = VALID_STATUSES.includes(rawStatus) ? rawStatus : 'متوفر';

    properties.push({
      id,
      type: excelType(clean(r[1])),
      status,
      location: clean(r[3]),
      area: typeof r[4] === 'number' ? r[4] : (parsePrice(r[4]) || null),
      priceOriginal: priceRaw,
      priceNum: conf === 'high' ? num : null,
      priceType: perM2 ? 'per_m2' : (conf === 'high' ? 'total' : null),
      owner: clean(r[6]),
      seller: clean(r[7]) || 'مع المالك',
      phone: clean(r[8]),
      notes: clean(r[9]),
      description: clean(r[9]),
      dateAdded: excelDate(r[10]) || new Date().toISOString().slice(0, 10),
      listedAt: excelDate(r[10]) || new Date().toISOString().slice(0, 10),
      dateFromExcel: !!excelDate(r[10]),
      saleDate: excelDate(r[13]) || '',
      coords,
      googleMapsUrl,
      googleEarthUrl: '',
      photosDir: null,
      visibility: 'private',
      branchId,
      branchName,
    });
  }

  // Display title = owner name (the card title the user wants). Fallback empty
  // if no owner; refined again after dedupe.
  for (const p of properties) {
    p.propertyName = (p.owner && p.owner.trim()) ? p.owner.trim() : '';
  }

  const { properties: idDeduped, removed } = dedupeProperties(properties);
  if (removed.length) {
    console.log(`[IMPORT] Deduplicated ${removed.length} duplicate rows (same id)`);
  }
  // NOTE: every distinct Excel row is kept as its own property. Rows are only
  // merged when they share the SAME id (the id-dedupe above). "Similar" rows
  // (same type/area/location/owner) are NOT merged — the Excel is the source of
  // truth and can intentionally hold multiple listings whose details look alike.
  for (const p of idDeduped) {
    if (p.owner && p.owner.trim()) p.propertyName = p.owner.trim();
  }

  return idDeduped;
}

// ── Deduplication ────────────────────────────────────
// The Excel file contains some properties on multiple rows (same id). We keep
// ONE canonical row per id, merging the richer fields from the duplicates.
// "Richer" = longer/more complete notes and owner name. Deterministic so it is
// safe to re-run.
function richerNotes(a, b) { return (b.notes || '').length > (a.notes || '').length ? b.notes : a.notes; }
function richerOwner(a, b) {
  const na = (a.owner || '').trim();
  const nb = (b.owner || '').trim();
  if (na && nb) return (nb.length >= na.length ? b.owner : a.owner);
  return na || nb;
}

function dedupeProperties(list) {
  const map = new Map();
  const removed = [];
  for (const p of list) {
    if (!p.id) { map.set('__null_' + removed.length, p); continue; }
    const existing = map.get(p.id);
    if (!existing) { map.set(p.id, p); continue; }
    // Same id → merge while keeping the richer row
    p.notes = richerNotes(existing, p) || p.notes;
    p.owner = richerOwner(existing, p);
    existing.notes = richerNotes(existing, p);
    existing.owner = richerOwner(existing, p);
    // prefer the row with more known fields
    const score = x => (x.notes ? 1 : 0) + (x.owner ? 1 : 0) + (x.phone ? 1 : 0) + (x.priceOriginal ? 1 : 0) + (x.saleDate ? 1 : 0);
    let keep, drop;
    if (score(p) >= score(existing)) { keep = p; drop = map.get(p.id); }
    else { keep = map.get(p.id); drop = p; }
    map.set(p.id, keep);
    keep.notes = richerNotes(keep.name ? keep : existing, drop) || keep.notes;
    keep.owner = richerOwner(keep, drop);
    removed.push({ id: p.id, droppedOwner: drop.owner });
  }
  const out = [...map.values()];
  return { properties: out, removed };
}

// ── Duplicate reconciliation (one property per photo folder) ──
// The DB is the master, but a photo folder can legitimately be claimed by only
// ONE property. Folders claimed by several records (stale claims from earlier
// import runs, near-duplicate Excel rows) = duplicate cards in the gallery.
// Keep the strongest record, merge the weaker ones' fields into it, then
// suppress the dropped ids so they never come back on a re-import.
function reconcileFolderDuplicates(props) {
  const groups = new Map();
  for (const p of props) {
    if (!p.photosDir) {
      if (p.folderDate && !fs.existsSync(p.photosDir || '')) delete p.folderDate;
      continue;
    }
    if (!fs.existsSync(p.photosDir)) { delete p.folderDate; p.photosDir = null; continue; }
    const key = path.normalize(p.photosDir).toLowerCase();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }

  const mergeFields = ['owner', 'seller', 'phone', 'notes', 'description', 'propertyName',
    'priceOriginal', 'priceNum', 'priceType', 'location', 'area', 'saleDate',
    'coords', 'googleMapsUrl', 'googleEarthUrl', 'folderDate', 'dateAdded', 'updatedAt'];

  const rank = p => {
    let r = 0;
    if (p.removed) r -= 600;                       // hidden/soft-deleted → drop
    if (p.matchManual) r += 1000;                  // human-confirmed pin wins
    if (p.propertyName || p.owner) r += 400;       // has real listing data
    if (/^FOLDER-\d+/.test(p.id)) r -= 400;        // nameless photo-only stub
    if (p.source === 'folder') r -= 150;
    if (p.id.startsWith('?')) r -= 100;
    if (/^[A-Za-z]{1,3}\d+[A-Za-z@]*$/.test(p.id)) r += 120; // Excel-style id
    return r;
  };

  let removedCount = 0;
  const removedIds = [];
  for (const [key, list] of groups) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => rank(b) - rank(a) || String(a.id).localeCompare(String(b.id)));
    const keep = sorted[0];
    for (const dup of sorted.slice(1)) {
      for (const f of mergeFields) {
        const dv = dup[f], kv = keep[f];
        if (dv === undefined || dv === null || dv === '') continue;
        if (kv === undefined || kv === null || kv === '') keep[f] = dv;
        else if (String(dv).length > String(kv).length && f !== 'updatedAt') keep[f] = dv;
      }
      removedIds.push(dup.id);
      removedCount++;
    }
  }
  if (!removedCount) return 0;

  // Drop the duplicates from the working list.
  const removedSet = new Set(removedIds);
  for (let i = props.length - 1; i >= 0; i--) {
    if (removedSet.has(props[i].id)) props.splice(i, 1);
  }

  // Persist permanent suppression + drop from UI-added ledger + clean pins.
  const OVERRIDES_FILE = path.join(OUTPUT_DIR, 'overrides.json');
  try {
    const ov = fs.existsSync(OVERRIDES_FILE) ? JSON.parse(fs.readFileSync(OVERRIDES_FILE, 'utf8')) : {};
    ov.remove = ov.remove || [];
    for (const id of removedIds) if (!ov.remove.includes(id)) ov.remove.push(id);
    if (Array.isArray(ov.added)) ov.added = ov.added.filter(p => p && !removedSet.has(p.id));
    fs.writeFileSync(OVERRIDES_FILE, JSON.stringify(ov, null, 2), 'utf8');
  } catch (e) { console.error('[IMPORT] Could not persist duplicate suppression:', e.message); }

  const MM_FILE = path.join(OUTPUT_DIR, 'manual-matches.json');
  try {
    if (fs.existsSync(MM_FILE)) {
      const mm = JSON.parse(fs.readFileSync(MM_FILE, 'utf8'));
      let changed = false;
      for (const id of removedIds) if (id in mm) { delete mm[id]; changed = true; }
      if (changed) fs.writeFileSync(MM_FILE, JSON.stringify(mm, null, 2), 'utf8');
    }
  } catch (_) {}

  console.log(`[IMPORT] Duplicate ids suppressed: ${removedIds.join(', ')}`);
  return removedCount;
}

// ── Main ─────────────────────────────────────────────

async function main() {
  console.log('');
  console.log('  ╔══════════════════════════════════════════╗');
  console.log('  ║   TerraFlow Gallery — Import Tool        ║');
  console.log('  ╚══════════════════════════════════════════╝');
  console.log('');
  llm.resetBudget();
  console.log(`  LLM layer: ${llm.isAvailable() ? `ENABLED (${llm.getConfig().model}, ≤${llm.getConfig().maxCallsPerRun} calls/run)` : 'OFF (rule-based only)'}`);

  // 1. Import from Excel + scan photos for EVERY configured branch.
  //    Branch 1 = GPT immobilier, Branch 2 = المبدع للعقار, ... each updates daily.
  console.log(`[IMPORT] Configured branches: ${BRANCH_SOURCES.map(b => `${b.name}[${b.id}]`).join(', ')}`);

  // DB is the MASTER. Load every existing property once: the Excel rows below
  // can only ADD a property whose id isn't already in the DB — they never
  // replace or delete existing records (folder-only props, manual edits and
  // UI-added properties survive every re-import).
  const prevProps = readPropsFile();
  const prevCount = prevProps.length;
  const prevById = new Map();
  const prevSourceId = new Map();
  for (const p of prevProps) {
    prevById.set(p.id, p);
    if (p.sourceId) prevSourceId.set(p.sourceId, p);
  }
  console.log(`[IMPORT] Master DB: ${prevProps.length} existing properties (kept as-is)`);

  // Existing photo links are SACRED. Every live link (DB auto-matches, folder-only
  // records, server claims, manual pins from manual-matches.json) is collected
  // here and seeded into the matcher as an unstealable holder — a rematch may
  // only FILL GAPS, never lose or swap an existing link.
  const keepPaths = new Set();
  for (const p of prevProps) {
    if (p.photosDir) keepPaths.add(path.normalize(p.photosDir));
  }
  try {
    if (fs.existsSync(MANUAL_MATCHES_FILE)) {
      const manual = JSON.parse(fs.readFileSync(MANUAL_MATCHES_FILE, 'utf8'));
      for (const fp of Object.values(manual)) {
        if (typeof fp === 'string') keepPaths.add(path.normalize(fp));
      }
    }
  } catch (_) {}
  if (REMATCH) {
    console.log(`[REMATCH] Full re-match on: re-scoring all ${prevProps.length} properties against every source (keeping ${keepPaths.size} existing links safe)`);
  }

  // Permanent unmatch blocklist (data/overrides.json "unmatch"): property ids the
  // user deliberately unlinked from a (wrong) photo folder. The auto-matcher —
  // both matchPhotos and the name-recovery pass — must never re-link them. Only a
  // manual server-side assignment (POST /api/properties/:id/photos) lifts it.
  const blocked = new Set();
  try {
    if (fs.existsSync(OVERRIDES_FILE_READ)) {
      const ov = JSON.parse(fs.readFileSync(OVERRIDES_FILE_READ, 'utf8'));
      for (const id of (ov.unmatch || [])) if (id) blocked.add(String(id));
      if (blocked.size) console.log(`[IMPORT] ${blocked.size} property/properties are permanently unmatched (overrides.unmatch) — auto-matcher will skip them`);
    }
  } catch (_) {}

  const properties = [];
  const liveSheetIds = new Set(); // ids present in TODAY's Excel sheet = the only LIVE listings
  const folders = [];
  const excelNew = [];     // Excel rows whose id is NOT in the DB → brand-new properties
  const branchResults = []; // per branch match result, combined below
  for (const src of BRANCH_SOURCES) {
    ACTIVE_BRANCH = src;
    console.log(`\n── Branch: ${src.name} (${src.id}) ──`);
    const branchProps = importFromExcel(src);
    for (const ep of branchProps) {
      liveSheetIds.add(String(ep.id));
      if (ep.sourceId) liveSheetIds.add(String(ep.sourceId));
    }
    const fresh = [];
    let kept = 0;
    for (const ep of branchProps) {
      const prev = prevById.get(ep.id) || (ep.sourceId && prevSourceId.get(ep.sourceId));
      if (prev) {
        kept++;
        // The Excel date column is the authoritative listing date. Heal the
        // stale "imported today" stamps (and any drift) whenever a real date
        // is present — a one-month-old listing must never show as "new".
        if (ep.dateFromExcel && ep.dateAdded) prev.dateAdded = ep.dateAdded;
        // The Excel is the authoritative coordinates source. Heal records that
        // predate the coords column (or whose coords were never captured) so
        // every property whose row is in the sheet carries its coordinates.
        if (!prev.coords && ep.coords) {
          prev.coords = ep.coords;
          if (ep.googleMapsUrl) prev.googleMapsUrl = ep.googleMapsUrl;
        }
        if (process.env.TF_INSPECT === '1' && kept <= 3) console.log(`[INSPECT] keep ${ep.id}: fromExcel=${ep.dateFromExcel} excelDate=${ep.dateAdded} prevDate=${prev.dateAdded}`);
        continue;
      }
      fresh.push(ep);
      excelNew.push(ep);
      prevById.set(ep.id, ep);
      if (ep.sourceId) prevSourceId.set(ep.sourceId, ep);
    }
    console.log(`[IMPORT]   Parsed ${branchProps.length} properties → ${fresh.length} new, ${kept} already in DB (kept)`);
    const branchFolders = scanPhotoFolders(src);
    console.log(`[IMPORT]   Found ${branchFolders.length} photo folders`);
    // Existing owners' folders are off-limits to the auto-matcher (marked here
    // for the candidate loop AND seeded as unstealable holders in matchPhotos).
    if (keepPaths.size) {
      for (const f of branchFolders) {
        if (keepPaths.has(path.normalize(f.path))) f.protected = true;
      }
    }
    // Only properties without photos are candidates this run. Existing matched
    // DB records keep their current link untouched — the DB is the master.
    // Unmatched DB records get a fresh chance when the right folder appears.
    // In --rematch mode EVERY record is re-candidates (links are still protected).
    const toMatch = [];
    for (const ep of branchProps) {
      const prev = prevById.get(ep.id) || (ep.sourceId && prevSourceId.get(ep.sourceId));
      if (!prev) { toMatch.push(ep); continue; }        // brand-new row
      if (REMATCH) { toMatch.push(prev); continue; }
      if (!prev.photosDir && prev.source !== 'folder') toMatch.push(prev); // old, unlinked
    }
    const res = toMatch.length ? matchPhotos(toMatch, branchFolders, { keepPaths, blocked }) : { matched: 0, results: [], folderClaims: new Map() };
    properties.push(...toMatch);
    folders.push(...branchFolders);
    branchResults.push({ src, res });
  }
  const foldersByBranch = new Map();
  for (const { src, res } of branchResults) foldersByBranch.set(src.id, res.folderClaims);

  // 2.25 TerraFlow Engine enrichment — fill phone/location/description/type gaps
  // (the Excel may lack them; the desktop engine's KMZ database usually has them).
  const enc = tfengine.enrich(properties, EXCEL_TYPES);
  if (enc.applied.consulted > 0) {
    console.log(`[IMPORT] TF Engine enriched: ${enc.applied.matched} props matched, +${enc.applied.phone} phone, +${enc.applied.location} location, +${enc.applied.type} type, +${enc.applied.notes} notes`);
  } else {
    console.log('[IMPORT] TF Engine DB not found — enrichment skipped (Excel-only mode)');
  }

  // 2.5 Remember which properties already had photos in the previous run, so we
  // can flag NEW auto-matches that appeared since last import.
  const prevMatchedIds = new Set();
  for (const p of prevProps) if (p.photosDir) prevMatchedIds.add(p.id);

  // 3. Combined match summary across all branches
  let matched = properties.filter(p => p.photosDir && fs.existsSync(p.photosDir)).length;
  // Rebuild a merged results list (for the review report) from each branch.
  const results = branchResults.reduce((acc, { res }) => { if (res.results) acc.push(...res.results); return acc; }, []);
  const folderClaims = new Map();
  for (const claims of foldersByBranch.values()) for (const [k, v] of claims) folderClaims.set(k, v);

  // 3.25 NAME-RECOVERY: an unmatched photo folder carrying the owner's name of an
  // unmatched Excel/DB property is attached to THAT property instead of being
  // mirrored as a folder-only gallery entry (one folder ↔ one property, and a
  // matched property never appears twice). "processed"/"logo" sub-folder folders
  // are preferred over generic ones. Runs AFTER the per-branch auto-match, so it
  // only ever sees folders no property claimed this run.
  const recovered = recoverUnclaimedFolders(properties, folders, folderClaims, keepPaths);
  if (recovered.length) {
    console.log(`[IMPORT] Recovered ${recovered.length} photo folder → Excel/DB property (folder-only duplicates removed)`);
  }
  // Refresh the matched count so recovered links count as matches, not orphans.
  matched = properties.filter(p => p.photosDir && fs.existsSync(p.photosDir)).length;

  // Flag NEW auto-matches: a property that just gained photos this run (was
  // unmatched last run). Tracked so the report can show "NEW" prominently.
  for (const p of properties) {
    if (p.photosDir && !prevMatchedIds.has(p.id)) p.newMatch = true;
  }
  const newAuto = properties.filter(p => p.newMatch && p.matchAuto !== false).length;

// 3.5 Split-out note: manual photo pins (data/manual-matches.json) are re-applied
// in step 7.5 against the final DB so they survive even when the target property
// wasn't part of this run's match set.

// 4. Find orphan folders (not claimed by any auto-matched property)
  const matchedPaths = new Set(properties.filter(p => p.photosDir).map(p => p.photosDir));
  let orphans = folders.filter(f => !matchedPaths.has(f.path) && f.photoCount > 0);

  // 5. Build review report for every non-auto-matched property
  const REVIEW_MIN = 0.30; // show candidates above this floor for inspection
  const reviewEntries = [];
  for (const r of results) {
    const { prop, best } = r;
    if (!best || prop.photosDir) continue; // matched automatically → skip
    if (best.conf < REVIEW_MIN) continue;
    const claimedBy = folderClaims.get(best.folder.path) || [];
    // Owner-name mismatch: the property HAS a registered owner, but the candidate
    // folder shares none of that name (e.g. folder "…عوف محمد" vs owner "علوط جابر").
    const mismatch = prop.ownerMismatchFlag === true ||
      (best.ownerScore === 0 && (prop.owner || '').trim().length > 0);
    reviewEntries.push({
      propertyId: prop.id,
      title: propertyTitle(prop),
      candidate: best.folder.name,
      candidatePath: best.folder.path,
      confidence: best.conf,
      confidencePercent: Math.round(best.conf * 100),
      reasons: reasonLines(prop, best),
      ownerMismatch: mismatch,
      scores: { type: best.typeScore, area: best.areaScore, token: best.tokenScore, owner: Math.round(best.ownerScore * 100) / 100 },
      claimedByOther: claimedBy,
      autoMatched: false,
    });
  }
  // A type+area agreement alone is NOT a match. "Needs manual review" requires
  // some name/location/description confirmation (tokenScore > 0).
  let needsReview = reviewEntries.filter(e => e.confidence >= REVIEW_THRESHOLD && e.scores.token > 0).length;
  let noMatch = properties.length - matched - needsReview;

  // 5.5 HYBRID LLM pass (second opinion, review-tier only — NEVER auto-assigns).
  //    The rule-based matcher often misses a name when it isn't the FIRST token
  //    of the folder name (or has Arabic variants). For review candidates AND for
  //    type+area-aligned folders that were gated out ONLY on the name, ask the
  //    LLM whether the owner actually appears in the folder. Confirmed names are
  //    surfaced as STRONGER review suggestions for a human — the LLM never
  //    assigns photos itself. Budget-capped + cached.
  let llmAsked = 0, llmConfirmed = 0, llmRecovered = 0;
  if (!UI_QUIET && llm.isAvailable()) {
    console.log('  ── LLM second-opinion pass (name extraction) ──');
    const seen = new Set();
    const queue = [];
    for (const r of results) {
      const { prop, best, nameMiss } = r;
      const key = `${prop.id}`;
      if (seen.has(key)) continue; seen.add(key);
      if (prop.photosDir) continue; // already matched — no need to review
      // (a) review-tier candidate where rule-based found no owner name
      if (best && best.conf >= REVIEW_MIN && best.ownerScore === 0) {
        queue.push({ prop, folder: best.folder, conf: best.conf });
      }
      // (b) near-miss: type+area aligned but gated out on the name — the exact
      //     case where "the name isn't the first thing" confuses the tokenizer.
      else if (nameMiss && nameMiss.folder && nameMiss.folder.photoCount > 0) {
        queue.push({ prop, folder: nameMiss.folder, conf: nameMiss.conf, nearMiss: true });
      }
    }
    // Hard cap: never attempt more LLM calls than the per-run budget, even under
    // budget-skipping failures. This is the real free-tier guardrail.
    const budget = llm.getConfig().maxCallsPerRun;
    for (const item of queue.slice(0, budget)) {
      const res = await llm.analyze(item.folder.name, item.prop.owner, item.prop.seller, folderSigTokens(item.folder));
      llmAsked++;
      if (res && res.match) {
        llmConfirmed++;
        if (item.nearMiss) llmRecovered++;
        // Surface as (or upgrade to) a review entry for a human decision.
        const existing = reviewEntries.find(e => e.propertyId === item.prop.id && e.candidate === item.folder.name);
        if (existing) {
          existing.llmConfirm = true;
          existing.llmExtractedName = res.extractedName;
          existing.llmConfidence = res.confidence;
          existing.confidencePercent = Math.max(existing.confidencePercent, Math.round(res.confidence * 100));
        } else if (!item.prop.photosDir) {
          reviewEntries.push({
            propertyId: item.prop.id,
            title: propertyTitle(item.prop),
            candidate: item.folder.name,
            candidatePath: item.folder.path,
            confidence: item.nearMiss ? Math.max(0.5, item.conf) : item.conf,
            confidencePercent: Math.round(Math.max(0.5, item.conf) * 100),
            reasons: ['Type match', 'LLM confirmed owner name in folder'],
            ownerMismatch: false,
            scores: { type: 1, area: (item.prop.area ? 'aligned' : 'unknown'), token: 0, owner: 0 },
            claimedByOther: folderClaims.get(item.folder.path) || [],
            autoMatched: false,
            llmConfirm: true,
            llmExtractedName: res.extractedName,
            llmConfidence: res.confidence,
            llmRecovered: true,
          });
        }
        if (!UI_QUIET) console.log(`    ✔ ${item.prop.id}: LLM found owner "${res.extractedName}" in "${item.folder.name}"`);
      }
    }
    console.log(`    LLM asked: ${llmAsked}, owner-name confirmed: ${llmConfirmed}${llmRecovered ? ` (${llmRecovered} recovered near-misses)` : ''}`);
  }

  // Recompute review/no-match after the LLM pass (it may have recovered entries).
  needsReview = reviewEntries.filter(e => e.confidence >= REVIEW_THRESHOLD && (e.scores.token > 0 || e.llmConfirm)).length;
  noMatch = properties.length - matched - needsReview;

  // 5.74 NAME-HOME: folder-only records whose photo folder vanished or was
  //      never linked (folder moved between roots, renamed…) are re-attached by
  //      name to whichever unclaimed folder (main OR sold root) matches them.
  const nameHomed = nameHomeFolderStubs(prevProps, folders, keepPaths);
  if (nameHomed) {
    console.log(`[IMPORT] Re-homed ${nameHomed} folder-only propert(y/ies) to their photo folder by name`);
    for (const p of prevProps) {
      // Keep them visible to folderOnlyProperties so their folder is seen as
      // owned (no duplicate folder-only card is created for it).
      if (p.photosDir && !properties.some(x => x.id === p.id)) properties.push(p);
    }
  }

  // 5.75 Every unmatched photo folder becomes its own gallery property. This is
  //      the "add everything" rule: photos are never lost, and folders that
  //      already matched an Excel property are never duplicated.
  const folderOnly = folderOnlyProperties(properties, folders, keepPaths);
  if (folderOnly.length) {
    console.log(`[IMPORT] Added ${folderOnly.length} unmatched photo folder(s) as folder-only properties`);
    properties.push(...folderOnly);
  }
  const allPaths = new Set(properties.filter(p => p.photosDir).map(p => p.photosDir));
  orphans = folders.filter(f => !allPaths.has(f.path) && f.photoCount > 0);

  // 6. Create output directory & backup existing file
  if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
  if (fs.existsSync(OUTPUT_FILE)) {
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = path.join(BACKUP_DIR, `properties-pre-import-${ts}.json`);
    fs.copyFileSync(OUTPUT_FILE, backupPath);
    console.log(`[IMPORT] Backed up existing file to ${backupPath}`);
  }

  // 7. Write properties.json — the DB is the MASTER.
  //    - Every existing DB record is kept verbatim. Excel rows removed later,
  //      folder-only properties, manual edits and UI additions NEVER get
  //      deleted or overwritten by a re-import.
  //    - The Excel contributes only brand-new ids (excelNew).
  //    - Folder-only properties appear only when no property claims their
  //      folder (folderOnlyProperties already skips DB-held folders).
  const finalProps = prevProps;
  const finalIds = new Set(finalProps.map(p => p.id));
  let finalNew = 0;
  for (const ep of excelNew) {
    if (finalIds.has(ep.id)) continue;
    delete ep.dateFromExcel;
    finalProps.push(ep); finalIds.add(ep.id); finalNew++;
  }
  let finalFolderNew = 0;
  for (const fo of folderOnly) {
    if (finalIds.has(fo.id)) continue;
    finalProps.push(fo); finalIds.add(fo.id); finalFolderNew++;
  }

  // 7.25 Re-apply manual overrides so user edits & newly-added properties survive
  // re-imports. Manual edits win over everything; added props are appended when
  // they aren't already in the DB.
  const OVERRIDES_FILE = path.join(OUTPUT_DIR, 'overrides.json');
  let overridesApplied = 0, overridesAdded = 0;
  if (fs.existsSync(OVERRIDES_FILE)) {
    try {
      const ov = JSON.parse(fs.readFileSync(OVERRIDES_FILE, 'utf8'));
      const edits = ov.edits || {};
      // DB-deleted ("remove") suppression: any id listed in ov.remove must NOT
      // be resurrected by the Fresh Excel import — the user deleted it for good.
      const suppress = new Set(ov.remove || []);
      for (const [propId, fields] of Object.entries(edits)) {
        const target = finalProps.find(p => p.id === propId);
        if (!target) continue;
        let changed = false;
        for (const [field, value] of Object.entries(fields)) {
          if (value !== undefined) { target[field] = value; changed = true; }
        }
        if (changed) { target.updatedAt = new Date().toISOString(); overridesApplied += Object.keys(fields).length; }
      }
      for (const addedProp of (ov.added || [])) {
        if (!addedProp || !addedProp.id) continue;
        const exists = finalProps.some(p => p.id === addedProp.id);
        if (!exists) { finalProps.push(addedProp); overridesAdded++; }
      }
      if (suppress.size) {
        let removedCount = 0;
        for (let i = finalProps.length - 1; i >= 0; i--) {
          if (suppress.has(finalProps[i].id)) { finalProps.splice(i, 1); removedCount++; }
        }
        console.log(`[IMPORT] Excluded ${removedCount} DB-deleted propert(y/ies) (remove suppression)`);
      }
    } catch (e) {
      console.error('[IMPORT] Could not re-apply overrides:', e.message);
    }
  }

  // 7.5 Re-apply manual photo pins (data/manual-matches.json) against the final
  // DB so a property outside this run's match set keeps its pinned folder.
  let appliedManual = 0;
  if (fs.existsSync(MANUAL_MATCHES_FILE)) {
    try {
      const manual = JSON.parse(fs.readFileSync(MANUAL_MATCHES_FILE, 'utf8'));
      for (const [propId, folderPath] of Object.entries(manual)) {
        if (typeof folderPath !== 'string') continue;
        const prop = finalProps.find(p => p.id === propId);
        if (!prop) { console.log(`[IMPORT] Manual override: property "${propId}" not found`); continue; }
        if (!fs.existsSync(folderPath)) { console.log(`[IMPORT] Manual override: folder missing for "${propId}"`); continue; }
        prop.photosDir = folderPath;
        delete prop.ownerMismatchFlag;
        prop.matchManual = true;
        appliedManual++;
        console.log(`[IMPORT] Manual override: ${propId} → ${path.basename(folderPath)}`);
      }
    } catch (e) {
      console.error('[IMPORT] Could not parse manual-matches.json:', e.message);
    }
  }

  // 7.6 The sold-photos root ("ض تم البيع") auto-marks any property whose photo
  //      folder lives there as SOLD ("مباع") by default — those folders are moved
  //      sales by definition. Applies to Excel matches, folder-only entries and
  //      recovered links alike; manual overrides (7.25) applied above still win.
  //      Rule 2: a folder there with NO property in the DB never becomes a
  //      gallery entry — folder-only records pointing into the sold root are
  //      dropped from the DB entirely (and no new ones are created, see
  //      folderOnlyProperties). Only DB-matched properties stay, marked SOLD.
  const SOLD_ROOT_NORM = path.normalize(SOLD_PHOTOS_ROOT);
  let soldMarked = 0;
  for (const p of finalProps) {
    if (!p.photosDir) continue;
    if (!path.normalize(p.photosDir).startsWith(SOLD_ROOT_NORM + path.sep)) continue;
    if (!p.status || p.status === 'متوفر' || p.status === 'غير متوفر') {
      p.status = 'مباع';
      soldMarked++;
    }
  }
  if (soldMarked) console.log(`[IMPORT] Marked ${soldMarked} folder-linked propert(y/ies) as SOLD (${SOLD_PHOTOS_ROOT})`);

  // 7.62 Hide sold-only folders from the gallery: any folder-only record whose
  //      photos folder lives under the sold root and has NO real DB listing is
  //      removed. Idempotent — folderOnlyProperties no longer creates them.
  let soldOnlyRemoved = 0;
  for (let i = finalProps.length - 1; i >= 0; i--) {
    const p = finalProps[i];
    if (!p.photosDir || p.source !== 'folder') continue;
    if (path.normalize(p.photosDir).startsWith(SOLD_ROOT_NORM + path.sep)) {
      finalProps.splice(i, 1);
      soldOnlyRemoved++;
    }
  }
  if (soldOnlyRemoved) {
    console.log(`[IMPORT] Removed ${soldOnlyRemoved} sold folder-only propert(y/ies) from the gallery (photo folder in ${SOLD_PHOTOS_ROOT}, no DB listing)`);
    if (fs.existsSync(OUTPUT_FILE)) {
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      const backupPath = path.join(BACKUP_DIR, `properties-pre-soldfilter-${ts}.json`);
      try {
        fs.copyFileSync(OUTPUT_FILE, backupPath);
        console.log(`[IMPORT] Pre-filter backup: ${backupPath}`);
      } catch (e) {
        console.error('[IMPORT] Could not write pre-filter backup:', e.message);
      }
    }
  }

  // 7.63 Folder-only records (photo folder in the MAIN photo root, with NO
  //      backing DB/Excel row) are marked SOLD: the DB is the source of truth
  //      for live listings, so a photo folder that is not registered there
  //      represents a property already gone from the market (sold). Manual
  //      statuses (محجوز/للإيجار/مؤرشف, overrides) are respected — only
  //      excusable default/available states get flipped to مباع.
  let folderOnlySoldMarked = 0;
  for (const p of finalProps) {
    if (p.source !== 'folder') continue;
    if (!p.status || p.status === 'متوفر' || p.status === 'غير متوفر') {
      p.status = 'مباع';
      folderOnlySoldMarked++;
    }
  }
  if (folderOnlySoldMarked) console.log(`[IMPORT] Marked ${folderOnlySoldMarked} folder-only propert(y/ies) (photo in main root, not in DB) as SOLD`);

  // 7.75 Reconcile duplicates: ONE property per photo folder.
  //      A photo folder belongs to exactly ONE property/owner. When several
  //      records claim the same folder (accumulated across past import runs or
  //      near-duplicate Excel rows) the gallery shows the same property twice —
  //      that's the "messy gallery". We keep the BEST record for the folder,
  //      merge the dropped records' fields into it, then permanently suppress
  //      the dropped ids so a re-import never resurrects them.
  const reconciled = reconcileFolderDuplicates(finalProps);
  if (reconciled) console.log(`[IMPORT] Removed ${reconciled} duplicate propert(y/ies) (merged into the kept record for the same photo folder)`);

  // Same-property duplicates hidden in DIFFERENT folders (folder vs Excel/DB
  // copies with identical photos) are merged the same way — identical image
  // content means it's one property. The newest upload/photo date wins.
  const reconciledImg = reconcileImageDuplicates(finalProps);
  if (reconciledImg) console.log(`[IMPORT] Removed ${reconciledImg} same-image duplicate propert(y/ies) (merged across photo folders)`);

  // Stamp the REAL photo creation date from the photos (earliest EXIF capture
  // date in the folder — the day the property was first photographed; if no EXIF
  // exists, the earliest file date). This date drives the gallery date badge
  // and the recency sort (photoDate wins over the Excel/DB date).
  let photoStamped = 0;
  for (const p of finalProps) {
    if (!p.photosDir || !fs.existsSync(p.photosDir)) { delete p.photoDate; continue; }
    const meta = scanPhotoFolder(p.photosDir);
    if (meta.createdDate) { p.photoDate = meta.createdDate; photoStamped++; }
    else delete p.photoDate;
  }
  if (photoStamped) console.log(`[IMPORT] Stamped real photo dates (EXIF/file) on ${photoStamped} propert(y/ies)`);

  // Migrate listedAt for legacy records that don't have it yet.
  // listedAt = the date the property was first listed in the gallery (from Excel dateAdded).
  // Once set, it is NEVER overwritten by re-imports — this preserves the true listing age.
  let listedAtMigrated = 0;
  for (const p of finalProps) {
    if (!p.listedAt) {
      p.listedAt = p.dateAdded || new Date().toISOString().slice(0, 10);
      listedAtMigrated++;
    }
  }
  if (listedAtMigrated) console.log(`[IMPORT] Migrated listedAt on ${listedAtMigrated} legacy propert(y/ies)`);

  // 7.77 Hide stale rows: the Excel sheet is the source of truth for LIVE
  //      listings. A record whose id is NOT present in today's sheet is a
  //      historical/retired listing (row deleted when sold / archived) — it is
  //      archived (مؤرشف): kept in the DB but hidden from the main gallery view
  //      (the front-end excludes archived cards from الكل by default; the
  //      archived filter still reveals them). Folder-only records are exempt —
  //      they represent real photo folders governed by their own rules above.
  //      Records referenced by manual overrides (edits / added) are exempt too
  //      — the user is actively managing them.
  const managedIds = new Set();
  if (fs.existsSync(OVERRIDES_FILE)) {
    try {
      const ov = JSON.parse(fs.readFileSync(OVERRIDES_FILE, 'utf8'));
      for (const id of Object.keys(ov.edits || {})) if (id) managedIds.add(String(id));
      for (const ap of (ov.added || [])) if (ap && ap.id) managedIds.add(String(ap.id));
    } catch (_) {}
  }
  let staleArchived = 0;
  for (const p of finalProps) {
    if (p.source === 'folder') continue;
    if (managedIds.has(String(p.id))) continue;
    if (liveSheetIds.has(String(p.id)) || (p.sourceId && liveSheetIds.has(String(p.sourceId)))) continue;
    if (p.status === 'مؤرشف') continue;
    p.status = 'مؤرشف';
    staleArchived++;
  }
  if (staleArchived) console.log(`[IMPORT] Archived ${staleArchived} stale propert(y/ies) (id not in today's sheet)`);

  // 7.76 Final tallies straight from the DB that actually gets written.
  const dbPaths = new Set(finalProps.filter(p => p.photosDir).map(p => path.normalize(p.photosDir)));
  orphans = folders.filter(f => !dbPaths.has(path.normalize(f.path)) && f.photoCount > 0);
  matched = finalProps.filter(p => p.photosDir && fs.existsSync(p.photosDir)).length;

  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(finalProps, null, 2), 'utf8');
  console.log(`[IMPORT] Written ${finalProps.length} properties (${prevCount} DB + ${finalNew} new Excel + ${finalFolderNew} new folder-only)${appliedManual ? ` + ${appliedManual} manual pins` : ''}`);
  if (overridesApplied || overridesAdded) {
    console.log(`[IMPORT] Re-applied ${overridesApplied} manual edits + ${overridesAdded} new property(ies) from overrides`);
  } else {
    console.log('[IMPORT] No manual overrides to re-apply');
  }

  // 8. Write matching review report
  const REVIEW_FILE = path.join(OUTPUT_DIR, 'matching-review.json');
  const newMatchesList = properties
    .filter(p => p.newMatch)
    .map(p => ({ id: p.id, photosDir: p.photosDir, matchManual: !!p.matchManual }));
  fs.writeFileSync(REVIEW_FILE, JSON.stringify({
    generatedAt: new Date().toISOString(),
    thresholds: { auto: AUTO_THRESHOLD, review: REVIEW_THRESHOLD },
    summary: {
      total: finalProps.length,
      matchedAutomatically: matched,
      newMatchedAutomatically: newAuto,
      needsManualReview: needsReview,
      noMatch: noMatch,
      orphanFolders: orphans.length,
      llm: { enabled: llm.isAvailable(), asked: llmAsked, nameConfirmed: llmConfirmed },
    },
    llm: llm.isAvailable() ? { model: llm.getConfig().model, confirmed: reviewEntries.filter(e => e.llmConfirm) } : null,
    newMatches: newMatchesList,
    reviews: reviewEntries,
    orphans: orphans.map(f => ({ name: f.name, photoCount: f.photoCount })),
  }, null, 2), 'utf8');

  // 9. Console summary
  console.log('');
  console.log('  ════════════════════════════════════════════');
  console.log('    TerraFlow Gallery — Import Summary');
  console.log('  ════════════════════════════════════════════');
  console.log(`    Total properties:         ${finalProps.length} (${prevCount} kept + ${excelNew.length} new Excel + ${folderOnly.length} folder-only)`);
  console.log(`    Photo folders scanned:    ${folders.length}`);
  console.log(`    Matched automatically:    ${matched}${newAuto ? `  ★${newAuto} NEW` : ''}`);
  console.log(`    Needs manual review:      ${needsReview}`);
  console.log(`    No match:                 ${noMatch}`);
  console.log(`    Orphan folders:           ${orphans.length}`);
  if (llm.isAvailable()) console.log(`    LLM confirmations:        ${llmConfirmed}/${llmAsked} owner-name hits (review aid)${llmRecovered ? `, ${llmRecovered} recovered near-misses` : ''}`);
  console.log('  ════════════════════════════════════════════');
  if (newAuto) console.log(`    ★ = ${newAuto} newly auto-matched against the previous run`);
  console.log(`    Review report:            ${REVIEW_FILE}`);
  console.log('');

// 10. Show review entries (uncertain matches worth eyeballing)
  const reviewTier = reviewEntries
    .filter(e => e.confidence >= REVIEW_THRESHOLD && e.scores.token > 0)
    .sort((a, b) => b.confidence - a.confidence);

  if (reviewTier.length > 0 && !UI_QUIET) {
    console.log('  ── Uncertain matches — NEED MANUAL REVIEW (by confidence) ──');
    const shown = reviewTier.slice(0, 40);
    for (const e of shown) {
      const tag = e.confidence >= AUTO_THRESHOLD ? 'REVIEW (BLOCKED)' : 'REVIEW';
      const conflict = e.claimedByOther.length
        ? `  [matched to: ${e.claimedByOther.join(', ')}]`
        : '';
      console.log(`  Property: ${e.propertyId} — ${e.title}`);
      console.log(`  Candidate: ${e.candidate}${conflict}`);
      console.log(`  Confidence: ${e.confidencePercent}% (${tag})`);
      console.log(`  Reason: ${e.reasons.join('; ')}`);
      console.log('');
    }
    if (reviewTier.length > shown.length) {
      console.log(`  ... and ${reviewTier.length - shown.length} more in the report file`);
    }
    console.log('');
  }

  if (!UI_QUIET) {
    console.log(`  Full uncertain-candidate detail (${reviewEntries.length} props)`);
    console.log(`  with scores/logs: ${REVIEW_FILE}`);
    console.log('');
  }

  // 11. Show orphan folders
  if (orphans.length > 0 && orphans.length <= 40 && !UI_QUIET) {
    console.log('  ── Orphan photo folders (no matching property) ──');
    orphans.forEach(f => {
      console.log(`      - ${f.name} (${f.photoCount} photos)`);
    });
    console.log('');
  }

  console.log('  Done.');
}

// ── Always-on monitor (--watch) ───────────────────────
// `node index.js --watch` runs as a 24/7 background daemon that watches EVERY
// source feeding the gallery and re-syncs automatically — no manual imports:
//   • every branch Excel file        (new rows → new listings)
//   • both photo roots, recursively  (new / moved / deleted folders)
//   • the sold-photos root           (a folder moved here = sold → status مباع)
//   • Google Earth myplaces.kml      (enrichment: phone/location/type/notes)
//   • data/overrides.json            (user edits / deletes)
//   • data/manual-matches.json       (manual photo pins)
// Each trigger runs the FULL keep-first re-match (existing links are sacred,
// gaps are filled, moved folders are re-homed), is merge-safe (DB is master),
// takes a backup every run, and the API server hot-reloads data/properties.json
// within ~1.5s so every open gallery refreshes by itself. The daemon never
// exits on a failed run (busy-guard + try/catch) and re-syncs every 20 minutes
// as a safety net.

function rootDigest(root) {
  const tree = { };
  try {
    const walk = (dir, rel) => {
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
      let photos = 0;
      const subdirs = [];
      for (const ev of entries) {
        if (ev.isDirectory()) subdirs.push(ev.name);
        else if (/\.(jpe?g|png|webp|heic|heif|gif)$/i.test(ev.name)) photos++;
      }
      for (const s of subdirs) walk(path.join(dir, s), rel ? rel + '/' + s : s);
      let m = 0;
      try { m = fs.statSync(dir).mtimeMs; } catch (_) {}
      tree[rel || '.'] = [photos, m];
    };
    walk(root, '');
  } catch (_) {}
  return tree;
}

function stateDigest() {
  const snap = { excel: {}, tree: {}, kml: null, override: null, manual: null };
  for (const b of BRANCH_SOURCES) {
    try { if (fs.existsSync(b.excel)) snap.excel[b.id] = fs.statSync(b.excel).mtimeMs; } catch (_) {}
    try { if (fs.existsSync(b.photos)) snap.tree['photos:' + b.id] = rootDigest(b.photos); } catch (_) {}
  }
  try { if (fs.existsSync(SOLD_PHOTOS_ROOT)) snap.tree['photos:sold'] = rootDigest(SOLD_PHOTOS_ROOT); } catch (_) {}
  try { if (fs.existsSync(tfengine.GOOGLE_EARTH_KML)) snap.kml = fs.statSync(tfengine.GOOGLE_EARTH_KML).mtimeMs; } catch (_) {}
  const statDigest = f => {
    try { if (fs.existsSync(f)) { const st = fs.statSync(f); return st.mtimeMs + ':' + st.size; } } catch (_) {}
    return null;
  };
  snap.override = statDigest(path.join(OUTPUT_DIR, 'overrides.json'));
  snap.manual = statDigest(MANUAL_MATCHES_FILE);
  return snap;
}

// Stable deep-serialization so readdir ordering never causes false triggers.
function stable(o) {
  if (Array.isArray(o)) return '[' + o.map(stable).join(',') + ']';
  if (o && typeof o === 'object') {
    const ks = Object.keys(o).sort();
    return '{' + ks.map(k => JSON.stringify(k) + ':' + stable(o[k])).join(',') + '}';
  }
  return JSON.stringify(o);
}

if (MONITOR_MODE) {
  (async () => {
    let prev = stateDigest();
    let timer = null;
    let busy = false;
    const log = msg => { try { console.log(msg); mlog(msg); } catch (_) {} };

    const runImport = async reason => {
      if (busy) { log('[MONITOR] busy — skipping trigger: ' + reason); return; }
      busy = true;
      try {
        REMATCH = true; // keep-first full re-score: moved folders re-home, links never churn
        UI_QUIET = true; // compact output while running unattended
        log(`[MONITOR] ${new Date().toISOString()} — ${reason}; re-importing…`);
        const t0 = Date.now();
        await main();
        log(`[MONITOR] import OK (${((Date.now() - t0) / 1000).toFixed(1)}s) → data/properties.json updated; gallery refreshes itself`);
      } catch (e) {
        log('[MONITOR] import FAILED: ' + ((e && e.stack) || e));
      } finally {
        try { prev = stateDigest(); } catch (_) {}
        busy = false;
      }
    };

    log(`[MONITOR] started. Watching ${BRANCH_SOURCES.length} Excel source(s), photo roots (main + "${path.basename(SOLD_PHOTOS_ROOT)}"), Google Earth KML, overrides & manual pins.`);
    await runImport('startup sync');
    setInterval(() => {
      let cur;
      try { cur = stateDigest(); } catch (_) { return; }
      if (stable(cur) !== stable(prev)) {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => runImport('sources changed'), 2000);
      }
    }, 4000);
    setInterval(() => { runImport('20-minute periodic sync'); }, 20 * 60 * 1000);
  })();
} else {
  main().catch(e => { console.error('[IMPORT] failed:', e); process.exitCode = 1; });
}
