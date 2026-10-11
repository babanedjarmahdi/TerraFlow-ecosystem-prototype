'use strict';

// Gallery CRUD routes: properties (list/get/patch/create/delete), trash
// (list/restore), photo-folder assignment (pin/unpin/unmatch), photo listing,
// cover selection, single-photo delete and multipart uploads.

const fs = require('fs');
const path = require('path');
const {
  PHOTO_ROOT, TRASH_KEEP_MS, DATA_DIR, DEFAULT_BRANCH,
} = require('../config');
const { requireApiAuth } = require('../auth');
const { getProperties, saveProperties } = require('../store/properties');
const { readOverrides, writeOverrides, recordEdit } = require('../store/overrides');
const { readTrash, writeTrash, purgeExpiredTrash } = require('../store/trash');
const { readManualMatches, writeManualMatches } = require('../store/manualMatches');
const { appendSyncLog } = require('../store/syncLog');
const { resolvePhotoFile, invalidatePhotoStamp } = require('../media');
const { parseMultipart } = require('../multipart');
const {
  IMAGE_RE, collectPhotosRecursive, relativePhotoList, sourcePhotoList,
} = require('../photoTree');

const properties = getProperties();

function register(app) {
  // Get all properties (auth required)
  app.get('/api/properties', requireApiAuth, (req, res) => {
    res.json(properties.map(p => {
      const stamp = require('../media').photoStampOf(p);
      return stamp ? Object.assign({}, p, { photoStamp: stamp }) : p;
    }));
  });

  // Get single property (auth required)
  app.get('/api/properties/:id', requireApiAuth, (req, res) => {
    const prop = properties.find(p => p.id === req.params.id);
    if (!prop) return res.status(404).json({ error: 'Not found' });
    res.json(prop);
  });

  // Update property — auth required. Editing is allowed for the human-editable
  // fields (not identity/branch fields, which are owned by the branch source of
  // truth for synced properties). Manual edits are recorded so import.js keeps
  // them across daily re-runs.
  app.patch('/api/properties/:id', requireApiAuth, (req, res) => {
    const idx = properties.findIndex(p => p.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'Not found' });
    const VALID_STATUSES = ['متوفر', 'محجوز', 'مباع', 'للإيجار', 'مؤرشف', 'متاح'];
    const allowed = [
      'visibility', 'notes', 'description', 'googleEarthUrl',
      'type', 'status', 'location', 'area', 'priceOriginal', 'priceNum',
      'priceType', 'owner', 'seller', 'phone', 'googleMapsUrl', 'coords',
      'dateAdded', 'saleDate', 'propertyName',
    ];
    let changed = false;
    for (const key of allowed) {
      if (req.body[key] !== undefined) {
        let value = req.body[key];
        if (key === 'status' && !VALID_STATUSES.includes(value)) {
          value = 'متوفر'; // Default to available for invalid statuses
        }
        properties[idx][key] = value;
        recordEdit(req.params.id, key, value); // persist across re-import
        changed = true;
      }
    }
    if (changed) {
      properties[idx].updatedAt = new Date().toISOString();
      saveProperties();
    }
    res.json(properties[idx]);
  });

  // Create a new property manually (the user adds a listing that isn't in Excel).
  // Auth required. Recorded in the overrides ledger so it persists across imports.
  app.post('/api/properties', requireApiAuth, (req, res) => {
    const body = req.body || {};
    const type = String(body.type || '').trim();
    const owner = String(body.owner || '').trim();
    if (!type || !owner) return res.status(400).json({ error: 'type and owner are required' });

    // Auto-generate a unique human-facing id, e.g. "N1", "N2", … skipping conflicts
    // against BOTH the in-memory store and any persisted manual additions, so ids
    // are never reused across restarts / re-imports.
    const taken = new Set();
    properties.forEach(p => taken.add(p.id));
    readOverrides().added.forEach(p => { if (p && p.id) taken.add(p.id); });
    let id, n = 1;
    do { id = `N${n++}`; } while (taken.has(id));

    const now = new Date();
    const prop = {
      id,
      branchId: DEFAULT_BRANCH.id,
      branchName: DEFAULT_BRANCH.name,
      type,
      status: body.status || 'متوفر',
      owner,
      seller: body.seller || 'مع المالك',
      propertyName: body.propertyName || owner,
      location: body.location || '',
      area: body.area != null && !isNaN(Number(body.area)) ? Number(body.area) : null,
      priceOriginal: body.priceOriginal || '',
      priceNum: body.priceNum != null ? Number(body.priceNum) : null,
      priceType: body.priceType || null,
      phone: body.phone || '',
      notes: body.notes || '',
      description: body.description || '',
      googleMapsUrl: body.googleMapsUrl || '',
      googleEarthUrl: body.googleEarthUrl || '',
      coords: body.coords || '',
      dateAdded: body.dateAdded || now.toISOString().slice(0, 10),
      listedAt: body.dateAdded || now.toISOString().slice(0, 10),
      saleDate: body.saleDate || '',
      photosDir: null,
      visibility: body.visibility || 'private',
      manualAdded: true,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };

    // Optional photo folder chosen at creation time (same single-claim rule as the
    // photos endpoint). Validated against the photo root for path-traversal safety.
    let chosenDir = String((body || {}).photosDir || '').trim();
    if (chosenDir) {
      const rootResolved = path.resolve(PHOTO_ROOT);
      const dirResolved = path.resolve(chosenDir);
      if (!dirResolved.startsWith(rootResolved + path.sep) || !fs.existsSync(dirResolved) || !fs.statSync(dirResolved).isDirectory()) {
        return res.status(400).json({ error: 'photosDir must be an existing folder inside the photo root' });
      }
      // Release the folder from any other property currently claiming it.
      for (const p of properties) {
        if (p.photosDir === dirResolved) { p.photosDir = null; delete p.matchManual; }
      }
      prop.photosDir = dirResolved;
      prop.matchManual = true;
      delete prop.ownerMismatchFlag;
      const manual = readManualMatches();
      manual[id] = dirResolved;
      writeManualMatches(manual);
    }

    properties.push(prop);
    // Persist in the ledger so import.js re-appends it after every re-import.
    const o = readOverrides();
    o.added = o.added.filter(p => p.id !== id);
    o.added.push(prop);
    writeOverrides(o);
    saveProperties();
    res.status(201).json(prop);
  });

  // Delete a property. Two modes via `mode` query/body:
  //   mode=front        → soft delete: removes from the current list only. The
  //                       original Excel row will reappear on the next import.
  //   mode=db           → full delete + suppress further recovery from Excel.
  //                       Removed property goes to trash and can be restored for 30
  //                       days (POST /api/trash/:id/restore); after that it's purged.
  // Both are reversible from the trash within 30 days.
  app.delete('/api/properties/:id', requireApiAuth, (req, res) => {
    purgeExpiredTrash();
    const idx = properties.findIndex(p => p.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'Not found' });
    const prop = properties[idx];
    const mode = (req.body && req.body.mode) || req.query.mode || 'front';
    const deletedAt = new Date().toISOString();

    // Do not erase identity/branch source-of-truth for synced rows; only the
    // removable fields are voided so this row stays distinct from a fresh import.
    const removeFields = m => {
      const voided = ['visibility', 'notes', 'description', 'owner', 'seller', 'phone', 'priceOriginal', 'priceNum', 'priceType', 'propertyName', 'area', 'location'];
      for (const k of voided) delete prop[k];
      delete prop.newMatch;
      delete prop.folderDate;
      prop.removed = { mode, deletedAt };
      prop._fromExcel = m === 'front' || prop._fromExcel;
    };

    if (mode === 'db') {
      properties.splice(idx, 1);
      // Suppress recovery from the Excel ledger.
      const o = readOverrides();
      if (!o.remove) o.remove = [];
      if (!o.remove.includes(prop.id)) o.remove.push(prop.id);
      o.edits[prop.id] = o.edits[prop.id] || {};
      o.edits[prop.id].removed = { mode, deletedAt };
      o.added = (o.added || []).filter(p => p.id !== prop.id);
      writeOverrides(o);
      // Release any pinned photo folder so it never claims this property.
      const manual = readManualMatches();
      if (prop.photosDir && manual[prop.id]) { delete manual[prop.id]; writeManualMatches(manual); }
      const t = readTrash();
      t.removed.push({ deletedAt, mode: 'db', prop });
      writeTrash(t);
      saveProperties();
      return res.json({ ok: true, id: prop.id, mode, trash: true, deletedAt });
    }

    // mode 'front' → keep the listing but clear its content so it vanishes from
    // the active view; a fresh Excel import fills the row back in.
    removeFields('front');
    prop.updatedAt = deletedAt;
    const t2 = readTrash();
    t2.removed.push({ deletedAt, mode: 'front', prop: Object.assign({}, prop) });
    writeTrash(t2);
    saveProperties();
    res.json({ ok: true, id: prop.id, mode, trash: true, deletedAt });
  });

  // List removable (trashed) properties within the 30-day window, newest first.
  app.get('/api/trash', requireApiAuth, (req, res) => {
    purgeExpiredTrash();
    const t = readTrash();
    const now = Date.now();
    const list = t.removed
      .filter(r => now - Date.parse(r.deletedAt) < TRASH_KEEP_MS)
      .map(r => ({
        id: r.prop && r.prop.id,
        mode: r.mode,
        deletedAt: r.deletedAt,
        daysLeft: Math.max(0, Math.ceil((TRASH_KEEP_MS - (now - Date.parse(r.deletedAt))) / 86400000)),
        title: (r.prop && (r.prop.propertyName || r.prop.owner || r.prop.type)) || '',
      }))
      .sort((a, b) => Date.parse(b.deletedAt) - Date.parse(a.deletedAt));
    res.json(list);
  });

  // Restore a trashed property within 30 days. Works for both modes.
  app.post('/api/trash/:id/restore', requireApiAuth, (req, res) => {
    const t = readTrash();
    const idx = t.removed.findIndex(r => r.prop && r.prop.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'Not found in trash' });
    const entry = t.removed[idx];
    if (Date.now() - Date.parse(entry.deletedAt) >= TRASH_KEEP_MS) {
      t.removed.splice(idx, 1);
      writeTrash(t);
      return res.status(410).json({ error: 'Restore window expired' });
    }
    const restored = Object.assign({}, entry.prop);
    delete restored.removed;
    restored.updatedAt = new Date().toISOString();
    restored.restoredAt = restored.updatedAt;

    // If the listing still exists (front mode) restore its deleted fields.
    const liveIdx = properties.findIndex(p => p.id === restored.id);
    if (liveIdx !== -1) {
      properties[liveIdx] = Object.assign(properties[liveIdx], restored);
    } else {
      properties.push(restored);
    }

    // Lift the removal suppression so the row/Excel link is active again.
    const o = readOverrides();
    o.remove = (o.remove || []).filter(id => id !== restored.id);
    if (o.edits[restored.id] && o.edits[restored.id].removed) delete o.edits[restored.id].removed;
    if (o.edits[restored.id] && Object.keys(o.edits[restored.id]).length === 0) delete o.edits[restored.id];
    if (!o.edits[restored.id]) o.edits[restored.id] = {};
    writeOverrides(o);

    // If it had a manual photo pin, restore the claim too.
    if (restored.photosDir) {
      const manual = readManualMatches();
      manual[restored.id] = restored.photosDir;
      writeManualMatches(manual);
    }

    t.removed.splice(idx, 1);
    writeTrash(t);
    saveProperties();
    res.json({ ok: true, id: restored.id });
  });

  // List available photo folders (for manual assignment). Auth required.
  app.get('/api/folders', requireApiAuth, (req, res) => {
    const claim = {};
    for (const p of properties) {
      if (p.photosDir) claim[path.resolve(p.photosDir)] = p.id;
    }
    const out = [];
    try {
      const entries = fs.readdirSync(PHOTO_ROOT, { withFileTypes: true });
      for (const e of entries) {
        if (!e.isDirectory()) continue;
        const dir = path.join(PHOTO_ROOT, e.name);
        let photoCount = 0;
        try {
          photoCount = collectPhotosRecursive(dir).length;
        } catch (_) {}
        out.push({ path: dir, name: e.name, photoCount, claimedBy: claim[path.resolve(dir)] || null });
      }
    } catch (_) {}
    out.sort((a, b) => b.photoCount - a.photoCount || a.name.localeCompare(b.name));
    res.json(out);
  });

  // Manually assign a photo folder to a property (durable pin).
  app.post('/api/properties/:id/photos', requireApiAuth, (req, res) => {
    const prop = properties.find(p => p.id === req.params.id);
    if (!prop) return res.status(404).json({ error: 'Not found' });
    const dir = String((req.body || {}).photosDir || '').trim();
    if (!dir) return res.status(400).json({ error: 'photosDir required' });
    // Only allow folders under the photo root (path traversal safety).
    const rootResolved = path.resolve(PHOTO_ROOT);
    const dirResolved = path.resolve(dir);
    if (!dirResolved.startsWith(rootResolved + path.sep)) {
      return res.status(400).json({ error: 'Folder outside photo root' });
    }
    if (!fs.existsSync(dirResolved) || !fs.statSync(dirResolved).isDirectory()) {
      return res.status(400).json({ error: 'Folder not found' });
    }
    // Release the folder from any other property currently claiming it (single claim).
    for (const p of properties) {
      if (p !== prop && p.photosDir === dirResolved) {
        p.photosDir = null;
        delete p.matchManual;
      }
    }
    prop.photosDir = dirResolved;
    delete prop.ownerMismatchFlag;
    delete prop.unmatched;
    prop.matchManual = true;
    prop.updatedAt = new Date().toISOString();
    const manual = readManualMatches();
    manual[prop.id] = dirResolved;
    writeManualMatches(manual);
    // Manual assignment overrides any permanent unmatch block.
    const o = readOverrides();
    o.unmatch = o.unmatch.filter(id => id !== prop.id);
    writeOverrides(o);
    saveProperties();
    res.json(prop);
  });

  // Remove a photo folder assignment (durable — removes the pin too).
  app.delete('/api/properties/:id/photos', requireApiAuth, (req, res) => {
    const prop = properties.find(p => p.id === req.params.id);
    if (!prop) return res.status(404).json({ error: 'Not found' });
    prop.photosDir = null;
    delete prop.matchManual;
    delete prop.ownerMismatchFlag;
    prop.updatedAt = new Date().toISOString();
    const manual = readManualMatches();
    if (manual[prop.id]) {
      delete manual[prop.id];
      writeManualMatches(manual);
    }
    saveProperties();
    res.json(prop);
  });

  // UNMATCH a property from a wrongly-attached photo folder — PERMANENT.
  // Removes the folder link AND records the property id in overrides.unmatch so
  // the auto-matcher never re-links it on the next import. The user can still
  // manually assign a folder later (POST /api/properties/:id/photos), which
  // clears the block (manual choice always wins).
  app.post('/api/properties/:id/unmatch', requireApiAuth, (req, res) => {
    const prop = properties.find(p => p.id === req.params.id);
    if (!prop) return res.status(404).json({ error: 'Not found' });
    prop.photosDir = null;
    delete prop.matchManual;
    delete prop.ownerMismatchFlag;
    prop.unmatched = true;
    prop.updatedAt = new Date().toISOString();
    const manual = readManualMatches();
    if (manual[prop.id]) {
      delete manual[prop.id];
      writeManualMatches(manual);
    }
    const o = readOverrides();
    if (!o.unmatch.includes(prop.id)) o.unmatch.push(prop.id);
    writeOverrides(o);
    saveProperties();
    res.json(prop);
  });

  // List photos for a property (recursive — includes subfolder photos like
  // "logo"/"processed", priority folders first so they appear first in the modal).
  app.get('/api/photos/:propertyId', requireApiAuth, (req, res) => {
    const prop = properties.find(p => p.id === req.params.propertyId);
    if (!prop || !prop.photosDir) return res.json([]);
    try {
      if (req.query.all === '1') return res.json(relativePhotoList(prop));
      res.json(sourcePhotoList(prop));
    } catch (e) {
      res.json([]);
    }
  });

  // Return metadata about immediate subfolders in a property's photo directory.
  // Used by the WhatsApp share to pick the best photo source: logo/processed first,
  // then the newest subfolder, then root only if no subfolders exist.
  app.get('/api/photos/:propertyId/subfolders', requireApiAuth, (req, res) => {
    const prop = properties.find(p => p.id === req.params.propertyId);
    if (!prop || !prop.photosDir) return res.json([]);
    const dir = prop.photosDir;
    if (!fs.existsSync(dir)) return res.json([]);
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return res.json([]); }
    const subs = [];
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const subDir = path.join(dir, e.name);
      let newestMs = 0, count = 0;
      try {
        const files = fs.readdirSync(subDir);
        for (const f of files) {
          if (!IMAGE_RE.test(f)) continue;
          count++;
          try {
            const ms = fs.statSync(path.join(subDir, f)).mtimeMs;
            if (ms > newestMs) newestMs = ms;
          } catch (_) {}
        }
      } catch (_) {}
      if (count > 0) subs.push({ name: e.name, count, newestMs });
    }
    subs.sort((a, b) => b.newestMs - a.newestMs);
    res.json(subs);
  });

  // Set the card cover to a specific photo (relative path already in the list).
  app.post('/api/properties/:id/cover', requireApiAuth, (req, res) => {
    const prop = properties.find(p => p.id === req.params.id);
    if (!prop) return res.status(404).json({ error: 'Not found' });
    const file = String((req.body && req.body.file) || '').replace(/\\/g, '/');
    if (!file) return res.status(400).json({ error: 'file required' });
    const abs = resolvePhotoFile(prop, file);
    if (!abs) return res.status(404).json({ error: 'Photo not found' });
    prop.coverPhoto = path.relative(prop.photosDir, abs).replace(/\\/g, '/');
    prop.updatedAt = new Date().toISOString();
    invalidatePhotoStamp(prop.id);
    saveProperties();
    res.json({ ok: true, coverPhoto: prop.coverPhoto });
  });

  // Delete a single photo — moved to data/photo-trash/ (recoverable), not unlinked.
  app.delete('/api/properties/:id/photo/*', requireApiAuth, (req, res) => {
    const prop = properties.find(p => p.id === req.params.id);
    if (!prop) return res.status(404).json({ error: 'Not found' });
    const abs = resolvePhotoFile(prop, req.params[0]);
    if (!abs) return res.status(404).json({ error: 'Photo not found' });
    const trashDir = path.join(DATA_DIR, 'photo-trash', prop.id);
    try {
      fs.mkdirSync(trashDir, { recursive: true });
      const base = path.basename(abs);
      const dest = path.join(trashDir, `${Date.now()}-${base}`);
      fs.renameSync(abs, dest);
    } catch (e) {
      return res.status(500).json({ error: e.message });
    }
    if (prop.coverPhoto) {
      const rel = path.relative(prop.photosDir, abs).replace(/\\/g, '/');
      if (prop.coverPhoto === rel) delete prop.coverPhoto;
    }
    prop.updatedAt = new Date().toISOString();
    invalidatePhotoStamp(prop.id);
    saveProperties();
    res.json({ ok: true, photos: relativePhotoList(prop) });
  });

  // Upload photos for a property (multipart/form-data). Files are written into the
  // property's photo folder so the gallery picks them up immediately. If the property
  // has no folder yet, a dedicated folder is auto-created under the photo root.
  app.post('/api/properties/:id/photos/upload', requireApiAuth, async (req, res) => {
    let parsed;
    try {
      parsed = await parseMultipart(req);
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }

    const prop = properties.find(p => p.id === req.params.id);
    if (!prop) return res.status(404).json({ error: 'Not found' });

    // Ensure a destination folder exists for this property.
    let dir = prop.photosDir || null;
    if (!dir) {
      const uploadBase = path.join(PHOTO_ROOT, '_uploads');
      fs.mkdirSync(uploadBase, { recursive: true });
      dir = path.join(uploadBase, String(prop.id).replace(/[^A-Za-z0-9_-]/g, '_'));
      fs.mkdirSync(dir, { recursive: true });
      prop.photosDir = dir;
      prop.matchManual = true;
      const manual = readManualMatches();
      manual[prop.id] = dir;
      writeManualMatches(manual);
    }
    const rootResolved = path.resolve(PHOTO_ROOT);
    const dirResolved = path.resolve(dir);
    if (!dirResolved.startsWith(rootResolved + path.sep)) {
      return res.status(400).json({ error: 'Folder outside photo root' });
    }

    const accepted = [];
    for (const file of parsed.files) {
      // Only accept image files by their extension (matches IMAGE_RE / gallery filter).
      if (!IMAGE_RE.test(file.filename) || file.buffer.length === 0) continue;
      // Sanitize the name and avoid collisions.
      let base = path.basename(file.filename).replace(/[^\w.\- ]+/g, '_');
      let target = path.join(dirResolved, base);
      if (fs.existsSync(target)) {
        const ext = path.extname(base);
        const name = path.basename(base, ext);
        let n = 2;
        while (fs.existsSync(target)) target = path.join(dirResolved, `${name} (${n++})${ext}`);
      }
      fs.writeFileSync(target, file.buffer);
      accepted.push(path.basename(target));
    }

    if (accepted.length > 0) {
      prop.updatedAt = new Date().toISOString();
      saveProperties();
    }

    // Refresh the served photo list for this property.
    let list = [];
    try {
      if (prop.photosDir && fs.existsSync(prop.photosDir)) {
        list = fs.readdirSync(prop.photosDir)
          .filter(f => /\.(jpg|jpeg|png|heic|webp)$/i.test(f))
          .sort((a, b) => a.localeCompare(b, 'en'));
      }
    } catch (_) {}
    appendSyncLog({
      at: new Date().toISOString(),
      branch: prop.branchId,
      sourceId: prop.sourceId || prop.id,
      action: 'photos-upload',
      photosAdded: accepted.length,
    });
    res.json({ uploaded: accepted, photos: list, photosDir: prop.photosDir });
  });
}

module.exports = { register };