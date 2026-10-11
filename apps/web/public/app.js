// TerraFlow Gallery — Frontend Logic

let properties = [];
let branches = [];
let branchNames = {};
let filtered = [];
let activeType = 'all';
let activeStatus = 'all';
let photoOnly = false;

// Type filter shows ONLY the property types actually used in the Excel sheet
// (order = sheet usage frequency). "الكل" still shows everything else.
const EXCEL_TYPE_FILTERS = ['أرض', 'منزل', 'مزرعة', 'كركاس', 'محل', 'كراج', 'شقة', 'محل تجاري', 'فيلا'];
const STATUS_FILTERS = ['متوفر', 'محجوز', 'مباع', 'للإيجار', 'مؤرشف'];
// Archived (مؤرشف) records are hidden from the main "الكل" gallery by default —
// the count and list show only non-archived ones; the archived filter reveals them.
function visibleProps() { return properties.filter(p => p.status !== 'مؤرشف'); }
let searchQuery = '';
let priceMin = null;
let priceMax = null;
let currentProperty = null;
let currentPhotoIndex = 0;
let currentPhotos = [];
let editMode = false;
let searchDebounce = null;
let priceDebounce = null;
let addPropertyFolder = null;   // folder chosen for a NEW property (null = none)
let addPropertyFiles = null;    // photos picked for a NEW property (null = none)
let addFormStatus = 'متوفر';     // availability chosen in the add-property form
let _pickerContext = 'property'; // 'property' → assign to currentProperty; 'add' → pick for new property
let _busy = false;              // guards against double-submits
let selectMode = false;
let selected = new Set();
let _foldersCache = null;
let _shareMenu = null;

const AVAILABILITY_STATUSES = ['متوفر', 'محجوز', 'مباع', 'للإيجار', 'مؤرشف'];
const SYNC_MS = 30000;

// GALLERY_PUBLIC_URL is injected by the server on the authed landing page. The
// raw static file keeps a placeholder so the app falls back to same-origin.
const _ph = String(window.GALLERY_PUBLIC_URL || '').trim().replace(/\/+$/, '');
const GALLERY_BASE = (_ph && _ph !== '__GALLERY_PUBLIC_URL__') ? _ph : '';

// ── Init ──────────────────────────────────────────

async function init() {
  try {
    const res = await fetch('/api/properties');
    if (res.status === 401) {
      window.location.href = '/login';
      return;
    }
    if (!res.ok) throw new Error('bad response');
    properties = await res.json();
    filtered = [...properties];
    await loadBranches();
    buildFilters();
    buildStatusFilters();
    setupPriceFilters();
    setupPhotoOnly();
    setupSearch();
    setupKeyboard();
    renderGallery();
    startSync();
  } catch (e) {
    document.getElementById('gallery').innerHTML =
      '<div class="no-results"><span class="emoji">⚠️</span>لا يمكن تحميل البيانات</div>';
  }
}

async function loadBranches() {
  branchNames = {};
  try {
    const res = await fetch('/api/branches');
    if (res.ok) branches = await res.json();
  } catch (_) {}
  // Fill from properties as a fallback
  properties.forEach(p => {
    if (p.branchId && !branchNames[p.branchId]) branchNames[p.branchId] = p.branchName || p.branchId;
  });
  if (!branchNames['local-central']) branchNames['local-central'] = 'المركزي (مباشر)';
}

// ── Type Filters ──────────────────────────────────

function buildFilters() {
  const types = {};
  properties.forEach(p => {
    const t = p.type || 'أخرى';
    types[t] = (types[t] || 0) + 1;
  });
  const nav = document.getElementById('typeFilters');
  if (!nav) return;
  const sorted = Object.entries(types)
    .filter(([type]) => EXCEL_TYPE_FILTERS.includes(type))
    .sort((a, b) => b[1] - a[1]);

  let html = `<button class="filter-btn${activeType === 'all' ? ' active' : ''}" data-type="all" onclick="setType('all')">الكل <span class="filter-count">${visibleProps().length}</span></button>`;
  sorted.forEach(([type, count]) => {
    html += `<button class="filter-btn${activeType === type ? ' active' : ''}" data-type="${escAttr(type)}" onclick="setType(${qattr(type)})">${esc(type)} <span class="filter-count">${count}</span></button>`;
  });
  nav.innerHTML = html;
}

function buildStatusFilters() {
  const nav = document.getElementById('statusFilters');
  if (!nav) return;
  let html = `<button class="filter-btn${activeStatus === 'all' ? ' active' : ''}" data-status="all" onclick="setStatus('all')">الكل <span class="filter-count">${visibleProps().length}</span></button>`;
  STATUS_FILTERS.forEach(status => {
    const count = properties.filter(p => p.status === status).length;
    html += `<button class="filter-btn${activeStatus === status ? ' active' : ''}" data-status="${escAttr(status)}" onclick="setStatus(${qattr(status)})">${esc(status)} <span class="filter-count">${count}</span></button>`;
  });
  nav.innerHTML = html;
}

function setStatus(status) {
  activeStatus = status;
  document.querySelectorAll('#statusFilters .filter-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.status === status);
  });
  doFilter();
}

function setupPhotoOnly() {
  const el = document.getElementById('photoOnly');
  if (!el) return;
  el.addEventListener('change', () => {
    photoOnly = el.checked;
    doFilter();
  });
}

function setType(type) {
  activeType = type;
  document.querySelectorAll('#typeFilters .filter-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.type === type);
  });
  doFilter();
}

// ── Price Filters (min / max) ─────────────────────

function setupPriceFilters() {
  const min = document.getElementById('priceMin');
  const max = document.getElementById('priceMax');
  if (min) min.addEventListener('input', debouncePrice);
  if (max) max.addEventListener('input', debouncePrice);
}

function debouncePrice() {
  clearTimeout(priceDebounce);
  priceDebounce = setTimeout(() => {
    const minEl = document.getElementById('priceMin');
    const maxEl = document.getElementById('priceMax');
    priceMin = minEl && minEl.value !== '' ? Number(minEl.value) : null;
    priceMax = maxEl && maxEl.value !== '' ? Number(maxEl.value) : null;
    doFilter();
  }, 200);
}

// Best-effort numeric price for range filtering. priceNum is authoritative;
// priceOriginal falls back via suffixes (M / K) or a bare number.
function numericPrice(p) {
  if (p.priceNum != null && !isNaN(Number(p.priceNum))) return Number(p.priceNum);
  const s = String(p.priceOriginal || '').trim();
  if (!s) return null;
  const low = s.toLowerCase().replace(/\s+/g, '');
  let n = null;
  let m = /^(\d+(?:[.,]\d+)?)m(?:ilion)?$/.exec(low);
  if (m) n = parseFloat(m[1].replace(',', '.')) * 1e6;
  if (n == null) {
    m = /^(\d+(?:[.,]\d+)?)k$/.exec(low);
    if (m) n = parseFloat(m[1].replace(',', '.')) * 1e3;
  }
  if (n == null) {
    const t = parseFloat(String(s).replace(/,/g, '').replace(/[^\d.]/g, ''));
    if (!isNaN(t)) n = t;
  }
  return n;
}

// ── Search ────────────────────────────────────────

function setupSearch() {
  const input = document.getElementById('searchInput');
  if (!input) return;
  input.addEventListener('input', () => {
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => {
      searchQuery = input.value.trim();
      doFilter();
    }, 180);
  });
}

// Sort gallery newest-first by date added (falls back to folder scan date).
function sortByDate(a, b) {
  const ka = dateSortKey(a), kb = dateSortKey(b);
  if (ka == null && kb == null) return 0;
  if (ka == null) return 1;
  if (kb == null) return -1;
  return kb - ka;
}
function dateSortKey(p) {
  const raw = (p.dateAdded || p.folderDate || (p.source === 'folder' ? p.listedAt : '') || '').trim();
  const t = Date.parse(raw);
  return isNaN(t) ? null : t;
}

function doFilter() {
  const q = searchQuery.toLowerCase();
  const pmin = priceMin;
  const pmax = priceMax;
  filtered = properties.filter(p => {
    if (activeType !== 'all' && (p.type || 'أخرى') !== activeType) return false;
    if (p.status === 'مؤرشف' && activeStatus !== 'مؤرشف') return false;
    if (activeStatus !== 'all' && p.status !== activeStatus) return false;
    if (photoOnly && !p.photosDir) return false;
    if (pmin != null || pmax != null) {
      const price = numericPrice(p);
      if (price != null) {
        if (pmin != null && price < pmin) return false;
        if (pmax != null && price > pmax) return false;
      }
    }
    if (!q) return true;
    const fields = [p.id, p.type, p.status, p.location, p.owner, p.seller, p.propertyName, p.notes, p.description, String(p.area || '')];
    return fields.some(f => f && f.toLowerCase().includes(q));
  });
  renderGallery();
}

