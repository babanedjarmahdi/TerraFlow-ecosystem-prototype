#!/usr/bin/env node
// TerraFlow — build a place dictionary from coordinates + place names.
//
// "Mind plan of places": every property whose Excel row carries coordinates AND
// a location phrase becomes an anchor point for its named place. We cluster the
// anchors by canonical place name, compute a centroid + radius per place, and
// save data/places.json. Then, for properties that HAVE coordinates but lack a
// place name (or whose "location" is just the coordinates), we reverse-look up
// the nearest known place and tag it (placeName + distance) — the UI can show
// that inferred name in the infos modal.
//
// Usage: node scripts/build_places.js        (build dictionary + apply inference)
//        node scripts/build_places.js --dry  (build + report, don't write props)
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PROPS_FILE = path.join(ROOT, 'data', 'properties.json');
const PLACES_FILE = path.join(ROOT, 'data', 'places.json');
const DICT_JS = path.join(ROOT, 'apps', 'web', 'public', 'dictionary.js');
const DRY = process.argv.includes('--dry');

// ── Arabic normalization (mirrors build_dictionary.js / app.js) ──
function normAr(s) {
  return String(s == null ? '' : s)
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ة/g, 'ه');
}
const STRIP_LEAD = /^(ناحيه|بلديه|منطقه|دوش|حي|حومه|قرب|امام|وسط|المدينه|لسد|خارج|داخل|من)\s*/;
const NOISE_WORDS = new Set([
  'هنا','وين','قرب','امام','وسط','تحت','فوق','بجانب','بجنب','جانب','طريق','الطريق','المدينه','البلديه',
  'الحومه','الجامع','مدينه','قريه','قبلي','الخارج','الموقع','العنوان','كلمه','البحث','بعد','قريب','فيه',
  'منه','عند','الى','الي','عن','ثم','او','و','مع','موثق','قليل','قليلا','نوع','مساحه','بمساحه','مساحتها',
  'طابق','ارضى','ارضي','الطابق','سطح','لتيراس','لطيراس','تيراس','دور','فيلا','غرفه','غرف','مطبخ','حمام',
  'اتاج','اتج','اتدخل','ابدوم','بارتمون','ابارتمون','شقه','باحه','باخه','لوبير','اداري','عماره',
]);
const DIGITS_RE = /[0-9٠-٩]/;
const COORD_RE = /^-?[\d.,\s\-/]*\d+$/;
const RELAX_MAX_TOKENS = 3;

