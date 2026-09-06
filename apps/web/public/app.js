// TerraFlow Gallery — Frontend Logic

let properties = [];
let branches = [];
let branchNames = {};
let filtered = [];
let activeType = 'all';
let activeBranch = 'all';
let searchQuery = '';
let currentProperty = null;
let currentPhotoIndex = 0;
let currentPhotos = [];
let editMode = false;
let searchDebounce = null;
let addPropertyFolder = null;   // folder chosen for a NEW property (null = none)
let addPropertyFiles = null;    // photos picked for a NEW property (null = none)
let addFormStatus = 'متوفر';     // availability chosen in the add-property form
let activeStatus = 'all';
let _pickerContext = 'property'; // 'property' → assign to currentProperty; 'add' → pick for new property
let _busy = false;              // guards against double-submits

const AVAILABILITY_STATUSES = ['متوفر', 'محجوز', 'مباع', 'للإيجار', 'مؤرشف'];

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
    buildBranchFilters();
    buildStatusFilters();
    renderGallery();
    setupSearch();
    setupKeyboard();
  } catch (e) {
    document.getElementById('gallery').innerHTML =
      '<div class="no-results"><span class="emoji">⚠️</span>لا يمكن تحميل البيانات</div>';
  }
}

async function loadBranches() {
  branchNames = {};
  try {
    const res = await fetch('/api/branches');
    if (res.ok) {
      branches = await res.json();
      branches.forEach(b => { branchNames[b.id] = b.name; });
    }
  } catch (_) {}
  // Fill from properties as a fallback
  properties.forEach(p => {
    if (p.branchId && !branchNames[p.branchId]) branchNames[p.branchId] = p.branchName || p.branchId;
  });
}

// ── Branch Filters ────────────────────────────────

function buildBranchFilters() {
  const ids = [...new Set(properties.map(p => p.branchId).filter(Boolean))];
  const nav = document.getElementById('branchFilters');

  if (ids.length <= 1) { nav.style.display = 'none'; return; }
  nav.style.display = '';

  let html = `<button class="filter-btn branch-btn active" data-branch="all" onclick="setBranch('all')">الكل <span class="filter-count">${properties.length}</span></button>`;
  ids.forEach(bid => {
    const name = branchNames[bid] || bid;
    const count = properties.filter(p => p.branchId === bid).length;
    html += `<button class="filter-btn branch-btn" data-branch="${esc(bid)}" onclick="setBranch('${esc(bid)}')">${esc(name)} <span class="filter-count">${count}</span></button>`;
  });
  nav.innerHTML = html;
}

function setBranch(branchId) {
  activeBranch = branchId;
  document.querySelectorAll('.branch-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.branch === branchId);
  });
  if (branchId !== 'all') activeType = 'all'; // branch change resets type to match both bars
  document.querySelectorAll('#typeFilters .filter-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.type === activeType);
  });
  doFilter();
}

// ── Status Filters ──────────────────────────────