// ── Gallery Rendering ─────────────────────────────

function renderGallery() {
  const gallery = document.getElementById('gallery');
  document.getElementById('stats').textContent = `${filtered.length} من ${visibleProps().length} عقار`;

  if (filtered.length === 0) {
    gallery.innerHTML = '<div class="no-results"><span class="emoji">🔍</span>لا توجد نتائج مطابقة</div>';
    updateSelBar();
    return;
  }

  gallery.innerHTML = filtered.slice().sort(sortByDate).map(propertyCard).join('');
  updateSelBar();
}

function propertyCard(p) {
  const hasPhotos = !!p.photosDir;
  const media = hasPhotos
    ? `<img loading="lazy" decoding="async" src="${photoUrl(p)}"
         srcset="${photoUrl(p, null, 'sm')} 400w, ${photoUrl(p, null, 'md')} 800w"
         sizes="(min-width: 1280px) 390px, (min-width: 768px) 320px, 92vw"
         alt="${esc(p.type || '')}" onerror="this.parentElement.innerHTML='<div class=no-photo>لا توجد صور</div>'">`
    : '<div class="no-photo">لا توجد صور</div>';
  const price = formatPrice(p);
  const selCls = selected.has(p.id) ? ' sel' : '';
  const newBadge = p.newMatch ? '<span class="card-new" title="مطابقة جديدة للصور">★ جديد</span>' : '';
  const unmBadge = p.unmatched ? '<span class="card-unmatched" title="تم فك الارتباط نهائيًا — لا تُطابق تلقائيًا مع مجلد الصور">🚫 غير مربوطة</span>' : '';
  const age = ageBadge(p);
  const clicks = selectMode
    ? `toggleSelect(this, ${qattr(p.id)})`
    : `openProperty(${qattr(p.id)})`;
  return `
    <div class="property-card${selCls}" onclick="${clicks}">
      <div class="card-media">
        ${media}
        <div class="card-shade"></div>
        ${price ? `<div class="card-price"><span class="price-label">${esc(price)}</span></div>` : ''}
        ${age}
        <div class="status-glass status-${p.status}"><span class="status-dot"></span>${esc(p.status)}</div>
        ${selectMode ? '<div class="sel-box"><i></i></div>' : ''}
      </div>
      <div class="card-body">
        <div class="card-title-row">
          <div class="card-title">${esc(p.propertyName || p.owner || p.type || p.id)}</div>
          ${newBadge}${unmBadge}
        </div>
        <div class="card-tags">
          <span class="card-type type-${p.type || 'أخرى'}">${esc(p.type || 'أخرى')}</span>
        </div>
        <div class="card-id">${esc(p.id)}${p.branchId && branchNames[p.branchId] ? ' · ' + esc(branchNames[p.branchId]) : ''}</div>
        ${cardMeta(p)}
        ${p.description ? `<div class="card-desc">${esc(p.description)}</div>` : ''}
      </div>
      <div class="card-foot">
        <button class="btn-share btn-link-card" onclick="sharePhotos(event, ${qattr(p.id)})">
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><circle cx="12" cy="13" r="4" stroke="currentColor" stroke-width="1.8"/></svg>
          مشاركة الصور
        </button>
      </div>
    </div>`;
}

function cardMeta(p) {
  let h = '<div class="card-meta">';
  if (p.area) h += `<span class="meta-chip"><svg class="mi" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 21s-7-5.6-7-11a7 7 0 0 1 14 0c0 5.4-7 11-7 11z" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="10" r="2.5" stroke="currentColor" stroke-width="1.8"/></svg>${esc(p.area)} م²</span>`;
  if (p.location) h += `<span class="meta-chip"><svg class="mi" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 21s-7-5.6-7-11a7 7 0 0 1 14 0c0 5.4-7 11-7 11z" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="10" r="2.5" stroke="currentColor" stroke-width="1.8"/></svg>${esc(p.location)}</span>`;
  if (p.phone) h += `<span class="meta-chip"><svg class="mi" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3 19.5 19.5 0 0 1-6-6 19.8 19.8 0 0 1-3-8.7A2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 2 .7 2.8a2 2 0 0 1-.4 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.9.6 2.8.7a2 2 0 0 1 1.7 2z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>${esc(p.phone)}</span>`;
  return h + '</div>';
}

function ageBadge(p) {
  const d = p.folderDate || (p.source === 'folder' ? p.listedAt : '');
  if (!d) return '';
  const ms = Date.parse(d);
  if (isNaN(ms)) return '';
  const days = (Date.now() - ms) / 86400000;
  if (days < 2) return '<span class="age-badge new">جديد</span>';
  if (days < 7) return '<span class="age-badge soon">جديد</span>';
  return '';
}

// ── Photo URLs (same-origin or public base) ────────
// size: 'sm' (400w) | 'md' (800w) | 'lg' (1600w); legacy 'thumb'/'web' map to
// sm/md so old cached HTML keeps working.

function photoUrl(p, file, size) {
  const q = [];
  if (size) q.push('size=' + size);
  if (p.photoStamp) q.push('v=' + p.photoStamp);
  const qs = q.length ? '?' + q.join('&') : '';
  const base = GALLERY_BASE || '';
  const id = encodeURIComponent(p.id);
  if (file) {
    const rel = String(file).split('/').map(encodeURIComponent).join('/');
    return `${base}/api/photo/${id}/${rel}${qs}`;
  }
  return `${base}/api/photo/${id}${qs}`;
}

function originalUrl(p, file) {
  const base = GALLERY_BASE || '';
  const rel = String(file).split('/').map(encodeURIComponent).join('/');
  return `${base}/api/original/${encodeURIComponent(p.id)}/${rel}`;
}

// ── Property Detail ───────────────────────────────

async function openProperty(id) {
  if (selectMode) return;
  currentProperty = properties.find(p => p.id === id);
  if (!currentProperty) return;

  currentPhotoIndex = 0;
  currentPhotos = [];

  try {
    const res = await fetch(`/api/photos/${encodeURIComponent(id)}`);
    if (res.status === 401) { window.location.href = '/login'; return; }
    currentPhotos = await res.json();
  } catch (e) {
    currentPhotos = [];
  }

  renderModal();
  document.getElementById('modal').classList.remove('hidden');
  document.body.style.overflow = 'hidden';
}

function closeModal() {
  document.getElementById('modal').classList.add('hidden');
  document.body.style.overflow = '';
  currentProperty = null;
  editMode = false;
}

