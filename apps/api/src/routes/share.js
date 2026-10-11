'use strict';

// Public share links (no passcode needed).
// POST /api/share/:propertyId  → returns { token, url } (authed)
// GET  /share/:token           → standalone gallery page anyone can open
// GET  /api/public/share/:token→ JSON { id, title, files }
// GET  /api/public/share/:token/photo/*      → optimized web JPEG
// GET  /api/public/share/:token/original/*   → original bytes (attachment)

const fs = require('fs');
const path = require('path');
const { requireApiAuth } = require('../auth');
const { getProperties } = require('../store/properties');
const { getShareToken, propByShareToken } = require('../store/shareTokens');
const { resolvePhotoFile, normalizeSize, streamFile, mimeFor } = require('../media');
const { ensureVariant } = require('../images');
const { collectPhotosRecursive } = require('../photoTree');

const properties = getProperties();

// Standalone Arabic share page. Self-contained (no API dependency for layout);
// it reads the token from its own URL path.
const SHARE_PAGE = `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#0d1f17">
<title>مشاركة معرض العقار</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;700;800&display=swap">
<style>
  :root{--bg:#0d1f17;--card:#14301f;--text:#e8f3ec;--muted:#9fb8a8;--accent:#34d399;}
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:'Tajawal','Segoe UI',Tahoma,Arial,sans-serif;background:var(--bg);color:var(--text);min-height:100vh}
  .wrap{max-width:960px;margin:0 auto;padding:20px}
  h1{font-size:1.4rem;color:var(--accent);margin-bottom:4px}
  .sub{color:var(--muted);font-size:.85rem;margin-bottom:16px}
  .det{background:var(--card);border:1px solid rgba(52,211,153,.15);border-radius:14px;padding:12px 16px;margin-bottom:18px}
  .det .row{display:grid;grid-template-columns:120px 1fr;gap:8px;padding:5px 0;border-bottom:1px dashed rgba(159,184,168,.12);font-size:.95rem}
  .det .row:last-child{border-bottom:none}
  .det .k{color:var(--muted)}
  .det .v{color:var(--text);font-weight:500;white-space:pre-wrap;word-break:break-word}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:12px}
  .item{background:var(--card);border-radius:12px;overflow:hidden;border:1px solid rgba(52,211,153,.15)}
  .item img{width:100%;height:180px;object-fit:cover;display:block;background:#0a2416}
  .empty{padding:60px 10px;text-align:center;color:var(--muted)}
  .footer{color:var(--muted);font-size:.72rem;margin-top:18px;text-align:center}
</style>
</head>
<body><div class="wrap">
  <h1 id="t">معرض العقار</h1>
  <div class="sub" id="s">جارٍ التحميل…</div>
  <div id="d" class="det" style="display:none"></div>
  <div class="grid" id="g"></div>
  <div class="footer">نُشر عبر نظام TerraFlow</div>
</div>
<script>
(function(){
  var T='/api/public/share/';
  (function(){var m=location.pathname.match(/([a-f0-9]{32,64})\/?$/i);if(m)T+=m[1];})();
  function esc(x){return String(x==null?'':x).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];});}
  function rows(d){
    if(!d) return '';
    var R=[];
    if(d.status) R.push(['الحالة',d.status]);
    if(d.type) R.push(['النوع',d.type]);
    if(d.area) R.push(['المساحة',d.area+' م²']);
    var price=d.priceOriginal ? (d.priceOriginal+(d.priceType==='per_m2'?' /م²':''))
      : (d.priceNum?Number(d.priceNum).toLocaleString('ar-DZ')+' دج':'');
    if(price) R.push(['السعر',price]);
    if(d.location) R.push(['الموقع',d.location]);
    if(d.owner) R.push(['المالك',d.owner]);
    if(d.seller&&d.seller!=='مع المالك') R.push(['البائع',d.seller]);
    if(d.phone) R.push(['الهاتف',d.phone]);
    if(d.notes) R.push(['البيان',d.notes]);
    if(d.saleDate) R.push(['تاريخ البيع',d.saleDate]);
    R.push(['المرجع',d.id||'']);
    var h='';R.forEach(function(r){h+='<div class="row"><div class="k">'+esc(r[0])+'</div><div class="v">'+esc(r[1])+'</div></div>';});
    return h;
  }
  fetch(T).then(function(r){return r.ok?r.json():Promise.reject(r.status)})
    .then(function(d){
      document.title=(d.title||'معرض العقار')+' — TerraFlow';
      document.getElementById('t').textContent=d.title||'معرض العقار';
      document.getElementById('s').textContent=d.count+' صورة'+(d.at?(' • '+d.at):'');
      var dh=rows(d.details);
      if(dh){var dd=document.getElementById('d');dd.innerHTML=dh;dd.style.display='block';}
      var g=document.getElementById('g');
      if(!d.files||!d.files.length){g.innerHTML='<div class="empty">لا توجد صور</div>';return}
      d.files.forEach(function(f){
        var a=document.createElement('a');a.className='item';
        a.href=T+'/original/'+encodeURIComponent(f);
        a.target='_blank';
        var img=document.createElement('img');
        img.loading='lazy';
        img.decoding='async';
        img.src=T+'/photo/'+encodeURIComponent(f)+'?size=sm';
        img.alt='';
        a.appendChild(img);g.appendChild(a);
      });
    })
    .catch(function(){document.getElementById('s').textContent='تعذر تحميل المعرض — رابط غير صالح.'});
})();
</script>
</body></html>`;