function buildStatusFilters() {
  const counts = {};
  properties.forEach(p => { counts[p.status] = (counts[p.status] || 0) + 1; });
  const nav = document.getElementById('statusFilters');
  const known = AVAILABILITY_STATUSES.concat(Object.keys(counts).filter(s => !AVAILABILITY_STATUSES.includes(s)));

  let html = `<button class="filter-btn ${activeStatus === 'all' ? 'active' : ''}" data-status="all" onclick="setStatus('all')">الكل <span class="filter-count">${properties.length}</span></button>`;
  known.forEach(s => {
    if (!counts[s]) return;
    html += `<button class="filter-btn ${activeStatus === s ? 'active' : ''}" data-status="${escAttr(s)}" onclick="setStatus('${escAttr(s)}')">${esc(s)} <span class="filter-count">${counts[s]}</span></button>`;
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

// ── Type Filters ──────────────────────────────────

function buildFilters() {
  const types = {};
  properties.forEach(p => { types[p.type] = (types[p.type] || 0) + 1; });

  const nav = document.getElementById('typeFilters');
  const sorted = Object.entries(types).sort((a, b) => b[1] - a[1]);

  let html = `<button class="filter-btn active" data-type="all" onclick="setType('all')">الكل <span class="filter-count">${properties.length}</span></button>`;
  sorted.forEach(([type, count]) => {
    html += `<button class="filter-btn" data-type="${esc(type)}" onclick="setType('${esc(type)}')">${esc(type)} <span class="filter-count">${count}</span></button>`;
  });
  nav.innerHTML = html;
}

function setType(type) {
  activeType = type;
  document.querySelectorAll('.filter-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.type === type);
  });
  doFilter();
}

// ── Search ────────────────────────────────────────

function setupSearch() {
  const input = document.getElementById('searchInput');
  input.addEventListener('input', () => {
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => {
      searchQuery = input.value.trim();
      doFilter();
    }, 180);
  });
}

function doFilter() {
  const q = searchQuery.toLowerCase();
  filtered = properties.filter(p => {
    if (activeBranch !== 'all' && p.branchId !== activeBranch) return false;
    if (activeType !== 'all' && p.type !== activeType) return false;
    if (activeStatus !== 'all' && p.status !== activeStatus) return false;
    if (!q) return true;
    const fields = [p.id, p.type, p.status, p.location, p.owner, p.seller, p.priceOriginal, p.notes, p.description, String(p.area || '')];
    return fields.some(f => f && f.toLowerCase().includes(q));
  });
  renderGallery();
}

// ── Gallery Rendering ─────────────────────────────

function renderGallery() {
  const gallery = document.getElementById('gallery');
  document.getElementById('stats').textContent = `${filtered.length} من ${properties.length} عقار`;

  if (filtered.length === 0) {
    gallery.innerHTML = '<div class="no-results"><span class="emoji">🔍</span>لا توجد نتائج مطابقة</div>';
    return;
  }

  gallery.innerHTML = filtered.map(p => {
    const hasPhotos = p.photosDir;
    const imgSrc = hasPhotos ? `/api/photo/${encodeURIComponent(p.id)}` : '';
    return `
      <div class="property-card" onclick="openProperty('${esc(p.id)}')">
        <div class="card-image">
          ${hasPhotos
            ? `<img loading="lazy" src="${imgSrc}" alt="${esc(p.type)}" onerror="this.parentElement.innerHTML='<div class=no-photo>لا توجد صور</div>'">`
            : '<div class="no-photo">لا توجد صور</div>'}
        </div>
        <div class="card-body">
          <div class="card-title">${esc(p.propertyName || p.owner || p.type)}</div>
          ${p.newMatch ? '<div class="card-new" title="مطابقة جديدة للصور">★ جديد</div>' : ''}
          <span class="card-type type-${p.type}">${esc(p.type)}</span>
          <div class="card-id">${esc(p.id)}</div>
          <div class="card-branch">${branchNames[p.branchId] ? esc(branchNames[p.branchId]) : ''}</div>
          <div class="card-price">${formatPrice(p)}</div>
          <div class="card-meta">
            ${p.area ? `<span>📐 ${p.area} م²</span>` : ''}
            ${p.location ? `<span>📍 ${esc(p.location)}</span>` : ''}
          </div>
          <div class="card-status status-${p.status}">
            <span class="status-dot"></span>
            ${esc(p.status)}
          </div>
        </div>
      </div>`;
  }).join('');
}

// ── Property Detail ───────────────────────────────

async function openProperty(id) {
  currentProperty = properties.find(p => p.id === id);
  if (!currentProperty) return;

  currentPhotoIndex = 0;
  currentPhotos = [];

  // Fetch photos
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
    // Refresh the in-memory photo list so the modal + gallery update.
    try {
      const r = await fetch(`/api/photos/${encodeURIComponent(id)}`);
      if (r.status !== 401) currentPhotos = await r.json();
    } catch (_) {}
    if (status) {
      status.textContent = (data.uploaded || []).length
        ? `رفع ${data.uploaded.length} صور بنجاح`
        : 'لا صور جديدة (تنسيق غير مدعوم)';
      status.style.color = 'var(--green)';
    }
    renderModal();
    if (typeof renderGallery === 'function') renderGallery();
  } catch (e) {
    if (status) { status.textContent = 'خطأ في الرفع'; status.style.color = 'var(--error)'; }
  }
}