function renderModal() {
  const p = currentProperty;
  if (!p) return;
  const body = document.getElementById('modalBody');

  if (editMode) {
    body.innerHTML = renderEditForm(p);
    return;
  }

  let html = '';

  if (currentPhotos.length > 0) {
    html += renderPhotoGallery();
    html += `
      <div class="modal-actions" style="margin-top:10px">
        <button class="btn" onclick="setCurrentAsCover(${currentPhotoIndex})">⭐ جعلها صورة الغلاف</button>
        <button class="btn btn-danger" onclick="deleteCurrentPhoto(${currentPhotoIndex})">🗑 حذف هذه الصورة</button>
      </div>`;
  } else {
    html += '<div class="no-photos-placeholder">لا توجد صور لهذا العقار</div>';
  }

  html += '<div class="modal-info">';
  html += modalHeader(p);

  html += '<div class="info-grid">';
  html += infoItem('النوع', p.type);
  if (p.area) html += infoItem('المساحة', p.area + ' م²');
  const price = formatPrice(p);
  if (price) html += infoItem('السعر', price, 'price');
  html += renderQuickStatus(p);
  if (p.location) {
    html += infoItem('الموقع', p.location);
  } else if (p.placeName) {
    html += infoItem('الموقع', `${p.placeName} (تقريبي)`);
  }
  if (p.coords) {
    html += `<div class="info-item"><div class="info-label">الإحداثيات</div><div class="info-value">${esc(p.coords)}</div></div>`;
  }
  if (p.owner) html += infoItem('المالك', p.owner);
  if (p.seller) html += infoItem('البائع', p.seller);
  if (p.phone) html += infoItem('الهاتف', p.phone, 'phone');
  if (p.dateAdded) html += infoItem('تاريخ الإضافة', p.dateAdded);
  html += '</div>';

  if (p.description) {
    html += `<div style="margin-bottom:16px"><div class="info-label">الوصف</div><p style="line-height:1.6;color:var(--text2)">${esc(p.description)}</p></div>`;
  }

  if (p.notes) {
    html += `
      <div class="internal-notes">
        <h3>🔒 ملاحظات داخلية</h3>
        <p>${esc(p.notes)}</p>
      </div>`;
  }

  if (p.unmatched && !p.photosDir) {
    html += `<div class="unmatch-note">🚫 فُكّ الارتباط بين هذا العقار ومجلد الصور نهائيًا — لن يُربط تلقائيًا عند إعادة الاستيراد. يمكنك إسناد مجلد يدويًا في أي وقت.</div>`;
  }

  html += '<div class="modal-actions">';
  if (p.googleMapsUrl) {
    html += `<a class="btn" href="${escAttr(p.googleMapsUrl)}" target="_blank" rel="noopener">📍 خرائط جوجل</a>`;
  } else if (p.coords) {
    const parts = String(p.coords).split(',').map(s => s.trim());
    if (parts.length === 2 && parts[0] && parts[1]) {
      html += `<a class="btn" href="https://www.google.com/maps?q=${encodeURIComponent(parts[0] + ',' + parts[1])}" target="_blank" rel="noopener">📍 خرائط جوجل</a>`;
    }
  }
  if (p.googleEarthUrl) {
    html += `<a class="btn" href="${escAttr(p.googleEarthUrl)}" target="_blank" rel="noopener">🌍 جوجل إيرث</a>`;
  }
  if (p.photosDir) {
    html += `<span class="btn" style="opacity:0.7;cursor:default">📂 ${esc(folderName(p.photosDir))}</span>`;
    html += `<span class="btn btn-unmatch" onclick="unmatchProperty()" title="إلغاء المطابقة نهائيًا مع مجلد الصور">🚫 فك الارتباط</span>`;
  }
  html += '<span class="btn" style="cursor:pointer" onclick="openFolderPicker()">📁 إسناد/تغيير مجلد</span>';
  html += '<span class="btn" style="cursor:pointer" onclick="document.getElementById(\'photoUpload\').click()">⬆️ رفع صور</span>';
  html += '<input type="file" id="photoUpload" accept="image/*" multiple style="display:none" onchange="uploadPhotos(this.files)">';
  html += '<span id="uploadStatus" class="upload-status"></span>';
  html += `<span class="btn btn-danger" onclick="openDeleteProperty(${qattr(p.id)})">🗑 حذف</span>`;
  html += '</div>';

  html += '<div class="modal-actions">';
  html += `<button class="btn btn-whatsapp" onclick="sharePhotos(null, ${qattr(p.id)})">📸 مشاركة الصور</button>`;
  html += `<button class="btn" onclick="shareProperty(null, ${qattr(p.id)})">🔗 رابط مشاركة</button>`;
  html += '</div>';

  html += '</div>'; // modal-info

  body.innerHTML = html;
}

function modalHeader(p) {
  return `
    <div class="modal-header">
      <div>
        <div class="modal-title">${esc(p.propertyName || p.owner || p.type || p.id)} <span class="id-tag">#${esc(p.id)}</span> <span class="type-tag">${esc(p.type || '')}</span></div>
        <div class="modal-subtitle">${p.branchId && branchNames[p.branchId] ? esc(branchNames[p.branchId]) : ''}</div>
      </div>
      <div style="display:flex;gap:8px;align-items:center">
        <button class="btn btn-edit ${editMode ? 'active' : ''}" onclick="toggleEditMode()">${editMode ? '✕ إلغاء التعديل' : '✏️ تعديل'}</button>
        <button class="btn btn-visibility ${p.visibility === 'public' ? 'public' : 'private'}" onclick="toggleVisibility(${qattr(p.id)})">
          ${p.visibility === 'private' ? '🔒 خاص' : '🌐 عام'}
          — ${p.visibility === 'private' ? 'جعله عامًا' : 'جعله خاصًا'}
        </button>
      </div>
    </div>`;
}

function infoItem(label, value, extra) {
  const cls = extra === 'price' ? ' price' : '';
  const display = extra === 'phone'
    ? `<a href="tel:${escAttr(value)}" style="color:inherit;text-decoration:none">${esc(value)}</a>`
    : esc(value);
  return `<div class="info-item"><div class="info-label">${label}</div><div class="info-value${cls}">${display}</div></div>`;
}

// ── Photo Gallery ─────────────────────────────────

function renderPhotoGallery() {
  const p = currentProperty;
  const photo = currentPhotos[currentPhotoIndex];
  const sm = photoUrl(p, photo, 'sm');
  const md = photoUrl(p, photo, 'md');
  const lg = photoUrl(p, photo, 'lg');
  const orig = originalUrl(p, photo);

  let html = '<div class="modal-gallery">';
  // Blur-up: show the tiny sm thumb instantly as a placeholder while the
  // display-size (md) image loads on top — slides feel instant.
  html += `<div class="gallery-stage" style="background-image:url(&quot;${sm}&quot;)">`;
  html += `<img id="mainPhoto" class="main-photo loading" decoding="async" srcset="${sm} 400w, ${md} 800w, ${lg} 1600w" sizes="(min-width: 768px) 820px, 100vw" src="${lg}" alt="صورة ${currentPhotoIndex + 1}" onclick="toggleFullscreen()" onload="this.classList.remove('loading')">`;
  html += `</div>`;
  html += `
    <div class="gallery-actions">
      <a class="btn" id="dlOriginal" href="${orig}" download target="_blank" rel="noopener">⬇ الأصل</a>
      <a class="btn" id="dlWeb" href="${md}" download target="_blank" rel="noopener">⬇ ويب</a>
    </div>`;
  if (currentPhotos.length > 1) {
    html += `<button class="gallery-nav gallery-prev" onclick="prevPhoto(event)">›</button>`;
    html += `<button class="gallery-nav gallery-next" onclick="nextPhoto(event)">‹</button>`;
    html += `<div class="gallery-counter">${currentPhotoIndex + 1} / ${currentPhotos.length}</div>`;
  }
  html += '</div>';

  if (currentPhotos.length > 1) {
    html += '<div class="gallery-thumbs">';
    currentPhotos.forEach((f, i) => {
      const tSrc = photoUrl(p, f, 'thumb');
      html += `<div class="gallery-thumb ${i === currentPhotoIndex ? 'active' : ''}" onclick="goToPhoto(${i})"><img loading="lazy" src="${tSrc}" alt="${i + 1}"></div>`;
    });
    html += '</div>';
  }

  return html;
}

function nextPhoto(e) {
  if (e) e.stopPropagation();
  if (currentPhotoIndex < currentPhotos.length - 1) {
    currentPhotoIndex++;
    updateMainPhoto();
  }
}

function prevPhoto(e) {
  if (e) e.stopPropagation();
  if (currentPhotoIndex > 0) {
    currentPhotoIndex--;
    updateMainPhoto();
  }
}

function goToPhoto(i) {
  currentPhotoIndex = i;
  updateMainPhoto();
}

function updateMainPhoto() {
  const p = currentProperty;
  if (!p) return;
  const photo = currentPhotos[currentPhotoIndex];
  const sm = photoUrl(p, photo, 'sm');
  const md = photoUrl(p, photo, 'md');
  const lg = photoUrl(p, photo, 'lg');
  const img = document.getElementById('mainPhoto');
  if (img) {
    img.classList.add('loading');
    const stage = img.closest('.gallery-stage');
    if (stage) stage.style.backgroundImage = `url("${sm}")`;
    img.onload = () => img.classList.remove('loading');
    img.src = lg;
    img.srcset = `${sm} 400w, ${md} 800w, ${lg} 1600w`;
  }

  const dlOrig = document.getElementById('dlOriginal');
  const dlWeb = document.getElementById('dlWeb');
  if (dlOrig) dlOrig.href = originalUrl(p, photo);
  if (dlWeb) dlWeb.href = md;

  const counter = document.querySelector('.gallery-counter');
  if (counter) counter.textContent = `${currentPhotoIndex + 1} / ${currentPhotos.length}`;

  document.querySelectorAll('.gallery-thumb').forEach((t, i) => {
    t.classList.toggle('active', i === currentPhotoIndex);
  });

  const activeThumb = document.querySelector('.gallery-thumb.active');
  if (activeThumb) activeThumb.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });

  preloadAdjacent();
}

function preloadAdjacent() {
  const p = currentProperty;
  if (!p) return;
  const pre = [currentPhotoIndex - 1, currentPhotoIndex + 1]
    .filter(i => i >= 0 && i < currentPhotos.length)
    .filter(i => i !== currentPhotoIndex);
  pre.forEach(i => {
    // Preload the DISPLAY size (md) — preloading lg wastes bandwidth and does
    // not make the next slide appear any sooner.
    const link = document.createElement('link');
    link.rel = 'preload';
    link.as = 'image';
    link.href = photoUrl(p, currentPhotos[i], 'md');
    document.head.appendChild(link);
  });
}

function toggleFullscreen() {
  const img = document.getElementById('mainPhoto');
  if (!img) return;
  if (document.fullscreenElement) {
    document.exitFullscreen();
  } else {
    img.requestFullscreen().catch(() => {});
  }
}

