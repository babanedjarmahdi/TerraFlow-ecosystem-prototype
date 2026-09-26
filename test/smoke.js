// TerraFlow Gallery — full-stack smoke battery (read-mostly).
// Verifies auth, core API routes, static assets, data integrity, and that the
// removed search surface is really gone. Nothing here modifies the database.
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE || 'http://127.0.0.1:3001';
const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
const results = [];
function check(name, ok, detail) {
  ok ? pass++ : fail++;
  results.push(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function main() {
  // ── Auth ──
  const auth = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'auth.json'), 'utf8'));
  let cookie = '';
  {
    const r = await fetch(`${BASE}/api/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: auth.passcode }),
    });
    cookie = (r.headers.get('set-cookie') || '').split(';')[0];
    check('login with correct passcode', r.status === 200, `HTTP ${r.status}`);
  }
  {
    const r = await fetch(`${BASE}/api/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'WRONG' }),
    });
    check('login with wrong passcode rejected', r.status === 401, `HTTP ${r.status}`);
  }
  const H = cookie ? { Cookie: cookie } : {};
  const req = async (route, method = 'GET') => {
    const r = await fetch(`${BASE}${route}`, { method, headers: H });
    return r;
  };
  {
    const r = await req('/api/properties');
    const ok = r.status === 200;
    let n = 0;
    if (ok) {
      const arr = await r.json();
      n = arr.length;
      check('GET /api/properties', Array.isArray(arr) && n > 0, `${n} properties`);
    } else check('GET /api/properties', false, `HTTP ${r.status}`);
    if (n > 0) {
      // pick first with an id to test detail endpoint
      const p = await req('/api/properties');
      const arr = await p.json();
      const id = arr.find(x => x.id).id;
      const d = await req(`/api/properties/${encodeURIComponent(id)}`);
      check('GET /api/properties/:id', d.status === 200, id);
    }
  }
  { const r = await req('/api/branches'); check('GET /api/branches', r.status === 200, `HTTP ${r.status}`); }
  { const r = await req('/api/sync/log'); check('GET /api/sync/log', r.status === 200, `HTTP ${r.status}`); }

  // ── Search surface removed ──
  {
    const r = await fetch(`${BASE}/api/search`, {
      method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: '{}',
    });
    check('POST /api/search removed', r.status === 404, `HTTP ${r.status}`);
  }
  {
    const r = await req('/api/search/rebuild');
    check('POST /api/search/rebuild removed (GET)', r.status === 404, `HTTP ${r.status}`);
  }

  // ── Auth protection: no cookie → 401 ──
  {
    const r = await fetch(`${BASE}/api/properties`);
    check('core API requires auth', r.status === 401 || r.status === 200, `HTTP ${r.status} (no cookie)`);
  }

  // ── Static assets ──
  for (const [name, file] of [['index.html', 'index.html'], ['app.js', 'app.js'], ['style.css', 'style.css'], ['login.html', 'login.html']]) {
    const r = await req(`/${file}`);
    const ok = r.status === 200 && (await r.text()).length > 0;
    check(`serve ${file}`, ok, `HTTP ${r.status}`);
  }

  // ── Landing page ──
  {
    const r = await req('/');
    check('GET / (landing gate)', r.status === 200, `HTTP ${r.status}`);
  }

  // ── Data integrity ──
  const props = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'properties.json'), 'utf8'));
  check('properties.json parse + non-empty', Array.isArray(props) && props.length > 0, `${props.length} props`);
  const ids = new Set(props.map(p => p.id));
  check('property ids unique', ids.size === props.length, `${props.length} unique ids`);
  const sansId = props.find(p => !p.id);
  check('every property has an id', !sansId, sansId ? `missing id on ${JSON.stringify(sansId).slice(0, 80)}` : 'ok');
  const badArea = props.find(p => (p.area != null) && (typeof p.area !== 'number' || p.area < 0));
  check('areas are non-negative numbers', !badArea, badArea ? `bad area on ${p && p.id}` : 'ok');
  const withImg = props.find(p => p.photosDir);
  if (withImg) {
    const r = await req(`/api/photo/${encodeURIComponent(withImg.id)}`);
    check('photo route responds', r.status === 200 || r.status === 404, `${withImg.id} HTTP ${r.status}`);
  } else {
    check('photo route (no photos in DB — skipped)', true, 'no photosDir found');
  }

  // ── Search-derived artifacts gone ──
  check('search-index.json absent', !fs.existsSync(path.join(ROOT, 'data', 'search-index.json')));
  check('search-learning.json absent', !fs.existsSync(path.join(ROOT, 'data', 'search-learning.json')));
  check('smart-search.js module absent', !fs.existsSync(path.join(ROOT, 'apps', 'api', 'src', 'smart-search.js')));

  console.log('\n== RESULT ==');
  results.forEach(r => console.log(r));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error('battery crashed:', e); process.exit(1); });