function renderModal() {
  const p = currentProperty;
  const body = document.getElementById('modalBody');

  let html = '';

  // Photo gallery
  if (!editMode) {
    if (currentPhotos.length > 0) {
      html += renderPhotoGallery();
    } else {
      html += '<div class="no-photos-placeholder">لا توجد صور لهذا العقار</div>';
    }
  } else {
    html += renderEditForm(p);
  }

  html += '<div class="modal-info">';

  // Header with visibility toggle
  html += `
    <div class="modal-header">
      <div>
        <div class="modal-title">${esc(p.propertyName || p.owner || p.type)} <span class="id-tag">#${esc(p.id)}</span> <span class="type-tag">${esc(p.type)}</span></div>
        <div class="modal-subtitle">${branchNames[p.branchId] ? esc(branchNames[p.branchId]) : ''}</div>
      </div>
      <div style="display:flex;gap:8px;align-items:center">
        <button class="btn btn-edit ${editMode ? 'active' : ''}" onclick="toggleEditMode()">${editMode ? '✕ إلغاء التعديل' : '✏️ تعديل'}</button>
        <button class="btn btn-visibility ${p.visibility}" onclick="toggleVisibility('${esc(p.id)}')">
          ${p.visibility === 'private' ? '🔒 خاص' : '🌐 عام'}
          — ${p.visibility === 'private' ? 'جعله عامًا' : 'جعله خاصًا'}
        </button>
      </div>
    </div>`;

  // In edit mode, show only the form (info grid is redundant).
  if (editMode) {
    body.innerHTML = html;
    return;
  }

  // Info grid
  html += '<div class="info-grid">';
  html += infoItem('النوع', p.type);
  if (p.area) html += infoItem('المساحة', p.area + ' م²');
  html += infoItem('السعر', formatPrice(p), 'price');
  html += renderQuickStatus(p);
  if (p.location) html += infoItem('الموقع', p.location);
  if (p.owner) html += infoItem('المالك', p.owner);
  if (p.seller) html += infoItem('البائع', p.seller);
  if (p.phone) html += infoItem('الهاتف', p.phone, 'phone');
  if (p.dateAdded) html += infoItem('تاريخ الإضافة', p.dateAdded);
  html += '</div>';

  // Description
  if (p.description) {
    html += `<div style="margin-bottom:16px"><div class="info-label">الوصف</div><p style="line-height:1.6;color:var(--text2)">${esc(p.description)}</p></div>`;
  }

  // Internal notes
  if (p.notes) {
    html += `
      <div class="internal-notes">
        <h3>🔒 ملاحظات داخلية</h3>
        <p>${esc(p.notes)}</p>
      </div>`;
  }

  // Actions
  html += '<div class="modal-actions">';
  if (p.googleMapsUrl) {
    html += `<a class="btn" href="${esc(p.googleMapsUrl)}" target="_blank" rel="noopener">📍 خرائط جوجل</a>`;
  } else if (p.coords) {
    const parts = p.coords.split(',').map(s => s.trim());
    if (parts.length === 2) {
      html += `<a class="btn" href="https://www.google.com/maps?q=${parts[0]},${parts[1]}" target="_blank" rel="noopener">📍 خرائط جوجل</a>`;
    }
  }
  if (p.googleEarthUrl) {
    html += `<a class="btn" href="${esc(p.googleEarthUrl)}" target="_blank" rel="noopener">🌍 جوجل إيرث</a>`;
  }
  if (p.photosDir) {
    html += `<span class="btn" style="opacity:0.7;cursor:default">📂 ${esc(p.photosDir.split('\\').pop())}</span>`;
  }
  html += '<span class="btn" style="cursor:pointer" onclick="openFolderPicker()">📁 إسناد/تغيير مجلد</span>';
  html += `
    <span class="btn" style="cursor:pointer" onclick="document.getElementById('photoUpload').click()">⬆️ رفع صور</span>
    <input type="file" id="photoUpload" accept="image/*" multiple style="display:none" onchange="uploadPhotos(this.files)">
    <span id="uploadStatus" class="upload-status"></span>`;
  html += '</div>';

  html += '</div>'; // modal-info

  body.innerHTML = html;
}

function infoItem(label, value, extra) {
  const cls = extra === 'price' ? ' price' : '';
  const display = extra === 'phone' ? `<a href="tel:${value}" style="color:inherit;text-decoration:none">${esc(value)}</a>` : esc(value);
  return `<div class="info-item"><div class="info-label">${label}</div><div class="info-value${cls}">${display}</div></div>`;
}

// ── Edit Mode ─────────────────────────────────────

function toggleEditMode() {
  editMode = !editMode;
  renderModal();
}