async function setCurrentAsCover(idx) {
  const p = currentProperty;
  const f = currentPhotos[idx];
  if (!p || !f) return;
  try {
    const r = await fetch(`/api/properties/${encodeURIComponent(p.id)}/cover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ file: f }),
    });
    if (r.status === 401) { window.location.href = '/login'; return; }
    if (!r.ok) throw new Error('cover failed');
    p.photoStamp = Date.now();
    toast('⭐ تم ضبط صورة الغلاف');
  } catch (e) {
    toast('❌ فشل ضبط صورة الغلاف');
  }
  renderGallery();
}

async function deleteCurrentPhoto(idx) {
  const p = currentProperty;
  const f = currentPhotos[idx];
  if (!p || !f) return;
  if (!confirm('هل تريد نقل هذه الصورة إلى سلة الصور؟')) return;
  try {
    const r = await fetch(`/api/properties/${encodeURIComponent(p.id)}/photo/${String(f).split('/').map(encodeURIComponent).join('/')}`, { method: 'DELETE' });
    if (r.status === 401) { window.location.href = '/login'; return; }
    if (!r.ok) throw new Error('del failed');
    const d = await r.json();
    p.photoStamp = Date.now();
    try {
      const l = await fetch(`/api/photos/${encodeURIComponent(p.id)}`);
      if (l.status !== 401) currentPhotos = await l.json();
    } catch (_) {
      currentPhotos = Array.isArray(d.photos) ? d.photos : [];
    }
    if (currentPhotoIndex >= currentPhotos.length) currentPhotoIndex = Math.max(0, currentPhotos.length - 1);
    if (currentPhotos.length === 0) renderModal();
    else updateMainPhoto();
    renderGallery();
    toast('🗑 حُذفت الصورة');
  } catch (e) {
    toast('❌ فشل حذف الصورة');
  }
}

// ── Edit Mode ─────────────────────────────────────

function toggleEditMode() {
  editMode = !editMode;
  renderModal();
}

function editField(label, key, value, opts) {
  const type = (opts && opts.type) || 'text';
  const attrs = {
    text: 'type="text"',
    textarea: 'rows="3"',
    number: 'type="number"',
  }[type] || 'type="text"';
  const val = value == null ? '' : String(value);
  const full = opts && opts.full ? ' full' : '';
  return `
    <label class="edit-field${full}">
      <span class="edit-label">${label}</span>
      ${type === 'textarea'
        ? `<textarea name="${key}" ${opts && opts.rows ? `rows="${opts.rows}"` : 'rows="3"'}>${esc(val)}</textarea>`
        : `<input ${attrs} name="${key}" value="${escAttr(val)}">`}
    </label>`;
}

function escAttr(s) {
  if (s == null) return '';
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function qattr(s) {
  return escAttr(JSON.stringify(String(s == null ? '' : s)));
}

function jsq(s) {
  return JSON.stringify(String(s == null ? '' : s));
}

function renderEditForm(p) {
  let html = '<div class="edit-form">';
  html += `<h3 class="edit-heading">✏️ تعديل العقار — ${esc(p.id)}</h3>`;
  html += '<div class="edit-grid">';
  html += editField('النوع', 'type', p.type);
  html += `
    <label class="edit-field" style="grid-column:1/-1">
      <span class="edit-label">الحالة</span>
      ${renderStatusSeg(p.status, 'setEditStatus')}
      <input type="hidden" name="status" value="${escAttr(p.status)}">
    </label>`;
  html += editField('الموقع', 'location', p.location);
  html += editField('المساحة (م²)', 'area', p.area, { type: 'number' });
  html += editField('السعر الأصلي', 'priceOriginal', p.priceOriginal);
  html += editField('السعر الرقمي', 'priceNum', p.priceNum, { type: 'number' });
  html += editField('نوع السعر (total/per_m2)', 'priceType', p.priceType);
  html += editField('اسم العقار', 'propertyName', p.propertyName);
  html += editField('المالك', 'owner', p.owner);
  html += editField('البائع', 'seller', p.seller);
  html += editField('الهاتف', 'phone', p.phone);
  html += editField('الإحداثيات', 'coords', p.coords);
  html += editField('رابط خرائط جوجل', 'googleMapsUrl', p.googleMapsUrl);
  html += editField('رابط جوجل إيرث', 'googleEarthUrl', p.googleEarthUrl);
  html += editField('تاريخ الإضافة', 'dateAdded', p.dateAdded);
  html += editField('تاريخ البيع', 'saleDate', p.saleDate);
  html += '</div>';
  html += editField('الوصف', 'description', p.description, { type: 'textarea', rows: 4, full: true });
  html += editField('ملاحظات داخلية', 'notes', p.notes, { type: 'textarea', rows: 4, full: true });
  html += `
    <div class="edit-actions">
      <button class="btn btn-primary" onclick="saveEdit()">💾 حفظ التعديلات</button>
      <button class="btn btn-edit" onclick="toggleEditMode()">✕ إلغاء</button>
    </div>`;
  html += '</div>';
  return html;
}

function setEditStatus(st) {
  const hidden = document.querySelector('.edit-form input[name="status"]');
  if (hidden) hidden.value = st;
  document.querySelectorAll('.edit-form .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.status === st));
}

async function saveEdit() {
  const p = currentProperty;
  if (!p) return;
  const form = document.querySelector('.edit-form');
  const data = {};
  form.querySelectorAll('[name]').forEach(el => {
    const key = el.getAttribute('name');
    let v = el.value.trim();
    if (key === 'area' || key === 'priceNum') {
      v = v === '' ? null : Number(v);
      if (v !== null && isNaN(v)) v = null;
    }
    data[key] = v;
  });

  try {
    const res = await fetch(`/api/properties/${encodeURIComponent(p.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (res.status === 401) { window.location.href = '/login'; return; }
    if (!res.ok) throw new Error('save failed');
    const saved = await res.json();
    const idx = properties.findIndex(x => x.id === saved.id);
    if (idx !== -1) properties[idx] = saved;
    currentProperty = saved;
    editMode = false;
    renderModal();
    buildFilters();
    buildStatusFilters();
    doFilter();
    toast('✅ تم حفظ التعديلات');
  } catch (e) {
    toast('❌ خطأ في الحفظ');
  }
}

// ── Availability Switch (shared) ─────────────────

function renderStatusSeg(current, prefix, extra = '') {
  let html = `<div class="seg"${extra}>`;
  for (const st of AVAILABILITY_STATUSES) {
    const sel = st === current ? ' active' : '';
    html += `<button type="button" class="seg-btn${sel}" data-status="${st}" onclick="${prefix}(${qattr(st)})">${st}</button>`;
  }
  return html + '</div>';
}

function toggleSeg(parentSel, st) {
  document.querySelectorAll(`${parentSel} .seg-btn`).forEach(b => b.classList.toggle('active', b.dataset.status === st));
}

function renderQuickStatus(p) {
  return `
    <div class="info-item" style="grid-column:1/-1">
      <div class="info-label">الحالة — تبديل سريع</div>
      ${renderStatusSeg(p.status, 'quickStatus', '')}
    </div>`;
}

async function quickStatus(st) {
  const p = currentProperty;
  if (!p) return;
  const prev = p.status;
  p.status = st;
  toggleSeg('#modalBody', st);
  try {
    const res = await fetch(`/api/properties/${encodeURIComponent(p.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: st }),
    });
    if (res.status === 401) { window.location.href = '/login'; return; }
    if (!res.ok) throw new Error('fail');
    const saved = await res.json();
    const idx = properties.findIndex(x => x.id === saved.id);
    if (idx !== -1) properties[idx] = saved;
    currentProperty = saved;
    buildFilters();
    buildStatusFilters();
    doFilter();
    toast(`✅ تم تحديث الحالة إلى ${st}`);
  } catch (e) {
    p.status = prev;
    renderModal();
    toast('❌ خطأ في تحديث الحالة');
  }
}

// ── Visibility Toggle ─────────────────────────────

async function toggleVisibility(id) {
  const prop = properties.find(p => p.id === id);
  if (!prop) return;

  prop.visibility = prop.visibility === 'private' ? 'public' : 'private';

  try {
    const res = await fetch(`/api/properties/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visibility: prop.visibility }),
    });
    if (res.status === 401) { window.location.href = '/login'; return; }
    if (!res.ok) throw new Error('save failed');
    currentProperty = prop;
    renderModal();
    toast(prop.visibility === 'private' ? '🔒 تم تغيير إلى خاص' : '🌐 تم تغيير إلى عام');
  } catch (e) {
    prop.visibility = prop.visibility === 'private' ? 'public' : 'private';
    toast('❌ خطأ في الحفظ');
  }
}