function register(app) {
  app.post('/api/share/:propertyId', requireApiAuth, (req, res) => {
    const prop = properties.find(p => p.id === req.params.propertyId);
    if (!prop) return res.status(404).json({ error: 'Not found' });
    const token = getShareToken(prop.id);
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim() || 'http';
    const url = `${proto}://${req.get('host')}/share/${token}`;
    res.json({ token, url });
  });

  app.get('/share/:token', (req, res) => {
    const prop = propByShareToken(req.params.token);
    if (!/^[a-f0-9]{32,64}$/.test(req.params.token) || !prop || prop.visibility === 'private') {
      return res.status(404).send('Invalid share link');
    }
    res.setHeader('Cache-Control', 'no-cache');
    res.send(SHARE_PAGE);
  });

  app.get('/api/public/share/:token', (req, res) => {
    const prop = propByShareToken(req.params.token);
    if (!prop || prop.visibility === 'private' || !prop.photosDir || !fs.existsSync(prop.photosDir)) {
      return res.status(404).json({ error: 'Not found' });
    }
    const files = collectPhotosRecursive(prop.photosDir)
      .map(f => path.relative(prop.photosDir, f))
      .sort((a, b) => a.localeCompare(b, 'en'));
    let photoDate = prop.photoDate || prop.listedAt || prop.dateAdded || null;
    const at = photoDate ? String(photoDate).slice(0, 10) : null;
    // Public page keeps contact phone but never ships internal notes.
    res.json({
      id: prop.id,
      title: prop.propertyName || prop.owner || prop.type || prop.id,
      details: {
        propertyName: prop.propertyName || '',
        type: prop.type || '', area: prop.area || '',
        status: prop.status || '', location: prop.location || '',
        owner: prop.owner || '', seller: prop.seller || '',
        phone: prop.phone || '', notes: '',
        priceOriginal: prop.priceOriginal || '', priceNum: prop.priceNum || '',
        priceType: prop.priceType || '',
        saleDate: prop.saleDate ? String(prop.saleDate).slice(0, 10) : ''
      },
      count: files.length, at, files
    });
  });

  app.get('/api/public/share/:token/photo/*', async (req, res) => {
    const prop = propByShareToken(req.params.token);
    if (!prop || prop.visibility === 'private') return res.status(404).send('Not found');
    const filePath = resolvePhotoFile(prop, req.params[0]);
    if (!filePath) return res.status(404).send('Not found');
    const size = normalizeSize(req.query.size || 'md');
    try {
      const cached = await ensureVariant(filePath, size);
      return streamFile(res, cached, 'image/jpeg');
    } catch (e) {
      return streamFile(res, filePath, mimeFor(filePath));
    }
  });

  app.get('/api/public/share/:token/original/*', (req, res) => {
    const prop = propByShareToken(req.params.token);
    if (!prop || prop.visibility === 'private') return res.status(404).send('Not found');
    const filePath = resolvePhotoFile(prop, req.params[0]);
    if (!filePath) return res.status(404).send('Not found');
    const safe = path.basename(filePath);
    const enc = encodeURIComponent(safe).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16));
    res.setHeader('Content-Disposition', `attachment; filename="${safe}"; filename*=UTF-8''${enc}`);
    res.setHeader('Content-Type', mimeFor(filePath));
    fs.createReadStream(filePath).pipe(res);
  });
}

module.exports = { register };