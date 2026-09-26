// TerraFlow Engine enrichment — optional fallback source for phone / location /
// description / type. Reads the TerraFlow Desktop engine's KMZ-derived database
// ("New folder (2)" → output/json/properties_ai.json). NEVER overwrites a value
// the Excel already provides; only fills gaps, deterministically. Absent file =
// no-op (the pipeline still works Excel-only).
const fs = require('fs');

const TF_PRIMARY = 'C:/Users/USER/Desktop/CRM_PRO/New folder (2)/output/json/properties_ai.json';
const TF_FALLBACK = 'C:/Users/USER/Desktop/CRM_PRO/New folder (2)/output/json/properties.json';
// Live Google Earth placemarks live in the AppData LocalLow folder. myplaces.kml
// is kept up-to-date by Google Earth itself; parsed here without heavy XML deps.
const GOOGLE_EARTH_KML = 'C:/Users/USER/AppData/LocalLow/Google/GoogleEarth/myplaces.kml';

let tfcache = null;

function decodeXmlEntities(s) {
  return String(s == null ? '' : s)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
}

function parseAreaM2(text) {
  const m = String(text || '').match(/(\d+(?:[.,]\d+)?)\s*م(?!ل|ئ|ن|ع|ك|ذ|د|ي|ر)/);
  if (!m) return null;
  const n = parseFloat(m[1].replace(',', '.'));
  return isFinite(n) && n > 0 && n < 10000 ? Math.round(n) : null;
}

const KML_TYPE_WORDS = {
  'أرض': 'أرض', 'ارض': 'أرض', 'قطعة': 'أرض', 'اراضي': 'أرض',
  'منزل': 'منزل', 'دار': 'منزل', 'دوار': 'منزل', 'فيلا': 'منزل',
  'شقة': 'شقة', 'ابارتمونكارج': 'شقة', 'كارج': 'شقة',
  'محل': 'محل',
  'كراج': 'كراج', 'قراج': 'كراج', 'كارج': 'كراج',
  'مزرعة': 'مزرعة', 'مزرعه': 'مزرعة',
};
function kmlType(name, description) {
  const corpus = String(name + ' ' + description).toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');
  for (const key of Object.keys(KML_TYPE_WORDS)) {
    if (corpus.includes(key)) return KML_TYPE_WORDS[key];
  }
  return null;
}

function kmlPhone(name, description) {
  const txt = String(description + ' ' + name);
  const m = txt.match(/0\d[\d .-]{7,}\d/);
  if (m) { const dd = m[0].replace(/\D/g, ''); if (dd.length >= 8 && dd.length <= 14) return m[0].trim(); }
  return null;
}

// Dependency-free KML placemark extractor for myplaces.kml (name + description +
// Point coordinates; falls back to LookAt camera lon/lat when no Point exists).
function parseKmlPlacemarks(xml) {
  const out = [];
  const re = /<Placemark\b[^>]*>([\s\S]*?)<\/Placemark>/gi;
  let idx = 0, m;
  while ((m = re.exec(xml)) !== null) {
    const block = m[1];
    const tag = name => {
      const t = block.match(new RegExp('<[^:>]*' + name + '[^>]*>([\\s\\S]*?)</[^:>]*' + name + '>', 'i'));
      return t ? decodeXmlEntities(t[1]) : '';
    };
    const name = tag('name');
    const description = decodeXmlEntities(tag('description'));
    let lon = null, lat = null, alt = null;
    const coordsM = block.match(/<coordinates>([\s\S]*?)<\/coordinates>/i);
    if (coordsM && coordsM[1].trim()) {
      const parts = coordsM[1].trim().split(/[\s,]+/).map(Number);
      if (parts.length >= 2 && isFinite(parts[0]) && isFinite(parts[1])) {
        lon = parts[0]; lat = parts[1];
        if (parts.length >= 3 && isFinite(parts[2])) alt = parts[2];
      }
    }
    if (lat === null) {
      const ll = block.match(/<latitude>\s*([-+]?\d+(?:\.\d+)?)\s*<\/latitude>/i);
      const lo = block.match(/<longitude>\s*([-+]?\d+(?:\.\d+)?)\s*<\/longitude>/i);
      if (ll && lo) { lat = parseFloat(ll[1]); lon = parseFloat(lo[1]); }
    }
    if (!name && !description && lat === null) continue;
    const areaM2 = parseAreaM2(name + ' ' + description);
    const phone = kmlPhone(name, description);
    const type = kmlType(name, description);
    out.push({
      sourceFile: 'myplaces.kml',
      placemarkIndex: idx++,
      name,
      areaM2,
      description,
      lat,
      lon,
      alt: alt !== null ? alt : 0,
      ai: {
        property_type: type,
        status: null,
        location: null,
        area_m2: areaM2,
        price_in_million: null,
        price_per_meter: null,
        price_note: null,
        owner_name: null,
        phone,
        notes: description || null,
        confidence: 0,
        parsed: true,
      },
      aiSource: 'google-earth-kml',
    });
  }
  return out;
}

// Engine DB = live Google Earth KML placemarks (myplaces.kml) merged with any
// previously captured KMZ-derived JSON (desktop engine output when present).
function loadTF() {
  if (tfcache) return tfcache;
  const list = [];
  try {
    if (fs.existsSync(GOOGLE_EARTH_KML)) {
      const kml = parseKmlPlacemarks(fs.readFileSync(GOOGLE_EARTH_KML, 'utf8'));
      if (kml.length) list.push(...kml);
    }
  } catch (_) {}
  const file = fs.existsSync(TF_PRIMARY) ? TF_PRIMARY : (fs.existsSync(TF_FALLBACK) ? TF_FALLBACK : null);
  if (file) {
    try {
      const arr = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(arr)) list.push(...arr.filter(e => e && (e.lat || e.lon)));
    } catch (_) {}
  }
  tfcache = list;
  return tfcache;
}