// ── Folder Picker (manual photo assignment) ─────────

async function openFolderPicker() {
  _pickerContext = 'property';
  const picker = document.getElementById('folderPicker');
  const body = document.getElementById('folderPickerBody');
  body.innerHTML = '<div class="loading">جاري تحميل المجلدات...</div>';
  picker.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
  try {
    const res = await fetch('/api/folders');
    if (res.status === 401) { window.location.href = '/login'; return; }
    const folders = await res.json();
    renderFolderPicker(folders);
  } catch (e) {
    body.innerHTML = '<div class="no-photos-placeholder">تعذر تحميل المجلدات</div>';
  }
}

async function openAddFolderPicker() {
  _pickerContext = 'add';
  const picker = document.getElementById('folderPicker');
  const body = document.getElementById('folderPickerBody');
  body.innerHTML = '<div class="loading">جاري تحميل المجلدات...</div>';
  picker.classList.remove('hidden');
  try {
    const res = await fetch('/api/folders');
    if (res.status === 401) { window.location.href = '/login'; return; }
    const folders = await res.json();
    renderFolderPicker(folders);
  } catch (e) {
    body.innerHTML = '<div class="no-photos-placeholder">تعذر تحميل المجلدات</div>';
  }
}

function closeFolderPicker() {
  document.getElementById('folderPicker').classList.add('hidden');
  if (_pickerContext === 'add' || !currentProperty) document.body.style.overflow = '';
}

function renderFolderPicker(folders) {
  const body = document.getElementById('folderPickerBody');
  const isAdd = _pickerContext === 'add';
  const currentId = isAdd ? '__new__' : (currentProperty ? currentProperty.id : '');

  const ordered = [...folders].sort((a, b) => {
    const aH = a.claimedBy === currentId ? 0 : (a.claimedBy ? 2 : 1);
    const bH = b.claimedBy === currentId ? 0 : (b.claimedBy ? 2 : 1);
    return aH - bH || b.photoCount - a.photoCount;
  });
  _foldersCache = ordered;

  let html = `<h3 class="edit-heading">${isAdd ? '📁 اختر مجلد صور للعقار الجديد' : '📁 إسناد مجلد صور'}</h3>`;
  if (isAdd && addPropertyFolder) {
    html += `<div class="folder-picked">✓ المحدد: ${esc(folderName(addPropertyFolder))}</div>`;
  }
  html += '<div class="folder-search"><input id="folderSearch" type="search" placeholder="🔍 ابحث عن مجلد..." autocomplete="off"></div>';
  html += '<div class="folder-list" id="folderList">';
  html += ordered.map((f, i) => {
    const isOwn = f.claimedBy === currentId;
    const isTaken = f.claimedBy && !isOwn;
    const st = isOwn ? 'تفعيل' : (f.claimedBy ? `يُستخدم بواسطة ${esc(f.claimedBy)}` : `${f.photoCount} صورة`);
    return `
      <div class="folder-item ${isOwn ? 'active' : ''} ${isTaken ? 'taken' : ''}" onclick="assignFolder(${i}, ${f.photoCount})">
        <div class="folder-item-name">${esc(f.name)}</div>
        <div class="folder-item-meta">${isOwn ? '✓ الحالي' : (isTaken ? `⚠ ${esc(st)}` : esc(st))}</div>
      </div>`;
  }).join('');
  html += '</div>';
  body.innerHTML = html;

  const search = document.getElementById('folderSearch');
  search.addEventListener('input', () => {
    const q = search.value.trim().toLowerCase();
    document.getElementById('folderList').querySelectorAll('.folder-item').forEach(el => {
      const name = (el.querySelector('.folder-item-name') || {}).textContent || '';
      el.style.display = name.toLowerCase().includes(q) ? '' : 'none';
    });
  });
}

async function assignFolder(index, photoCount) {
  const folders = await fetchFoldersCache();
  const f = folders[index];
  if (!f) return;

  if (_pickerContext === 'add') {
    if (f.claimedBy) {
      toast(`⚠ هذا المجلد مستخدم بواسطة ${f.claimedBy} — سيُنقل إلى العقار الجديد`);
    }
    addPropertyFolder = f.path;
    closeFolderPicker();
    const field = document.getElementById('addPhotosDir');
    if (field) field.value = f.name;
    toast(`📁 تم اختيار المجلد: ${f.name}`);
    return;
  }

  const currentId = currentProperty ? currentProperty.id : '';
  if (f.claimedBy && f.claimedBy !== currentId) {
    if (!confirm(`هذا المجلد يستخدم حاليًا بواسطة العقار ${f.claimedBy}.\n\nهل تريد نقله إلى ${currentId}؟`)) return;
  }
  try {
    const res = await fetch(`/api/properties/${encodeURIComponent(currentId)}/photos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ photosDir: f.path }),
    });
    if (res.status === 401) { window.location.href = '/login'; return; }
    if (res.status === 400) {
      const err = await res.json();
      toast(`❌ ${err.error || 'تعذر الإسناد'}`);
      return;
    }
    if (!res.ok) throw new Error('assign failed');
    const saved = await res.json();
    _foldersCache = null;
    const idx = properties.findIndex(x => x.id === saved.id);
    if (idx !== -1) properties[idx] = saved;
    currentProperty = saved;
    toast(`✅ تم إسناد ${photoCount} صورة`);
    closeFolderPicker();
    currentPhotos = [];
    try {
      const lp = await fetch(`/api/photos/${encodeURIComponent(currentId)}`);
      if (lp.status !== 401) currentPhotos = await lp.json();
    } catch (_) {}
    currentPhotoIndex = 0;
    closeModal();
    openProperty(saved.id);
    doFilter();
  } catch (e) {
    toast('❌ خطأ في الإسناد');
  }
}

async function fetchFoldersCache() {
  if (!_foldersCache) {
    const res = await fetch('/api/folders');
    if (res.status === 401) { window.location.href = '/login'; return []; }
    _foldersCache = await res.json();
  }
  return _foldersCache;
}

// ── Unmatch (permanent photo-folder exclusion) ────

async function unmatchProperty() {
  const p = currentProperty;
  if (!p) return;
  if (!confirm(`سيتم فك الارتباط بين ${p.id} ومجلد الصور نهائيًا.\n\nلن يُطابق تلقائيًا مع أي مجلد عند إعادة الاستيراد.\nيمكنك إسناد مجلد يدويًا في أي وقت لاحقًا.\n\nهل تريد المتابعة؟`)) return;
  try {
    const res = await fetch(`/api/properties/${encodeURIComponent(p.id)}/unmatch`, { method: 'POST' });
    if (res.status === 401) { window.location.href = '/login'; return; }
    if (!res.ok) throw new Error('unmatch failed');
    const saved = await res.json();
    const idx = properties.findIndex(x => x.id === saved.id);
    if (idx !== -1) properties[idx] = saved;
    currentProperty = saved;
    currentPhotos = [];
    currentProperty.photoStamp = null;
    renderModal();
    doFilter();
    toast('🚫 تم فك الارتباط نهائيًا');
  } catch (e) {
    toast('❌ فشل فك الارتباط');
  }
}

// ── Trash (soft delete + restore) ─────────────────

function openDeleteProperty(id) {
  const p = properties.find(x => x.id === id);
  if (!p) return;
  const body = document.getElementById('deleteModalBody');
  body.innerHTML = `
    <div class="modal-header">
      <div>
        <div class="modal-title">🗑 حذف العقار — ${esc(p.id)}</div>
        <div class="modal-subtitle">${esc(p.propertyName || p.owner || p.type || '')}</div>
      </div>
    </div>
    <div style="display:flex;flex-direction:column;gap:10px;padding:0 24px 24px">
      <p style="color:var(--text2);font-size:.9rem;line-height:1.6">في كلتا الحالتين يمكنك الاستعادة من سلة المحذوفات خلال 30 يومًا.</p>
      <button class="btn btn-danger" onclick="deleteProperty(${qattr(p.id)}, 'front')">🗑 حذف من القائمة فقط — سيعود ببياناته في آخر استيراد</button>
      <button class="btn btn-danger" onclick="deleteProperty(${qattr(p.id)}, 'db')">🚫 حذف نهائي (وإخفاؤه من Excel دائمًا)</button>
      <button class="btn btn-edit" onclick="closeDeleteModal()">✕ إلغاء</button>
    </div>`;
  document.getElementById('deleteModal').classList.remove('hidden');
}

function closeDeleteModal() {
  document.getElementById('deleteModal').classList.add('hidden');
}

async function deleteProperty(id, mode) {
  if (_busy) return;
  _busy = true;
  try {
    const res = await fetch(`/api/properties/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode }),
    });
    if (res.status === 401) { window.location.href = '/login'; return; }
    if (!res.ok) throw new Error('delete failed');
    const idx = properties.findIndex(x => x.id === id);
    if (idx !== -1) properties.splice(idx, 1);
    closeDeleteModal();
    closeModal();
    buildFilters();
    buildStatusFilters();
    doFilter();
    toast(mode === 'db' ? '🗑 حُذف نهائيًا (يمكن استعادته من السلة)' : '🗑 حُذف من القائمة');
  } catch (e) {
    toast('❌ فشل الحذف');
  } finally {
    _busy = false;
  }
}

