// TerraFlow — build SMART_DICT from the CRM Excel workbook.
// Usage: node scripts/build_dictionary.js <extracted-xl-dir> <output.js>
// The .ps1 wrapper expands the .xlsx then calls this.
const fs = require('fs');
const path = require('path');

const root = process.argv[2];
const outFile = process.argv[3];
if (!root || !outFile) { console.error('usage: node build_dictionary.js <xl-dir> <out.js>'); process.exit(1); }
const xl = path.join(root, 'xl');

// ── shared strings ──
const ss = fs.readFileSync(path.join(xl, 'sharedStrings.xml'), 'utf8');
const shared = [];
let m;
const siRe = /<si>(.*?)<\/si>/gs;
while ((m = siRe.exec(ss))) {
  let text = '';
  const pat = /<t[^>]*>(.*?)<\/t>/gs;
  let tm;
  while ((tm = pat.exec(m[1]))) text += tm[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&#10;/g, ' ').replace(/&#xD;/g, ' ').replace(/&quot;/g, '"');
  shared.push(text.trim());
}

function parseSheet(filename) {
  const xml = fs.readFileSync(path.join(xl, 'worksheets', filename), 'utf8');
  const cells = [];
  const rowRe = /<row[^>]*>([\s\S]*?)<\/row>/g;
  const cRe = /<c r="([A-Z]+)(\d+)"([^>]*)>(?:<v>([^<]*)<\/v>|<is>[\s\S]*?<t[^>]*>([^<]*)<\/t>[\s\S]*?<\/is>)?<\/c>/g;
  let rm;
  while ((rm = rowRe.exec(xml))) {
    const row = [];
    let cm;
    while ((cm = cRe.exec(rm[1]))) {
      const col = cm[1], attrs = cm[3], v = cm[4], is = cm[5];
      let val = null;
      if (v !== undefined) val = /t="s"/.test(attrs) ? shared[+v] : (/t="str"/.test(attrs) ? v : v);
      else if (is !== undefined) val = is;
      row.push({ col, r: cm[2], val });
    }
    cells.push(row);
  }
  return cells;
}

// ── Arabic normalization (mirror of app.js normAr + stripPlace + cleanLoc) ──
function normAr(s) {
  if (!s) return '';
  return String(s)
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ة/g, 'ه');
}
const stripConnectors = /^(ناحيه|بلديه|منطقه|دوش|حي|حومه|قرب|امام|وسط|المدينه|لسد|خارج|داخل)\s+/;
const NOISE_WORDS = new Set(['هنا', 'وين', 'قرب', 'امام', 'وسط', 'تحت', 'فوق', 'بجانب', 'بجنب', 'جانب', 'طريق', 'الطريق', 'المدينه', 'البلديه', 'الحومه', 'الجامع', 'مدينه', 'قريه', 'قبلي', 'الخارج', 'الموقع', 'العنوان', 'كلمه', 'البحث', 'بعد', 'قريب']);
const PEOPLE_STOP = new Set(['المالك', 'صاحب', 'الارض', 'البلد', 'دج', 'منزل', 'ارض', 'عقار', 'مع', 'ال', 'ابن', 'بنت', 'سيد', 'شيخ']);
const COORD_RE = /^-?[\d.,\s\-/]*\d+$/;
const DIGITS = /[0-9٠-٩]/;