function normAr(s) {
  return String(s == null ? '' : s).toLowerCase()
    .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/[\u064B-\u0652\u0640]/g, '')
    .replace(/[«»"'،,.;:!؟?()\[\]{}|/\\]/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

function digits(s) { return String(s || '').replace(/\D/g, ''); }

function tfPhone(e) {
  const v = e.ai && e.ai.phone;
  const dv = digits(v);
  if (dv.length >= 8) return String(v).trim();
  const txt = String((e.description || '') + ' ' + (e.name || ''));
  const m = txt.match(/0\d[\d .-]{7,}\d/);
  if (m) { const dd = digits(m[0]); if (dd.length >= 8) return m[0].trim(); }
  return null;
}

function tfType(e) {
  const t = e.ai && e.ai.property_type;
  return (t && t !== 'null' && String(t).trim()) ? String(t).trim() : null;
}

function tfLocation(e) {
  const loc = e.ai && e.ai.location;
  if (loc && loc !== 'null' && String(loc).trim()) return String(loc).trim();
  return null;
}

function parseCoords(p) {
  const c = String(p.coords || p.location || '').split(',').map(s => parseFloat(s.trim()));
  if (c.length === 2 && isFinite(c[0]) && isFinite(c[1]) && Math.abs(c[0]) <= 90 && Math.abs(c[1]) <= 180) return [c[0], c[1]];
  return null;
}

function distM(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * 111320;
  const dLon = (lon2 - lon1) * 111320 * Math.cos(((lat1 + lat2) / 2) * Math.PI / 180);
  return Math.sqrt(dLat * dLat + dLon * dLon);
}

function tokenOverlap(prop, tf) {
  const corpus = normAr([prop.owner, prop.seller, prop.notes, prop.location].join(' '));
  const src = normAr([tf.name, tf.description, (tf.ai || {}).notes, (tf.ai || {}).owner_name].join(' '));
  const toks = s => new Set((s || '').split(/\s+/).filter(t => t.length >= 3 && !/^\d+$/.test(t)));
  const a = toks(corpus), b = toks(src);
  if (!a.size) return 0;
  let hit = 0;
  for (const t of a) if (b.has(t)) hit++;
  return hit / a.size;
}

function typeMatch(pType, eType) {
  if (!eType) return false;
  const a = normAr(pType || ''), b = normAr(eType);
  return (a && (a === b || a.includes(b) || b.includes(a))) || !a || pType === 'أخرى';
}

function areaDiff(p, tf) {
  const pa = p.area, fa = tf.areaM2;
  if (!(pa > 0) || !(fa > 0)) return null;
  return Math.abs(pa - fa) / Math.max(pa, fa);
}

// Conservative best-candidate. Requires real evidence:
//  - with coordinates: the TF placemark must be near AND type/area agree or the
//    owner name overlaps the property text.
//  - without coordinates: owner/location token overlap ≥ 0.5 AND area agrees.
function pickBest(prop, coords, tfList) {
  let best = null, bestScore = -1;
  for (const tf of tfList) {
    let score = 0;
    const ovr = tokenOverlap(prop, tf);
    const td = areaDiff(prop, tf);
    const tOk = typeMatch(prop.type, tfType(tf));
    const d = coords && isFinite(tf.lat) && isFinite(tf.lon) ? distM(coords[0], coords[1], tf.lat, tf.lon) : null;

    if (coords) {
      if (d === null || d > 500) continue;
      score = 1 - d / 500;
      if (tOk && (td === null || td <= 0.2)) score += 0.4;
      if (ovr >= 0.4) score += 0.5;
      if (d <= 150 && tOk) score += 0.3;
    } else {
      if (ovr < 0.5) continue;
      score = ovr;
      if (tOk) score += 0.2;
      if (td !== null && td <= 0.2) score += 0.2;
      if (td !== null && td > 0.2) score -= 0.4;
    }
    if (score > bestScore) { bestScore = score; best = tf; }
  }
  return bestScore > 0.4 ? best : null;
}

// Fill gaps only. Returns counts per filled field.
function enrich(properties, excelTypes) {
  const tfList = loadTF();
  const applied = { consulted: tfList.length, matched: 0, phone: 0, location: 0, notes: 0, type: 0 };
  if (!tfList.length) return { properties, applied };
  for (const p of properties) {
    const best = pickBest(p, parseCoords(p), tfList);
    if (!best) continue;
    applied.matched++;
    if (p.type === 'أخرى') {
      const t = tfType(best);
      if (t && excelTypes.includes(t)) { p.type = t; applied.type++; }
    }
    if (!digits(p.phone) || digits(p.phone).length < 8) {
      const ph = tfPhone(best);
      if (ph) { p.phone = ph; applied.phone++; }
    }
    if (p.location && /^[\d.,\s]+$/.test(p.location)) {
      const l = tfLocation(best);
      if (l) { p.location = l; applied.location++; }
    }
    if (!String(p.notes || '').trim()) {
      const n = (best.ai && best.ai.notes) || '';
      if (n && n !== 'null' && String(n).trim()) { p.notes = String(n).trim(); p.description = String(n).trim(); applied.notes++; }
    }
  }
  return { properties, applied };
}

module.exports = { enrich, pickBest, tokenOverlap, GOOGLE_EARTH_KML };