async function openTrash() {
  const body = document.getElementById('deleteModalBody');
  const header = '<div class="modal-header"><div><div class="modal-title">🗑 سلة المحذوفات</div><div class="modal-subtitle" id="trashCount"></div></div></div>';
  body.innerHTML = header + '<div class="loading">جارٍ تحميل السلة...</div>';
  document.getElementById('deleteModal').classList.remove('hidden');
  try {
    const res = await fetch('/api/trash');
    if (res.status === 401) { window.location.href = '/login'; return; }
    const list = await res.json();
    const countEl = document.getElementById('trashCount');
    if (countEl) countEl.textContent = `${list.length} عنصر — يُحذف نهائيًا بعد 30 يومًا`;
    if (!list.length) {
      body.innerHTML = header + '<div class="no-photos-placeholder">السلة فارغة</div>';
      return;
    }
    body.innerHTML = header + '<div class="folder-list">' +
      list.map(item => `
        <div class="folder-item" style="cursor:default">
          <div>
            <div class="folder-item-name">${esc(item.title || item.id)}</div>
            <div class="folder-item-meta">#${esc(item.id)} · ${esc(item.mode)} · متبقي ${item.daysLeft} يوم · ${esc(String(item.deletedAt).slice(0, 10))}</div>
          </div>
          <button class="btn btn-edit" style="white-space:nowrap" onclick="restoreFromTrash(${qattr(item.id)})">↩ استعادة</button>
        </div>`).join('') + '</div>';
  } catch (e) {
    body.innerHTML = header + '<div class="no-photos-placeholder">تعذر تحميل السلة</div>';
  }
}

async function restoreFromTrash(id) {
  try {
    const res = await fetch(`/api/trash/${encodeURIComponent(id)}/restore`, { method: 'POST' });
    if (res.status === 401) { window.location.href = '/login'; return; }
    if (!res.ok) throw new Error('restore failed');
    await refreshDataAndRender();
    await openTrash();
    toast('↩ تمت الاستعادة');
  } catch (e) {
    toast('❌ فشل الاستعادة');
  }
}

async function refreshDataAndRender() {
  try {
    const res = await fetch('/api/properties');
    if (res.status === 401) return;
    if (!res.ok) return;
    applyServerData(await res.json());
  } catch (_) {}
}

// ── Add Property (manual new listing) ──────────────

function addField(label, name, value, opts = {}) {
  const type = opts.type || 'text';
  const rows = opts.rows ? ` rows="${opts.rows}"` : '';
  const full = opts.full ? ' style="grid-column:1/-1"' : '';
  const ph = opts.placeholder ? ` placeholder="${escAttr(opts.placeholder)}"` : '';
  const fieldType = type === 'textarea' ? '' : ' type="text"';
  const control = type === 'textarea'
    ? `<textarea name="${name}"${rows}${ph}>${esc(value || '')}</textarea>`
    : `<input name="${name}"${fieldType}${ph} value="${escAttr(value || '')}">`;
  return `
    <label class="edit-field"${full}>
      <span class="edit-label">${label}</span>
      ${control}
    </label>`;
}

function renderAddPhotoDrop() {
  return `
    <div style="grid-column:1/-1">
      <input type="file" id="addPhotoInput" accept="image/*" multiple style="display:none" onchange="onAddPhotoChange(this.files)">
      <div class="add-photo-drop${addPropertyFiles && addPropertyFiles.length ? ' has-files' : ''}" onclick="document.getElementById('addPhotoInput').click()">
        ${addPropertyFiles && addPropertyFiles.length
          ? `🖼️ ${addPropertyFiles.length} ${addPropertyFiles.length === 1 ? 'صورة' : 'صور'} جاهزة للرفع — اضغط للإضافة أو التغيير`
          : '🖼️ اضغط لإضافة صور للعقار (اختياري)'}
      </div>
    </div>`;
}

function onAddPhotoChange(files) {
  addPropertyFiles = files && files.length ? Array.from(files) : null;
  const wrap = document.querySelector('#addModalBody .add-photo-drop');
  if (!wrap) return;
  const n = addPropertyFiles ? addPropertyFiles.length : 0;
  wrap.classList.toggle('has-files', n > 0);
  wrap.textContent = n > 0
    ? `🖼️ ${n} ${n === 1 ? 'صورة' : 'صور'} جاهزة للرفع — اضغط للإضافة أو التغيير`
    : '🖼️ اضغط لإضافة صور للعقار (اختياري)';
}

function openAddProperty() {
  addPropertyFolder = null;
  addPropertyFiles = null;
  addFormStatus = 'متوفر';
  const modal = document.getElementById('addModal');
  const body = document.getElementById('addModalBody');
  body.innerHTML = `
    <div class="modal-header">
      <div>
        <div class="modal-title">＋ إضافة عقار جديد</div>
        <div class="modal-subtitle">يُحفظ تلقائيًا ويبقى بعد إعادة الاستيراد اليومي</div>
      </div>
    </div>
    <div class="edit-form" style="display:grid;grid-template-columns:1fr 1fr;gap:12px;max-height:60vh;overflow:auto">
      ${addField('النوع *', 'type', '', { placeholder: 'منزل / أرض / فيلا / شقة ...' })}
      ${addField('المالك *', 'owner', '', { placeholder: 'اسم المالك' })}
      <label class="edit-field">
        <span class="edit-label">الحالة</span>
        ${renderStatusSeg(addFormStatus, 'setAddStatus')}
      </label>
      ${addField('المساحة (م²)', 'area', '')}
      ${addField('الموقع', 'location', '')}
      ${addField('الهاتف', 'phone', '')}
      ${addField('السعر (دج)', 'priceNum', '')}
      ${addField('البائع', 'seller', 'مع المالك', { full: true })}
      <label class="edit-field" style="grid-column:1/-1">
        <span class="edit-label">📁 مجلد الصور (اختياري)</span>
        <div style="display:flex;gap:8px;align-items:center">
          <input name="photosDir" id="addPhotosDir" readonly placeholder="اختر مجلدًا لإسناد صوره للعقار الجديد">
          <button type="button" class="btn btn-primary" style="white-space:nowrap" onclick="openAddFolderPicker()">اختر مجلد</button>
        </div>
      </label>
      ${renderAddPhotoDrop()}
      ${addField('الملاحظات', 'notes', '', { type: 'textarea', rows: 3, full: true })}
    </div>
    <div class="edit-actions">
      <button class="btn btn-primary" id="addSubmitBtn" onclick="submitAddProperty()">💾 إضافة العقار</button>
      <button class="btn btn-edit" onclick="closeAddProperty()">✕ إلغاء</button>
    </div>`;
  modal.classList.remove('hidden');
}

function setAddStatus(st) {
  addFormStatus = st;
  toggleSeg('#addModalBody', st);
}

function closeAddProperty() {
  document.getElementById('addModal').classList.add('hidden');
  addPropertyFolder = null;
  addPropertyFiles = null;
}