function editField(label, key, value, opts) {
  const type = opts && opts.type || 'text';
  const attrs = {
    text: `type="text"`,
    textarea: `rows="3"`,
    number: `type="number"`,
  }[type] || (opts && opts.type === 'number' ? 'type="number"' : `type="text"`);
  let val = value == null ? '' : String(value);
  const full = opts && opts.full ? ' full' : '';
  // Escape value for safe embedding in the textarea/input attribute (textarea content)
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
    // Update in-memory copy
    const idx = properties.findIndex(x => x.id === saved.id);
    if (idx !== -1) properties[idx] = saved;
    currentProperty = saved;
    editMode = false;
    renderModal();
    renderGallery();
    buildStatusFilters();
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
    html += `<button type="button" class="seg-btn${sel}" data-status="${st}" onclick="${prefix}('${escAttr(st)}')">${st}</button>`;
  }
  return html + '</div>';
}

function toggleSeg(parentSel, st) {
  document.querySelectorAll(`${parentSel} .seg-btn`).forEach(b => b.classList.toggle('active', b.dataset.status === st));
}

// Quick availability switch in the property info view.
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
    buildStatusFilters();
    renderGallery();
    toast(`✅ تم تحديث الحالة إلى ${st}`);
  } catch (e) {
    p.status = prev;
    renderModal();
    toast('❌ خطأ في تحديث الحالة');
  }
}

// ── Add Property (manual new listing) ──────────────

function addField(label, name, value, opts = {}) {
  const type = opts.type || 'text';
  const rows = opts.rows ? ` rows="${opts.rows}"` : '';
  const full = opts.full ? ' style="grid-column:1/-1"' : '';
  const ph = opts.placeholder ? ` placeholder="${esc(opts.placeholder)}"` : '';
  const fieldType = type === 'textarea' ? '' : ` type="text"`;
  const control = type === 'textarea'
    ? `<textarea name="${name}"${rows}${ph}>${esc(value || '')}</textarea>`
    : `<input name="${name}"${fieldType}${ph} value="${esc(value || '')}">`;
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
  addPropertyFolder = null; // reset previous choice
  addPropertyFiles = null;  // reset previous photos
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

    // Upload any photos picked in the add-modal right after creation.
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
    buildBranchFilters();
    buildStatusFilters();
    renderGallery();
    openProperty(created.id);
    toast(`✅ تمت إضافة العقار ${created.id}${addPropertyFiles && addPropertyFiles.length ? ' مع صوره' : ''}`);
  } catch (e) {
    toast('❌ خطأ في إضافة العقار');
  } finally {
    _busy = false;
    if (btn) { btn.disabled = false; btn.textContent = '💾 إضافة العقار'; }
  }
}

// ── Photo Gallery ─────────────────────────────────

