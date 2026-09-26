#!/usr/bin/env node
// TerraFlow — backfill coordinates into data/properties.json from the Excel
// source(s). The DB is the master: records imported in earlier runs kept their
// fields verbatim, so rows that had coordinates the day they were imported but
// were seeded before the coords column was read never gained them. This script
// re-reads every configured branch Excel (plus listed backups) and fills the
// "coords"/"googleMapsUrl" gap by EXACT property id only — no fuzzy matching.
const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');

const ROOT = path.join(__dirname, '..');
const OUTPUT_FILE = path.join(ROOT, 'data', 'properties.json');
const BRANCH_SOURCES_FILE = path.join(ROOT, 'data', 'branch-sources.json');

// Extra Excel snapshots of the same sheet that still hold ids the live sheet
// dropped (e.g. before an "align" cleanup). Exact-id only, so safe.
const EXTRA_SOURCES = [
  'C:/Users/USER/Desktop/CRM_GPT_Immobilier_Employees_V8_10_2_2.before_align_20260903_120904.xlsx',
];

function clean(s) { return String(s == null ? '' : s).trim(); }

// Column map for the property sheet (headers on row 2, data from row 3):
//   [0] معرف العقار  ...  [14] الإحداثيات
const ID_COL = 0, COORDS_COL = 14, FIRST_DATA_ROW = 3;

function sheetCoords(excelFile, sheetName) {
  let wb;
  try { wb = XLSX.readFile(excelFile); } catch (e) { console.error(`[skip] cannot read ${excelFile}: ${e.message}`); return new Map(); }
  const ws = wb.Sheets[sheetName] || Object.values(wb.Sheets).find(s => s['!ref']);
  if (!ws) return new Map();
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
  const map = new Map();
  for (let i = FIRST_DATA_ROW; i < rows.length; i++) {
    const r = rows[i];
    const id = clean(r[ID_COL]);
    if (!id) continue;
    const raw = clean(r[COORDS_COL]);
    const parts = raw.split(',').map(s => parseFloat(s.trim()));
    if (parts.length !== 2 || !isFinite(parts[0]) || !isFinite(parts[1])) continue;
    if (Math.abs(parts[0]) > 90 || Math.abs(parts[1]) > 180) continue;
    map.set(id, { coords: raw, url: `https://www.google.com/maps?q=${parts[0]},${parts[1]}` });
  }
  return map;
}

function loadSources() {
  const list = [];
  try {
    const raw = JSON.parse(fs.readFileSync(BRANCH_SOURCES_FILE, 'utf8'));
    if (Array.isArray(raw.branches)) {
      for (const b of raw.branches) {
        if (b && b.excel) list.push({ excel: b.excel, sheet: b.sheet || 'العقارات', label: `${b.id} (${b.name})` });
      }
    }
  } catch (_) {}
  if (!list.length) list.push({ excel: 'C:/Users/USER/Desktop/CRM_GPT_Immobilier_Employees_V8_10_2_2.xlsx', sheet: 'العقارات', label: 'legacy-default' });
  for (const f of EXTRA_SOURCES) if (fs.existsSync(f)) list.push({ excel: f, sheet: 'العقارات', label: `extra ${path.basename(f)}` });
  return list;
}

const props = JSON.parse(fs.readFileSync(OUTPUT_FILE, 'utf8'));
const total = props.length;
let filled = 0, unchanged = 0;

// First pass: highest-priority source wins (configured branches before extras).
const priority = [];
for (const s of loadSources()) {
  const map = sheetCoords(s.excel, s.sheet);
  priority.push({ ...s, map });
  console.log(`[source] ${s.label}: ${map.size} ids with coordinates`);
}

for (const p of props) {
  if (p.coords) { unchanged++; continue; }
  for (const s of priority) {
    const hit = s.map.get(String(p.id));
    if (hit) {
      p.coords = hit.coords;
      p.googleMapsUrl = hit.url;
      filled++;
      break;
    }
  }
}

fs.writeFileSync(OUTPUT_FILE, JSON.stringify(props, null, 2), 'utf8');
const withCoords = props.filter(p => p.coords).length;
console.log(`\n[result] ${total} properties → ${withCoords} with coords (+${filled} backfilled, ${unchanged} unchanged, ${total - withCoords} still without)`);