async function submitAddProperty() {
  if (_busy) return;
  const form = document.querySelector('#addModal .edit-form');
  const data = {};
  form.querySelectorAll('[name]').forEach(el => {
    const key = el.getAttribute('name');
    let v = el.value.trim();
    if (key === 'area' || key === 'priceNum') {
      v = v === '' ? null : Number(v);
      if (v !== null && isNaN(v)) v = null;
    }
    data[key] = v;
  });
  if (!data.type || !data.owner) {
    toast('❌ النوع واسم المالك إلزاميان');
    return;
  }
  if (addPropertyFolder) data.photosDir = addPropertyFolder;
  data.status = addFormStatus || data.status || 'متوفر';

  _busy = true;
  const btn = document.getElementById('addSubmitBtn');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ جارٍ الإضافة...'; }
  try {
    const res = await fetch('/api/properties', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (res.status === 401) { window.location.href = '/login'; return; }
    if (!res.ok) throw new Error('create failed');
    const created = await res.json();
    properties.push(created);

    if (addPropertyFiles && addPropertyFiles.length) {
      toast('⏳ جارٍ رفع الصور...');
      try {
        const fd = new FormData();
        addPropertyFiles.forEach(f => fd.append('photos', f, f.name));
        const upRes = await fetch(`/api/properties/${encodeURIComponent(created.id)}/photos/upload`, { method: 'POST', body: fd });
        if (upRes.status === 401) { window.location.href = '/login'; return; }
        if (upRes.ok) {
          const up = await upRes.json();
          if (up.photosDir) created.photosDir = up.photosDir;
        }
      } catch (e) { /* photos are optional */ }
    }

    closeAddProperty();
    buildFilters();
    buildStatusFilters();
    doFilter();
    openProperty(created.id);
    toast(`✅ تمت إضافة العقار ${created.id}${addPropertyFiles && addPropertyFiles.length ? ' مع صوره' : ''}`);
  } catch (e) {
    toast('❌ خطأ في إضافة العقار');
  } finally {
    _busy = false;
    if (btn) { btn.disabled = false; btn.textContent = '💾 إضافة العقار'; }
  }
}

// ── Photo Upload ──────────────────────────────────

async function uploadPhotos(files) {
  const status = document.getElementById('uploadStatus');
  const id = currentProperty ? currentProperty.id : null;
  if (!id || !files || files.length === 0) return;
  const picked = Array.from(files);
  if (status) status.textContent = `جارٍ الرفع (${picked.length})…`;
  try {
    const fd = new FormData();
    picked.forEach(f => fd.append('photos', f, f.name));
    const res = await fetch(`/api/properties/${encodeURIComponent(id)}/photos/upload`, { method: 'POST', body: fd });
    if (res.status === 401) { window.location.href = '/login'; return; }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (status) { status.textContent = 'فشل الرفع'; status.style.color = 'var(--error)'; }
      return;
    }
    try {
      const r = await fetch(`/api/photos/${encodeURIComponent(id)}`);
      if (r.status !== 401) currentPhotos = await r.json();
    } catch (_) {}
    if (currentProperty) currentProperty.photoStamp = Date.now();
    if (status) {
      status.textContent = (data.uploaded || []).length
        ? `رفع ${data.uploaded.length} صور بنجاح`
        : 'لا صور جديدة (تنسيق غير مدعوم)';
      status.style.color = 'var(--green)';
    }
    renderModal();
    doFilter();
  } catch (e) {
    if (status) { status.textContent = 'خطأ في الرفع'; status.style.color = 'var(--error)'; }
  }
}

// ── Share (WhatsApp links + public share URLs) ────

function describe(p, url) {
  const lines = [];
  lines.push(p.propertyName || p.owner || p.type || p.id);
  if (p.type) lines.push(`النوع: ${p.type}`);
  if (p.area) lines.push(`المساحة: ${p.area} م²`);
  const price = formatPrice(p);
  if (price) lines.push(`السعر: ${price}`);
  if (p.location) lines.push(`الموقع: ${p.location}`);
  if (p.phone) lines.push(`الاتصال: ${p.phone}`);
  if (url) lines.push(url);
  return lines.join('\n');
}

// Share text WITHOUT owner name or phone number
function describeForShare(p) {
  const lines = [];
  lines.push(p.propertyName || p.type || p.id);
  if (p.type) lines.push(`النوع: ${p.type}`);
  if (p.area) lines.push(`المساحة: ${p.area} م²`);
  const price = formatPrice(p);
  if (price) lines.push(`السعر: ${price}`);
  if (p.location) lines.push(`الموقع: ${p.location}`);
  return lines.join('\n');
}

async function shareUrlOf(id) {
  try {
    const r = await fetch(`/api/share/${encodeURIComponent(id)}`, { method: 'POST' });
    if (!r.ok) return '';
    const d = await r.json();
    if (GALLERY_BASE) return `${GALLERY_BASE}/share/${d.token}`;
    return d.url;
  } catch (_) { return ''; }
}

async function photosOf(p) {
  try {
    const r = await fetch(`/api/photos/${encodeURIComponent(p.id)}`);
    if (!r.ok) return null;
    const d = await r.json();
    return Array.isArray(d) ? d : null;
  } catch (_) { return null; }
}

async function sharePhotos(event, id) {
  if (event) event.stopPropagation();
  closeShareMenu();
  const p = properties.find(x => x.id === id);
  if (!p) return;

  toast('⏳ تجهيز الصور…');
  const got = await collectPhotoFiles(p);
  if (!got) { toast('📂 لا توجد صور لهذا العقار'); return; }
  if (!got.files.length) { toast('📄 تعذّر تحميل الصور — تحقق من الاتصال'); return; }
  const files = got.files;
  const text = describeForShare(p);

  // Try OS share dialog with files first
  if (filesShareable(files)) {
    try {
      await navigator.share({
        title: `عقار ${p.id}`,
        text,
        files
      });
      toast(`✅ تمت مشاركة ${files.length} صورة`);
      return;
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      console.warn('Share with files failed, trying share dialog without files:', e);
    }
  }

  // If sharing with files is not supported or failed:
  // Open the native Windows / OS share dialog with the text & title so the user picks WhatsApp/Telegram
  if (navigator.share) {
    try {
      await navigator.share({
        title: `عقار ${p.id}`,
        text
      });
      toast('✅ فُتحت نافذة المشاركة');
      return;
    } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
  }

  // If navigator.share is completely unavailable (e.g. non-secure http):
  copyText(text);
  window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank');
  toast('📋 نُسخ تفاصيل العقار وفُتح واتساب');
}

// True when the browser supports Web Share API with files.
function filesShareable(files) {
  if (!navigator.share) return false;
  if (typeof navigator.canShare === 'function') {
    try {
      return navigator.canShare({ files });
    } catch (_) {
      return false;
    }
  }
  return false;
}

// Download the property photos as File objects for the OS share sheet.
// Uses the ORIGINAL files (never the compressed variants) so the recipient
// receives the untouched photos. Returns:
//   null                    → the property has no photos at all
//   { files, failed, count } → files = attachable photos (may be empty if the
//                              server fetch failed for every one)
async function collectPhotoFiles(p, MAX_COUNT = 10, MAX_TOTAL = 60 * 1024 * 1024) {
  const photos = await photosOf(p);
  if (!photos || !photos.length) return null;
  const files = [];
  let total = 0, failed = 0;
  const EXTS = {
    'image/jpeg': 'jpg', 'image/jpg': 'jpg',
    'image/png': 'png', 'image/webp': 'webp',
    'image/heic': 'heic', 'image/heif': 'heif',
  };
  for (const f of photos) {
    if (files.length >= MAX_COUNT) break;
    try {
      const rel = String(f).split('/').map(encodeURIComponent).join('/');
      const resp = await fetch(`/api/original/${encodeURIComponent(p.id)}/${rel}`);
      if (!resp.ok) { failed++; continue; }
      const blob = await resp.blob();
      if (!blob.size || total + blob.size > MAX_TOTAL) { failed++; continue; }
      const mime = blob.type || 'image/jpeg';
      const ext = EXTS[String(mime).toLowerCase()] || 'jpg';
      const base = String(f).split('/').pop() || 'photo';
      const stem = String(base).replace(/\.[^.]+$/, '') || 'photo';
      files.push(new File([blob], `${p.id}_${stem}.${ext}`, { type: mime }));
      total += blob.size;
    } catch (_) { failed++; }
  }
  return { files, failed, count: photos.length };
}

async function shareProperty(event, id) {
  if (event) event.stopPropagation();
  const p = properties.find(x => x.id === id);
  if (!p) return;
  closeShareMenu();

  const x = event ? event.clientX : Math.round(window.innerWidth / 2);
  const y = event ? event.clientY : Math.round(window.innerHeight / 2);

  const menu = document.createElement('div');
  menu.className = 'share-menu';
  menu.innerHTML = `
    <div class="share-menu-title">🔗 مشاركة العقار</div>
    <div class="share-menu-subtitle">${esc(p.id)} — ${esc(p.propertyName || p.owner || p.type || '')}</div>
    <button class="share-menu-item share-menu-primary" id="smSharePhotos" style="margin-bottom:4px">
      <span class="share-menu-ico">📸</span><span><b>مشاركة جميع الصور</b><small>يفتح قائمة المشاركة: واتساب، تيليجرام، أو أي تطبيق</small></span>
    </button>
    <button class="share-menu-item" id="smShare">
      <span class="share-menu-ico">📤</span><span><b>مشاركة رابط الصور</b><small>يفتح صورًا كاملة بدون كلمة مرور</small></span>
    </button>
    <button class="share-menu-item" id="smCopy">
      <span class="share-menu-ico">📋</span><span><b>نسخ الرابط</b></span>
    </button>
    <input class="link-url" id="smUrl" readonly>
    <div class="share-menu-hint">الصور تُرسل كملفات مباشرة على الهاتف (يتطلب: عام + صور)</div>`;
  menu.style.left = Math.max(8, Math.min(x, window.innerWidth - 290)) + 'px';
  menu.style.top = Math.max(8, Math.min(y, window.innerHeight - 340)) + 'px';
  document.body.appendChild(menu);
  _shareMenu = menu;

  const url = await shareUrlOf(id);
  const urlEl = menu.querySelector('#smUrl');
  if (urlEl) urlEl.value = url;
  const text = describe(p, url);

  menu.querySelector('#smSharePhotos').addEventListener('click', () => sharePhotos(null, p.id));
  menu.querySelector('#smShare').addEventListener('click', async () => {
    if (navigator.share) {
      try {
        await navigator.share({ title: 'عقار TerraFlow', text, url: url || undefined });
      } catch (_) {}
    } else {
      copyText(text);
    }
  });
  menu.querySelector('#smCopy').addEventListener('click', () => copyText(url));

  menu.addEventListener('click', e => e.stopPropagation());
  setTimeout(() => {
    document.addEventListener('click', dismissShareMenu);
  }, 0);
}