function clean(token) {
  return normAr(token).replace(/[^\p{L}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

// ── collect ──
// Headers live in rows 1–3 of sheets 3/4 and row 1–3 of sheet 6; skip them.
const s3 = parseSheet('sheet3.xml').slice(3); // properties
const s4 = parseSheet('sheet4.xml').slice(3); // clients
const s6 = parseSheet('sheet6.xml').slice(3); // followup

function get(rows, col) {
  const out = [];
  for (const row of rows) for (const c of row) if (c.col === col && c.val != null && String(c.val).trim()) out.push(String(c.val).trim());
  return out;
}

// places: property locations (sheet3 D), client preferred locations (sheet4 D)
const placeRaw = [
  ...get(s3, 'D'),
  ...get(s4, 'D').map(s => s.replace(/[/،و\-]/g, ' ').replace(/\s+/g, ' ')),
].map(s => s.split(/\s*[/،]\s*/)).flat();

// people: owners (s3 G) + sellers (s3 H) + client names (s4 A) + followup sellers (s6 B)
const peopleRaw = [
  ...get(s3, 'G'),
  ...get(s3, 'H').filter(s => !/مع المالك/i.test(s)),
  ...get(s4, 'A'),
  ...get(s6, 'B'),
].map(s => s.replace(/^المالك:\s*/i, '').trim());

function canonPlace(s) {
  s = clean(s);
  if (!s || COORD_RE.test(s) || s.length < 2) return null;
  s = s.replace(stripConnectors, '');
  s = s.trim();
  if (!s || s.length < 2) return null;
  return s;
}
function placeTokens(s) {
  const toks = new Set();
  for (const t of s.split(/\s+/)) {
    let w = t.replace(/^ال/, '');
    if (NOISE_WORDS.has(t) || NOISE_WORDS.has(w)) continue;
    if (DIGITS.test(w) || COORD_RE.test(w)) continue;
    if (w.length < 3) continue;
    toks.add(w);
  }
  return toks;
}
function canonPerson(s) {
  let t = clean(s);
  if (!t || DIGITS.test(t) || t.length < 4) return null;
  const words = t.split(/\s+/).filter(w => !PEOPLE_STOP.has(w) && !DIGITS.test(w) && w.length >= 3 && w !== 'صاحب');
  const phrase = words.join(' ');
  if (!phrase) return null;
  return phrase;
}

const placePhrases = new Set();
const placeWords = new Set();
for (const s of placeRaw) {
  const c = canonPlace(s);
  if (!c) continue;
  if (c.length >= 3 && c.split(/\s+/).length <= 4) placePhrases.add(c);
  for (const w of placeTokens(c)) placeWords.add(w);
}

const peoplePhrases = new Set();
const peopleWords = new Set();
for (const s of peopleRaw) {
  const c = canonPerson(s);
  if (!c) continue;
  peoplePhrases.add(c);
  for (const w of c.split(/\s+/)) if (w) peopleWords.add(w);
}

// heuristics not supported yet: report
console.log('places phrases:', placePhrases.size, '| place words:', placeWords.size);
console.log('people phrases:', peoplePhrases.size, '| people words:', peopleWords.size);
console.log('first places:', [...placePhrases].slice(0, 12));
console.log('first people:', [...peoplePhrases].slice(0, 12));

// ── place co-occurrence network ────────────────────
// Compound location cells pair places up a lot ("توغريفت التوزوز",
// "صالوحه او بابانشاشه", "عوقبه ات نعاليف"). Two place words in the SAME cell
// form a relation; heat(A,B) = cooc(A,B) / min(countA, countB). Only relations
// with heat > 0.6 are published, hottest-first. Tokens are ال-normalized so
// "التوزوز" and "توزوز" count as one place.
//
// IMPORTANT: a known multi-word place phrase ("شعبه بكه دوبل", "لازون عبازه")
// is ONE place, not a pair of co-occurring places. Pairs that appear together
// inside any known compound phrase are excluded from the network so "شعبه"↔"بكه"
// never get reported as a relation.
const REL_STOP = new Set(`
  ناحيه بلديه منطقه دوش حي حومه او و من الى في ثم على واد حوش لكاف خلف مسجد وسط
  فوق تحت جانب بجانب بجنب قريب بعيد داخل خارج امام قباله مثل موثق قليل سفلي علوي
  قديم جديد الحاج ابو للا بن خلق معروف الات اب بطريق نهج شارع دخله دار بابا وعيسي حمو اراضي قطعه عقار
`.split(/\s+/).filter(Boolean));
function wordToken(w) {
  return normAr(w).replace(/^ال/, '');
}
// Suppression set: every unordered word pair inside one known compound phrase.
const samePlacePairs = new Set();
for (const phrase of placePhrases) {
  const set = [...new Set(phrase.split(/\s+/)
    .map(wordToken)
    .filter(w => w.length >= 3 && !REL_STOP.has(w) && !DIGITS.test(w)))];
  for (let i = 0; i < set.length; i++) for (let j = i + 1; j < set.length; j++) {
    const a = set[i], b = set[j];
    samePlacePairs.add(a < b ? a + '\u0001' + b : b + '\u0001' + a);
  }
}
const locCells = [...get(s3, 'D'), ...get(s4, 'D')].map(s => normAr(s));
const wCount = new Map();
const wCooc = new Map();
for (const cell of locCells) {
  const toks = [...new Set(cell.split(/\s+/).filter(Boolean)
    .map(wordToken)
    .filter(w => w.length >= 3 && !REL_STOP.has(w) && !DIGITS.test(w)))];
  for (const t of toks) wCount.set(t, (wCount.get(t) || 0) + 1);
  for (let i = 0; i < toks.length; i++) for (let j = i + 1; j < toks.length; j++) {
    const a = toks[i], b = toks[j];
    const key = a < b ? a + '\u0001' + b : b + '\u0001' + a;
    if (samePlacePairs.has(key)) continue;   // same known place, not a relation
    wCooc.set(key, (wCooc.get(key) || 0) + 1);
  }
}
const wordRelations = {};
for (const [key, c] of wCooc) {
  if (c < 2) continue;
  const [a, b] = key.split('\u0001');
  const h = c / Math.min(wCount.get(a) || 1, wCount.get(b) || 1);
  if (h > 0.6) {
    (wordRelations[a] = wordRelations[a] || []).push({ w: b, h: Math.round(h * 100) / 100 });
    (wordRelations[b] = wordRelations[b] || []).push({ w: a, h: Math.round(h * 100) / 100 });
  }
}
for (const k of Object.keys(wordRelations)) {
  wordRelations[k].sort((x, y) => y.h - x.h);
}

console.log('place word relations:', Object.keys(wordRelations).length,
  '| hot pairs:', Object.values(wordRelations).reduce((n, l) => n + l.length, 0) / 2);
console.log('sample:', Object.entries(wordRelations).slice(0, 10)
  .map(([k, v]) => `${k} → ${v.slice(0, 4).map(x => `${x.w}:${x.h}`).join(', ')}`));

const dict = {
  places: [...placePhrases].sort((a, b) => b.length - a.length),
  placeWords: [...placeWords].sort((a, b) => b.length - a.length),
  people: [...peoplePhrases].sort((a, b) => b.length - a.length),
  peopleWords: [...peopleWords].sort((a, b) => b.length - a.length),
  wordRelations,
};

const js = '// Auto-generated from CRM Excel: `npm run build:dictionary` (scripts/build_dictionary.ps1)\n'
  + '// Classifies place & person tokens for the smart search.\n'
  + 'window.SMART_DICT = ' + JSON.stringify(dict) + ';\n';
fs.writeFileSync(outFile, js, 'utf8');
console.log('wrote', outFile, '(', fs.statSync(outFile).size, 'bytes )');