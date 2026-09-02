#!/usr/bin/env node
// TerraFlow Gallery — Import Excel → properties.json + photo folder matching
const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');
const llm = require('../../ai/src');

// LLM layer is OPTIONAL & NEVER auto-assigns photos — it only enriches the
// manual-review tier as a second opinion on name extraction. If llm-key.json is
// absent, every llm.* call is a no-op and matching stays purely rule-based.
llm.loadConfig();

const EXCEL_PATH = 'C:/Users/USER/Desktop/CRM_GPT_Immobilier_Employees_V8_10_2_2.xlsx';
const PHOTO_ROOT = 'D:/GPT immobilier/صور وفيديوهات';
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

const TYPE_ALIASES = {
  'أرض': 'أرض', 'ارض': 'أرض', 'اراضي': 'أرض',
  'منزل': 'منزل', 'دوار': 'منزل', 'دار': 'منزل',
  'فيلا': 'فيلا',
  'شقة': 'شقة', 'أبارتمون': 'شقة', 'ابارتمون': 'شقة', 'أبارتمن': 'شقة', 'ابارتمن': 'شقة', 'أبارتمو': 'شقة', 'ابارتمو': 'شقة',
  'محل': 'محل',
  'مكتب': 'مكتب',
  'كاركاس': 'كاركاس', 'كركاس': 'كاركاس',
  'كراج': 'كراج', 'قراج': 'كراج',
  'جنان': 'جنان',
  'مشروع': 'مشروع',
};