function dismissShareMenu() {
  closeShareMenu();
  document.removeEventListener('click', dismissShareMenu);
}

function closeShareMenu() {
  if (_shareMenu) {
    _shareMenu.remove();
    _shareMenu = null;
  }
}

function copyText(text) {
  if (!text) { toast('⚠️ لا يوجد رابط — اجعل العقار عامًا'); return; }
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text).then(() => toast('📋 تم النسخ'), () => fallbackCopy(text));
  } else {
    fallbackCopy(text);
  }
}

function fallbackCopy(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); toast('📋 تم النسخ'); } catch (e) {}
  ta.remove();
}

// ── Multi-select (send several properties) ────────

function toggleSelectMode() {
  selectMode = !selectMode;
  const btn = document.getElementById('selectBtn');
  const label = document.getElementById('selectBtnLabel');
  if (btn) btn.classList.toggle('active', selectMode);
  if (label) label.textContent = selectMode ? 'إلغاء التحديد' : 'تحديد';
  renderGallery();
}

function toggleSelect(el, id) {
  if (selected.has(id)) selected.delete(id);
  else selected.add(id);
  const card = el ? el.closest('.property-card') : null;
  if (card) card.classList.toggle('sel', selected.has(id));
  updateSelBar();
}

function updateSelBar() {
  const bar = document.getElementById('selBar');
  const count = document.getElementById('selCount');
  if (!bar) return;
  if (selectMode && selected.size) {
    bar.classList.remove('hidden');
    if (count) count.textContent = selected.size;
  } else {
    bar.classList.add('hidden');
  }
}

async function waSelected() {
  const lines = [];
  const files = [];
  for (const id of selected) {
    const p = properties.find(x => x.id === id);
    if (!p) continue;
    lines.push(describeForShare(p) + '\n');
    const got = await collectPhotoFiles(p);
    if (got && got.files) files.push(...got.files);
    if (files.length >= 30) break;
  }
  if (!files.length) { toast('📂 لا توجد صور في المحدد'); return; }
  const text = lines.join('\n');
  if (filesShareable(files)) {
    try {
      await navigator.share({
        title: 'عقارات TerraFlow',
        text,
        files
      });
      toast(`✅ تمت مشاركة ${files.length} صورة`);
      return;
    } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
  }
  if (navigator.share) {
    try {
      await navigator.share({
        title: 'عقارات TerraFlow',
        text
      });
      toast('✅ فُتحت نافذة المشاركة');
      return;
    } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
  }
  copyText(text);
  window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank');
}

async function copySelectedLinks() {
  const lines = [];
  for (const id of selected) {
    const p = properties.find(x => x.id === id);
    if (!p) continue;
    const url = await shareUrlOf(id);
    lines.push(`${p.propertyName || p.owner || p.type || id}: ${url}`);
  }
  copyText(lines.join('\n'));
}

// ── Export CSV ────────────────────────────────────

function exportCsv() {
  const cols = ['id', 'النوع', 'الحالة', 'السعر (نصي)', 'السعر (رقمي)', 'المساحة م²', 'الموقع', 'المالك', 'البائع', 'الهاتف', 'الاسم', 'البيان/الوصف', 'الرؤية', 'الفرع'];
  const escCsv = v => {
    const s = v == null ? '' : String(v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  let out = '\uFEFF' + cols.join(',') + '\r\n';
  filtered.forEach(p => {
    out += [p.id, p.type, p.status, p.priceOriginal, p.priceNum, p.area, p.location, p.owner, p.seller, p.phone, p.propertyName, p.notes, p.visibility, branchNames[p.branchId] || p.branchName || '']
      .map(escCsv).join(',') + '\r\n';
  });
  const blob = new Blob([out], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  a.href = URL.createObjectURL(blob);
  a.download = `TerraFlow-${stamp}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast(`📄 تم تصدير ${filtered.length} عقار`);
}

// ── Live Sync (light polling + instant DB-change push) ──
// The server pushes an SSE "db" event the moment properties.json changes (import
// monitor, another tab, a sync peer). On push we re-fetch and re-render right
// away; the 30s poll stays as a failsafe. Re-renders are skipped when the data
// signature is unchanged, so nothing flickers while the DB is idle.

let lastSig = '';

function dataSignature(data) {
  const part = (p) => [
    p.id, p.updatedAt || '', p.status || '', p.visibility || '',
    p.photosDir ? 1 : 0, p.priceNum, p.area, p.cover || '', p.unmatched ? 1 : 0,
  ].join('|');
  return data.map(part).join('\n');
}

function startSync() {
  setInterval(tick, SYNC_MS);
  try {
    const es = new EventSource('/api/events');
    es.addEventListener('db', () => syncNow());
    es.onerror = () => {}; // EventSource auto-reconnects
  } catch (_) {}
}

function applyServerData(data) {
  properties = data;
  data.forEach(p => {
    if (p.branchId && !branchNames[p.branchId]) branchNames[p.branchId] = p.branchName || p.branchId || '';
  });
  if (currentProperty) {
    const fresh = data.find(p => p.id === currentProperty.id);
    if (fresh) currentProperty = fresh;
  }
  const sig = dataSignature(data);
  if (sig === lastSig) return false;
  lastSig = sig;
  buildFilters();
  buildStatusFilters();
  doFilter();
  return true;
}

async function syncNow() {
  try {
    const res = await fetch('/api/properties');
    if (res.status === 401) { window.location.href = '/login'; return; }
    if (!res.ok) return;
    const data = await res.json();
    const changed = applyServerData(data);
    if (changed && currentProperty && !editMode) refreshOpenModal();
  } catch (_) {}
}

async function tick() {
  await syncNow();
}

async function refreshOpenModal() {
  if (!currentProperty) return;
  const id = currentProperty.id;
  try {
    const res = await fetch(`/api/photos/${encodeURIComponent(id)}`);
    if (res.status === 401) return;
    const photos = await res.json();
    if (JSON.stringify(photos) === JSON.stringify(currentPhotos)) return;
    currentPhotos = photos;
    if (currentPhotoIndex >= currentPhotos.length) currentPhotoIndex = 0;
    renderModal();
  } catch (_) {}
}

// ── Keyboard ──────────────────────────────────────

function setupKeyboard() {
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
      e.preventDefault();
      const input = document.getElementById('searchInput');
      if (input) input.focus();
    }
    if (e.key === 'Escape') {
      const add = document.getElementById('addModal');
      const picker = document.getElementById('folderPicker');
      const del = document.getElementById('deleteModal');
      if (add && !add.classList.contains('hidden')) { closeAddProperty(); return; }
      if (picker && !picker.classList.contains('hidden')) { closeFolderPicker(); return; }
      if (del && !del.classList.contains('hidden')) { closeDeleteModal(); return; }
      closeShareMenu();
      closeModal();
    }
    if (currentProperty && currentPhotos.length > 1) {
      if (e.key === 'ArrowLeft') nextPhoto();
      if (e.key === 'ArrowRight') prevPhoto();
    }
  });
}

// ── Helpers ───────────────────────────────────────

function formatPrice(p) {
  if (p.priceOriginal && String(p.priceOriginal).trim()) {
    return String(p.priceOriginal).trim() + (p.priceType === 'per_m2' ? ' /م²' : '');
  }
  if (p.priceNum != null && !isNaN(Number(p.priceNum))) {
    return Number(p.priceNum).toLocaleString('ar-DZ') + ' دج';
  }
  return '';
}

function folderName(path) {
  return String(path).replace(/[\\/]+$/, '').split(/[\\/]/).pop();
}

function esc(s) {
  if (s == null) return '';
  const d = document.createElement('div');
  d.textContent = String(s);
  return d.innerHTML;
}

function toast(msg) {
  let el = document.querySelector('.toast');
  if (!el) {
    el = document.createElement('div');
    el.className = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 2500);
}

// ── Start ─────────────────────────────────────────

document.addEventListener('DOMContentLoaded', init);