function cleanTokens(s) {
  s = normAr(s)
    .replace(/[\u060C\u060D\u061B\u066A\u066B\u066C\u2013\u2014\+]/g, ' ')
    .replace(/[^\p{L}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  s = s.replace(STRIP_LEAD, '').trim();
  if (!s || s.length < 2) return [];
  const out = [];
  for (const t of s.split(/\s+/)) {
    const w = t.replace(/^ال/, '');
    if (!w || w.length < 3) continue;
    if (NOISE_WORDS.has(t) || NOISE_WORDS.has(w)) continue;
    if (DIGITS_RE.test(w) || COORD_RE.test(w)) continue;
    out.push(w);
  }
  return out;
}

// ── known phrase list from the existing SMART_DICT (quick lexical import) ──
// dictionary.js value is pure JSON (window.SMART_DICT = {…};).
function loadKnownPlaces() {
  try {
    const src = fs.readFileSync(DICT_JS, 'utf8');
    const marker = 'window.SMART_DICT = ';
    const start = src.indexOf(marker);
    if (start < 0) return [];
    let expr = src.slice(start + marker.length).trim();
    if (expr.endsWith(';')) expr = expr.slice(0, -1).trim();
    const dict = JSON.parse(expr);
    const list = (dict && dict.places) || [];
    return list
      .map(p => cleanTokens(p).join(' '))
      .filter(p => p.length >= 2)
      .sort((a, b) => b.length - a.length);
  } catch (e) { console.error('[dict] could not parse dictionary.js:', e.message); return []; }
}

// Canonical place phrase of a location string. Uses ONLY phrases already known
// in the dictionary (longest contained match wins) so cluster names stay real
// place names, never fragments of a description. If no dictionary phrases exist
// at all (fresh install), falls back to the first ≥1 cleaned tokens so new
// places can still emerge from the data itself.
function canonPlace(location, known) {
  let s = normAr(location).replace(/[\u060C\+]/g, ' ');
  if (!s.trim() || COORD_RE.test(s.trim())) return null;
  const containing = known.filter(k => s.includes(k));
  if (containing.length) return containing[0];
  if (!known.length) {
    const toks = cleanTokens(location);
    if (!toks.length) return null;
    return toks.slice(0, RELAX_MAX_TOKENS).join(' ');
  }
  return null;
}

function hav(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = d => d * Math.PI / 180;
  const dLat = toRad(lat2 - lat1), dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function parseCoords(c) {
  const p = String(c || '').split(',').map(x => parseFloat(x.trim()));
  if (p.length !== 2 || !isFinite(p[0]) || !isFinite(p[1])) return null;
  if (Math.abs(p[0]) > 90 || Math.abs(p[1]) > 180) return null;
  return p;
}

// ── main ──
const props = JSON.parse(fs.readFileSync(PROPS_FILE, 'utf8'));
// Self-cleaning: rebuild inference from scratch each run (place dictionary may
// change, so stale placeName/placeDistance must never linger).
for (const p of props) { delete p.placeName; delete p.placeDistance; }
const known = loadKnownPlaces();
console.log(`known places loaded from dictionary.js: ${known.length}`);

const clusters = new Map(); // key -> {name, variants: Map, coords: []}
for (const p of props) {
  const c = parseCoords(p.coords);
  if (!c) continue;
  const loc = String(p.location || '').trim();
  if (!loc || COORD_RE.test(loc.trim())) continue;
  const name = canonPlace(loc, known);
  if (!name) continue;
  let cl = clusters.get(name);
  if (!cl) { cl = { name, variants: new Map(), coords: [] }; clusters.set(name, cl); }
  const varKey = normAr(loc.replace(/^ناحيه\s+/, '').replace(/[\u060C\+]/g, ' ').replace(/\s+/g, ' ').trim()) || loc;
  cl.variants.set(varKey, (cl.variants.get(varKey) || 0) + 1);
  cl.coords.push(c);
}

const places = [];
for (const cl of clusters.values()) {
  const n = cl.coords.length;
  const lat = cl.coords.reduce((s, c) => s + c[0], 0) / n;
  const lon = cl.coords.reduce((s, c) => s + c[1], 0) / n;
  let radius = 0, maxD = 0;
  for (const [i, c] of cl.coords.entries()) {
    const d = hav(lat, lon, c[0], c[1]);
    if (d > radius) radius = d;
    if (i) { const dd = hav(cl.coords[0][0], cl.coords[0][1], c[0], c[1]); if (dd > maxD) maxD = dd; }
  }
  const variants = [...cl.variants.entries()].sort((a, b) => b[1] - a[1]);
  places.push({
    name: cl.name,
    displayName: variants[0][0],
    aliases: variants.slice(1, 6).map(v => v[0]),
    lat: Math.round(lat * 1e6) / 1e6,
    lon: Math.round(lon * 1e6) / 1e6,
    count: n,
    radiusM: Math.round(radius),
    spanM: Math.round(maxD),
  });
}
places.sort((a, b) => b.count - a.count || b.radiusM - a.radiusM);

const dict = { built: new Date().toISOString(), count: places.length, places };
fs.writeFileSync(PLACES_FILE, JSON.stringify(dict, null, 2), 'utf8');

console.log(`\nplaces: ${places.length} (covering ${places.reduce((s, p) => s + p.count, 0)} anchored properties)`);
console.log('top 15:');
for (const pl of places.slice(0, 15)) {
  console.log(`  ${pl.name.padEnd(14)} n=${String(pl.count).padStart(3)} r=${String(pl.radiusM).padStart(4)}m span=${String(pl.spanM).padStart(4)}m  ${pl.displayName}`);
}

// ── inference for props that have coords but no place name ──
if (places.length) {
  const accept = (dist, pl) => pl.count >= 2 && dist <= Math.max(pl.radiusM * 1.0, 300) && dist <= 600;
  let inferred = 0;
  const updates = [];
  for (const p of props) {
    if ((String(p.location || '').trim()) && !COORD_RE.test(String(p.location).trim())) continue; // already named
    const c = parseCoords(p.coords);
    if (!c) continue;
    let best = null, bestD = Infinity;
    for (const pl of places) {
      const d = hav(c[0], c[1], pl.lat, pl.lon);
      if (d < bestD) { bestD = d; best = pl; }
    }
    if (!best || !accept(bestD, best)) continue;
    p.placeName = best.name;
    p.placeDistance = Math.round(bestD);
    updates.push(`${p.id} → ${best.name} (${Math.round(bestD)}m)`);
    inferred++;
  }
  console.log(`\ninferred place names: ${inferred} props`);
  updates.slice(0, 15).forEach(u => console.log('  ' + u));
  if (!DRY) {
    fs.writeFileSync(PROPS_FILE, JSON.stringify(props, null, 2), 'utf8');
    console.log('properties.json updated with placeName/placeDistance.');
  } else {
    console.log('(--dry: properties.json untouched)');
  }
}
console.log(`\nwrote ${PLACES_FILE}`);