function normalizeType(t) {
  const s = clean(t);
  if (TYPE_ALIASES[s]) return TYPE_ALIASES[s];
  for (const [alias, norm] of Object.entries(TYPE_ALIASES)) {
    if (s.includes(alias)) return norm;
  }
  return s || 'أخرى';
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

function scanPhotoFolders(src = null) {
  const root = src ? src.photos : PHOTO_ROOT;
  const branchId = src ? src.id : (ACTIVE_BRANCH ? ACTIVE_BRANCH.id : 'local-central');
  if (!fs.existsSync(root)) {
    console.error('[WARN] Photo root not found:', root);
    return [];
  }
  const entries = fs.readdirSync(root, { withFileTypes: true });
  const folders = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const parsed = parseFolderName(e.name);
    const fullPath = path.join(root, e.name);
    let photoCount = 0;
    try {
      const files = fs.readdirSync(fullPath);
      photoCount = files.filter(f => /\.(jpg|jpeg|png|heic|webp)$/i.test(f)).length;
    } catch (_) {}
    folders.push({
      name: e.name,
      path: fullPath,
      branchId,
      type: parsed.type,
      typeKnown: parsed.typeKnown,
      area: parsed.area,
      code: parsed.code,
      photoCount,
    });
  }
  return folders;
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
const AUTO_THRESHOLD = 0.80;   // ≥80% → automatic match
const REVIEW_THRESHOLD = 0.40; // below auto → report for manual review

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

function isEligible(r, propArea, propBranchId) {
  const f = r.folder;
  if (f.photoCount === 0) return false;
  if (!r.typeCompatible) return false;
  // Branch barrier: a property only claims folders from its OWN branch's photo
  // root. This keeps "الفرع 1 GPT immobilier" and "الفرع 2 المبدع للعقار"
  // independent even when folder names collide across branches.
  if (propBranchId && f.branchId && propBranchId !== f.branchId) return false;
  // NAME GATE: the registered owner must appear substantially in the folder.
  // With a multi-token owner this requires ≥ half of the name; a folder that
  // names a completely different owner (e.g. "عوف محمد" vs owner "علوط جابر")
  // scores 0 here and is rejected outright.
  if (r.nameScore < 0.5) return false;
  if (propArea && propArea > 0 && f.area && f.area > 0) {
    if (Math.abs(propArea - f.area) / Math.max(propArea, f.area) > 0.35) return false;
  }
  return true;
}

function matchPhotos(properties, folders) {
  // Precompute per-folder signature tokens once
  for (const f of folders) {
    f.__sigTokens = folderSigTokens(f);
    f.__tokenSet = new Set(f.__sigTokens);
  }

  // Build a text corpus per property: owner + location + notes + seller
  for (const p of properties) {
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
    let best = null;
    let nameMiss = null; // best folder rejected ONLY on the name gate (type+area aligned)
    for (const folder of folders) {
      const r = scoreCandidate(prop, folder);
      if (!isEligible(r, prop.area, prop.branchId)) {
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
  const claimed = new Map(); // folder.path -> { prop, conf }
  results.sort((a, b) => (b.best ? b.best.conf : 0) - (a.best ? a.best.conf : 0));

  for (const { prop, best } of results) {
    if (!best || best.conf < AUTO_THRESHOLD) continue;
    // The name gate in isEligible already rejects folders naming a different
    // owner, so any folder reaching here shares the owner's name.
    prop.__ownerMismatch = false;

    const holder = claimed.get(best.folder.path);
    if (!holder) {
      claimed.set(best.folder.path, { prop, conf: best.conf });
      prop.matchAuto = true;
      prop.matchConfidence = Math.round(best.conf * 100) / 100;
      prop.photosDir = best.folder.path;
      continue;
    }
    const sameArea = false; // folders are exclusive — never shared between properties
    if (best.conf > holder.conf) {
      if (holder.prop.photosDir === best.folder.path) {
        holder.prop.photosDir = null;
        holder.prop.matchAuto = false;
      }
      claimed.set(best.folder.path, { prop, conf: best.conf });
      prop.matchAuto = true;
      prop.matchConfidence = Math.round(best.conf * 100) / 100;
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
    if (p.photosDir && fs.existsSync(p.photosDir)) matched++;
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

    properties.push({
      id,
      type: normalizeType(clean(r[1])),
      status: clean(r[2]) || 'متوفر',
      location: clean(r[3]),
      area: typeof r[4] === 'number' ? r[4] : (parsePrice(r[4]) || null),
      priceOriginal: priceRaw,
      priceNum: conf === 'high' ? num : null,
      priceType: perM2 ? 'per_m2' : (conf === 'high' ? 'total' : null),
      owner: clean(r[6]),
      seller: clean(r[7]) || 'مع المالك',
      phone: clean(r[8]),
      notes: clean(r[9]),
      dateAdded: excelDate(r[10]) || new Date().toISOString().slice(0, 10),
      saleDate: excelDate(r[13]) || '',
      coords,
      googleMapsUrl,
      googleEarthUrl: '',
      description: '',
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

  const { properties: deduped, removed } = dedupeProperties(properties);
  if (removed.length) {
    console.log(`[IMPORT] Deduplicated ${removed.length} duplicate rows (same id)`);
  }
  for (const p of deduped) {
    if (p.owner && p.owner.trim()) p.propertyName = p.owner.trim();
  }
  return deduped;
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
  const properties = [];
  const folders = [];
  const branchResults = []; // per branch match result, combined below
  for (const src of BRANCH_SOURCES) {
    ACTIVE_BRANCH = src;
    console.log(`\n── Branch: ${src.name} (${src.id}) ──`);
    const branchProps = importFromExcel(src);
    console.log(`[IMPORT]   Parsed ${branchProps.length} properties`);
    const branchFolders = scanPhotoFolders(src);
    console.log(`[IMPORT]   Found ${branchFolders.length} photo folders`);
    const res = branchProps.length ? matchPhotos(branchProps, branchFolders) : { matched: 0, results: [], folderClaims: new Map() };
    properties.push(...branchProps);
    folders.push(...branchFolders);
    branchResults.push({ src, res });
  }
  const foldersByBranch = new Map();
  for (const { src, res } of branchResults) foldersByBranch.set(src.id, res.folderClaims);

  // 2.5 Remember which properties already had photos in the previous run, so we
  // can flag NEW auto-matches that appeared since last import.
  const prevMatchedIds = new Set();
  if (fs.existsSync(OUTPUT_FILE)) {
    try {
      const prev = JSON.parse(fs.readFileSync(OUTPUT_FILE, 'utf8'));
      for (const p of prev) if (p.photosDir) prevMatchedIds.add(p.id);
    } catch (_) {}
  }

  // 3. Combined match summary across all branches
  let matched = properties.filter(p => p.photosDir && fs.existsSync(p.photosDir)).length;
  // Rebuild a merged results list (for the review report) from each branch.
  const results = branchResults.reduce((acc, { res }) => { if (res.results) acc.push(...res.results); return acc; }, []);
  const folderClaims = new Map();
  for (const claims of foldersByBranch.values()) for (const [k, v] of claims) folderClaims.set(k, v);

  // Flag NEW auto-matches: a property that just gained photos this run (was
  // unmatched last run). Tracked so the report can show "NEW" prominently.
  for (const p of properties) {
    if (p.photosDir && !prevMatchedIds.has(p.id)) p.newMatch = true;
  }
  const newAuto = properties.filter(p => p.newMatch && p.matchAuto !== false).length;

  // 3.5 Apply manual photo overrides (data/manual-matches.json) — permanent
  // pins that survive re-imports: { "<propertyId>": "<folder path>" }
  const MANUAL_MATCHES_FILE = path.join(OUTPUT_DIR, 'manual-matches.json');
  let appliedManual = 0;
  if (fs.existsSync(MANUAL_MATCHES_FILE)) {
    try {
      const manual = JSON.parse(fs.readFileSync(MANUAL_MATCHES_FILE, 'utf8'));
      for (const [propId, folderPath] of Object.entries(manual)) {
        if (typeof folderPath !== 'string') continue;
        const prop = properties.find(p => p.id === propId);
        if (!prop) { console.log(`[IMPORT] Manual override: property "${propId}" not found`); continue; }
        if (!fs.existsSync(folderPath)) { console.log(`[IMPORT] Manual override: folder missing for "${propId}"`); continue; }
        prop.photosDir = folderPath;
        delete prop.ownerMismatchFlag;
        prop.matchManual = true;
        appliedManual++;
        console.log(`[IMPORT] Manual override: ${propId} → ${path.basename(folderPath)}`);
      }
      if (appliedManual > 0) {
        matched = properties.filter(p => p.photosDir && fs.existsSync(p.photosDir)).length;
      }
    } catch (e) {
      console.error('[IMPORT] Could not parse manual-matches.json:', e.message);
    }
  }

  // 4. Find orphan folders (not claimed by any auto-matched property)
  const matchedPaths = new Set(properties.filter(p => p.photosDir).map(p => p.photosDir));
  const orphans = folders.filter(f => !matchedPaths.has(f.path) && f.photoCount > 0);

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
  if (llm.isAvailable()) {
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
        console.log(`    ✔ ${item.prop.id}: LLM found owner "${res.extractedName}" in "${item.folder.name}"`);
      }
    }
    console.log(`    LLM asked: ${llmAsked}, owner-name confirmed: ${llmConfirmed}${llmRecovered ? ` (${llmRecovered} recovered near-misses)` : ''}`);
  }

  // Recompute review/no-match after the LLM pass (it may have recovered entries).
  needsReview = reviewEntries.filter(e => e.confidence >= REVIEW_THRESHOLD && (e.scores.token > 0 || e.llmConfirm)).length;
  noMatch = properties.length - matched - needsReview;

  // 6. Create output directory & backup existing file
  if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
  if (fs.existsSync(OUTPUT_FILE)) {
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = path.join(BACKUP_DIR, `properties-pre-import-${ts}.json`);
    fs.copyFileSync(OUTPUT_FILE, backupPath);
    console.log(`[IMPORT] Backed up existing file to ${backupPath}`);
  }

  // 7. Write properties.json
  // Rerunnable: preserve properties synced from OTHER branches that we do NOT
  // import locally (e.g. a remote agent syncing in). Branches listed in
  // branch-sources.json are owned by this importer and fully replaced each run;
  // everything else merges back. Keyed by (branchId, id) so re-runs never dup.
  const ownedBranchIds = new Set(BRANCH_SOURCES.map(b => b.id));
  const finalProps = [...properties];
  if (fs.existsSync(OUTPUT_FILE)) {
    try {
      const prev = JSON.parse(fs.readFileSync(OUTPUT_FILE, 'utf8'));
      for (const p of prev) {
        if (!p.branchId || ownedBranchIds.has(p.branchId)) continue;
        // keep the previous copy unless the imported record has the same id+branchId
        const exists = finalProps.some(x => x.branchId === p.branchId && (x.id === p.id || x.sourceId === p.sourceId));
        if (!exists) finalProps.push(p);
      }
    } catch (_) {}
  }
  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(finalProps, null, 2), 'utf8');
  console.log(`[IMPORT] Written ${finalProps.length} properties (${properties.length} imported + external synced)`);

  // 7.5 Re-apply manual overrides so user edits & newly-added properties survive
  // the Excel re-import. Edit fields overwrite the freshly imported values;
  // added.properties are appended when a manual prop isn't already present.
  const OVERRIDES_FILE = path.join(OUTPUT_DIR, 'overrides.json');
  let overridesApplied = 0, overridesAdded = 0;
  if (fs.existsSync(OVERRIDES_FILE)) {
    try {
      const ov = JSON.parse(fs.readFileSync(OVERRIDES_FILE, 'utf8'));
      const edits = ov.edits || {};
      for (const [propId, fields] of Object.entries(edits)) {
        const target = finalProps.find(p => p.id === propId);
        if (!target) continue;
        let changed = false;
        for (const [field, value] of Object.entries(fields)) {
          if (value !== undefined) { target[field] = value; changed = true; }
        }
        if (changed) { target.updatedAt = new Date().toISOString(); overridesApplied += Object.keys(fields).length; }
        if (target.matchManual) target.photosDir = target.photosDir; // keep manual pins
      }
      for (const addedProp of (ov.added || [])) {
        if (!addedProp || !addedProp.id) continue;
        const exists = finalProps.some(p => p.id === addedProp.id);
        if (!exists) { finalProps.push(addedProp); overridesAdded++; }
      }
    } catch (e) {
      console.error('[IMPORT] Could not re-apply overrides:', e.message);
    }
  }
  if (overridesApplied || overridesAdded) {
    fs.writeFileSync(OUTPUT_FILE, JSON.stringify(finalProps, null, 2), 'utf8');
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
      total: properties.length,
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
  console.log(`    Properties imported:      ${properties.length}`);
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

  if (reviewTier.length > 0) {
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

  console.log(`  Full uncertain-candidate detail (${reviewEntries.length} props)`);
  console.log(`  with scores/logs: ${REVIEW_FILE}`);
  console.log('');

  // 11. Show orphan folders
  if (orphans.length > 0 && orphans.length <= 40) {
    console.log('  ── Orphan photo folders (no matching property) ──');
    orphans.forEach(f => {
      console.log(`      - ${f.name} (${f.photoCount} photos)`);
    });
    console.log('');
  }

  console.log('  Done.');
}

// ── Auto re-run watcher ──────────────────────────────
// `node import.js --watch` re-runs the whole pipeline whenever the photo folder
// or the Excel source changes (debounced). Rerun-safe: dedupe + idempotent
// merge keeps synced branch properties; back-ups are taken each run.

function snapshotSource() {
  const snap = { excel: {}, photo: {} };
  for (const b of BRANCH_SOURCES) {
    if (fs.existsSync(b.excel)) snap.excel[b.id] = fs.statSync(b.excel).mtimeMs;
    if (fs.existsSync(b.photos)) {
      snap.photo[b.id] = {};
      try {
        for (const name of fs.readdirSync(b.photos)) {
          const fp = path.join(b.photos, name);
          let st;
          try { st = fs.statSync(fp); } catch (_) { continue; }
          snap.photo[b.id][name] = st.mtimeMs;
        }
      } catch (_) {}
    }
  }
  return snap;
}

function sourcesChanged(a, b) {
  const excelKeys = Object.keys(a.excel || {});
  for (const k of excelKeys) if (a.excel[k] !== b.excel[k]) return true;
  const photoKeys = Object.keys(a.photo || {});
  if (photoKeys.length !== Object.keys(b.photo || {}).length) return true;
  for (const bid of photoKeys) {
    const pb = b.photo[bid] || {};
    const ak = Object.keys(a.photo[bid] || {});
    if (ak.length !== Object.keys(pb).length) return true;
    for (const k of ak) if (a.photo[bid][k] !== pb[k]) return true;
  }
  return false;
}

if (process.argv.includes('--watch')) {
  console.log(`[WATCH] Monitoring ${BRANCH_SOURCES.length} branch source(s) for changes. Ctrl+C to stop.`);
  let prev = snapshotSource();
  let timer = null;
  const rerun = () => {
    console.log(`\n[WATCH] ${new Date().toISOString()} — change detected, re-running import…\n`);
    const p = main();
    if (p && p.catch) p.catch(e => console.error('[WATCH] import failed:', e));
    prev = snapshotSource();
    timer = null;
  };
  setInterval(() => {
    const cur = snapshotSource();
    if (sourcesChanged(prev, cur)) {
      if (timer) clearTimeout(timer);
      timer = setTimeout(rerun, 1500);
    }
  }, 4000);
} else {
  main().catch(e => { console.error('[IMPORT] failed:', e); process.exitCode = 1; });
}