function renderPhotoGallery() {
  const photo = currentPhotos[currentPhotoIndex];
  const id = encodeURIComponent(currentProperty.id);
  const src = `/api/photo/${id}/${encodeURIComponent(photo)}`;
  const orig = `/api/original/${id}/${encodeURIComponent(photo)}`;

  let html = '<div class="modal-gallery">';
  html += `<img src="${src}" alt="صورة ${currentPhotoIndex + 1}" id="mainPhoto" onclick="toggleFullscreen()">`;
  html += `
    <div class="gallery-actions">
      <a class="btn btn-download" id="dlOriginal" href="${orig}" download>⬇ تحميل الأصل</a>
      <a class="btn btn-download" id="dlWeb" href="${src}" download>⬇ تحميل نسخة الويب</a>
    </div>`;
  if (currentPhotos.length > 1) {
    html += `<button class="gallery-nav gallery-prev" onclick="prevPhoto(event)">›</button>`;
    html += `<button class="gallery-nav gallery-next" onclick="nextPhoto(event)">‹</button>`;
    html += `<div class="gallery-counter">${currentPhotoIndex + 1} / ${currentPhotos.length}</div>`;
  }
  html += '</div>';

  // Thumbnails
  if (currentPhotos.length > 1) {
    html += '<div class="gallery-thumbs">';
    currentPhotos.forEach((f, i) => {
      const tSrc = `/api/photo/${id}/${encodeURIComponent(f)}?size=thumb`;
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
  const photo = currentPhotos[currentPhotoIndex];
  const id = encodeURIComponent(currentProperty.id);
  const src = `/api/photo/${id}/${encodeURIComponent(photo)}`;
  const img = document.getElementById('mainPhoto');
  if (img) img.src = src;

  // Update download links (original + web for the current image)
  const dlOrig = document.getElementById('dlOriginal');
  const dlWeb = document.getElementById('dlWeb');
  if (dlOrig) dlOrig.href = `/api/original/${id}/${encodeURIComponent(photo)}`;
  if (dlWeb) dlWeb.href = src;

  // Update counter
  const counter = document.querySelector('.gallery-counter');
  if (counter) counter.textContent = `${currentPhotoIndex + 1} / ${currentPhotos.length}`;

  // Update active thumb
  document.querySelectorAll('.gallery-thumb').forEach((t, i) => {
    t.classList.toggle('active', i === currentPhotoIndex);
  });

  // Scroll active thumb into view
  const activeThumb = document.querySelector('.gallery-thumb.active');
  if (activeThumb) activeThumb.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });

  // Preload the adjacent photos (prev/next) so slider navigation is instant
  preloadAdjacent();
}

function preloadAdjacent() {
  const id = encodeURIComponent(currentProperty ? currentProperty.id : '');
  const pre = [currentPhotoIndex - 1, currentPhotoIndex + 1]
    .filter(i => i >= 0 && i < currentPhotos.length)
    .filter(i => i !== currentPhotoIndex);
  pre.forEach(i => {
    const link = document.createElement('link');
    link.rel = 'preload';
    link.as = 'image';
    link.href = `/api/photo/${id}/${encodeURIComponent(currentPhotos[i])}`;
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
    renderModal();
    toast(prop.visibility === 'private' ? '🔒 تم تغيير إلى خاص' : '🌐 تم تغيير إلى عام');
  } catch (e) {
    // Revert on error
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

// Folder chooser for the ADD-property flow (no property exists yet).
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

  // Selected folders that already have photos go first, then free folders, then
  // folders already claimed by someone else.
  const ordered = [...folders].sort((a, b) => {
    const aH = a.claimedBy === currentId ? 0 : (a.claimedBy ? 2 : 1);
    const bH = b.claimedBy === currentId ? 0 : (b.claimedBy ? 2 : 1);
    return aH - bH || b.photoCount - a.photoCount;
  });
  _foldersCache = ordered;

  let html = `<h3 class="edit-heading">${isAdd ? '📁 اختر مجلد صور للعقار الجديد' : '📁 إسناد مجلد صور'}</h3>`;
  if (isAdd && addPropertyFolder) {
    html += `<div class="folder-picked">✓ المحدد: ${esc(addPropertyFolder.split('\\').pop())}</div>`;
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

  // Search filters in place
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

  // Add-property context: just remember the chosen folder, close, and show it in
  // the add-modal field. The actual pin is created server-side on POST.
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
    closeModal();
    openProperty(currentId);
    renderGallery();
  } catch (e) {
    toast('❌ خطأ في الإسناد');
  }
}

let _foldersCache = null;
async function fetchFoldersCache() {
  if (!_foldersCache) {
    const res = await fetch('/api/folders');
    if (res.status === 401) { window.location.href = '/login'; return []; }
    _foldersCache = await res.json();
  }
  return _foldersCache;
}

// ── Keyboard ──────────────────────────────────────

function setupKeyboard() {
  document.addEventListener('keydown', (e) => {
    // Ctrl+K → focus search
    if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
      e.preventDefault();
      document.getElementById('searchInput').focus();
    }
    // Escape → close the top-most open modal
    if (e.key === 'Escape') {
      const add = document.getElementById('addModal');
      const picker = document.getElementById('folderPicker');
      if (add && !add.classList.contains('hidden')) { closeAddProperty(); return; }
      if (picker && !picker.classList.contains('hidden')) { closeFolderPicker(); return; }
      closeModal();
    }
    // Arrow keys in modal
    if (currentProperty && currentPhotos.length > 1) {
      if (e.key === 'ArrowLeft') nextPhoto();
      if (e.key === 'ArrowRight') prevPhoto();
    }
  });
}

// ── Helpers ───────────────────────────────────────

function formatPrice(p) {
  if (p.priceOriginal) return esc(p.priceOriginal) + (p.priceType === 'per_m2' ? ' /م²' : '');
  if (p.priceNum) return Number(p.priceNum).toLocaleString('ar-DZ') + ' دج';
  return 'السعر غير محدد';
}

function esc(s) {
  if (!s) return '';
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
