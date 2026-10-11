'use strict';

// Branch Synchronization API. The branch agent authenticates with the syncKey
// and pushes property records. Sync is IDEMPOTENT: a property is keyed by
// branchId + a stable source id (defaulting to the record's own "id").
// Re-syncing the same record updates instead of duplicating.

const { requireSyncAuth, requireApiAuth } = require('../auth');
const { getProperties, saveProperties } = require('../store/properties');
const { registerBranch, getBranches } = require('../store/branches');
const { appendSyncLog, getSyncLog } = require('../store/syncLog');

const properties = getProperties();

// Payload fields a branch may send (all optional except identity):
//   sourceId  (required if we are to match an existing record — else uses .id)
//   id        property id (used as source key when sourceId absent)
//   branchId  (required)
//   branchName, propertyName, type, status, price, priceOriginal, priceNum,
//   priceType, area, location, latitude, longitude, googleMapsUrl,
//   googleEarthUrl, owner, phone, description, notes, visibility, photos,
//   sourceUpdatedAt, and any extra fields.
//
// Photo sync is INCREMENTAL: the branch sends its photo manifest (array of
// { relativePath, size, mtime }) so the central server can decide which are
// new/changed. Actual bytes are transferred via a separate endpoint.

function normalizeSyncSourceId(record) {
  return String(record.sourceId != null ? record.sourceId : (record.id != null ? record.id : '')).trim();
}

function findCentralProperty(branchId, sourceId) {
  return properties.find(p => p.branchId === branchId && p.sourceId === sourceId) ||
         properties.find(p => p.branchId === branchId && p.sourceId == null && p.id === sourceId);
}

// Shared upsert logic. Returns { status: 'created'|'updated'|'nochange', prop }.
function upsertSyncedProperty(record) {
  const branchId = String(record.branchId || '').trim();
  if (!branchId) return { status: 'error', error: 'branchId required' };

  const sourceId = normalizeSyncSourceId(record);
  if (!sourceId) return { status: 'error', error: 'sourceId (or id) required' };

  // Auto-register unknown branches for a frictionless MVP.
  registerBranch(branchId, record.branchName);

  let prop = findCentralProperty(branchId, sourceId);
  const now = new Date().toISOString();

  // Build the merged field set, preserving unknown/extra fields from the branch.
  const ALLOWED = [
    'propertyName', 'type', 'status', 'price', 'priceOriginal', 'priceNum',
    'priceType', 'area', 'location', 'latitude', 'longitude', 'googleMapsUrl',
    'googleEarthUrl', 'owner', 'phone', 'description', 'notes', 'visibility',
    'photos', 'sourceUpdatedAt', 'listedAt',
  ];
  const changed = {};

  for (const key of ALLOWED) {
    if (record[key] !== undefined) {
      const a = JSON.stringify(prop ? prop[key] : undefined);
      const b = JSON.stringify(record[key]);
      if (a !== b) changed[key] = record[key];
      if (prop) prop[key] = record[key];
    }
  }
  // Preserve extra unknown fields from the branch payload.
  for (const key of Object.keys(record)) {
    if (ALLOWED.includes(key) || key === 'branchId' || key === 'id' || key === 'sourceId') continue;
    if (JSON.stringify(prop ? prop[key] : undefined) !== JSON.stringify(record[key])) changed[key] = record[key];
    if (prop) prop[key] = record[key];
  }

  if (!prop) {
    const draft = Object.assign({}, record);
    delete draft.branchId;
    delete draft.sourceId;
    if (draft.id === sourceId) delete draft.id; // id is reassigned below
    prop = Object.assign({}, draft, {
      id: sourceId,
      sourceId,
      branchId,
      branchName: record.branchName || branchId,
      visibility: record.visibility || 'private',
      photos: Array.isArray(record.photos) ? record.photos : [],
      listedAt: record.listedAt || record.dateAdded || now.toISOString().slice(0, 10),
      updatedAt: now,
      lastSyncedAt: now,
      sourceUpdatedAt: record.sourceUpdatedAt || now,
    });
    properties.push(prop);
    saveProperties();
    return { status: 'created', prop };
  }

  // Update timestamps. Only bump updatedAt when content actually changed.
  prop.branchName = record.branchName || prop.branchName || branchId;
  prop.lastSyncedAt = now;
  if (record.sourceUpdatedAt) prop.sourceUpdatedAt = record.sourceUpdatedAt;
  if (Object.keys(changed).length > 0) prop.updatedAt = now;

  if (Object.keys(changed).length === 0) {
    return { status: 'nochange', prop };
  }
  saveProperties();
  return { status: 'updated', prop };
}

function register(app) {
  // Upsert a single property (idempotent).
  app.post('/api/sync/properties', requireSyncAuth, (req, res) => {
    const record = req.body || {};
    const { status, prop, error } = upsertSyncedProperty(record);
    if (error) return res.status(400).json({ error });
    appendSyncLog({
      at: new Date().toISOString(),
      branch: prop.branchId,
      sourceId: prop.sourceId,
      action: status,
      phExact: prop.photos ? prop.photos.length : 0,
      photosAdded: null,
    });
    res.json({ status, property: prop });
  });

  // Update an existing property — same upsert semantics (idempotent).
  app.patch('/api/sync/properties/:id', requireSyncAuth, (req, res) => {
    // :id in the route is the human-facing id; we still rely on branchId + sourceId
    const body = Object.assign({}, req.body, { id: req.params.id });
    const { status, prop, error } = upsertSyncedProperty(body);
    if (error) return res.status(400).json({ error });
    appendSyncLog({
      at: new Date().toISOString(),
      branch: prop.branchId,
      sourceId: prop.sourceId,
      action: status,
      phExact: prop.photos ? prop.photos.length : 0,
      photosAdded: null,
    });
    res.json({ status, property: prop });
  });

  // List branches (auth required — for the gallery branch filter).
  app.get('/api/branches', requireApiAuth, (req, res) => {
    const counts = {};
    properties.forEach(p => { counts[p.branchId] = (counts[p.branchId] || 0) + 1; });
    res.json(getBranches().map(b => ({
      id: b.id,
      name: b.name,
      propertyCount: counts[b.id] || 0,
    })));
  });

  // Read the sync log (auth required — debugging aid).
  app.get('/api/sync/log', requireApiAuth, (req, res) => {
    res.json(getSyncLog().slice(-200));
  });

  // ── Batch sync: multiple property changes in one request ──
  // Body: { branchId, branchName, properties: [ { ...record, action?: 'upsert'|'delete' }, ... ] }
  app.post('/api/sync/batch', requireSyncAuth, (req, res) => {
    const body = req.body || {};
    const branchId = String(body.branchId || '').trim();
    const records = Array.isArray(body.properties) ? body.properties : [];
    if (!branchId) return res.status(400).json({ error: 'branchId required' });
    if (!records.length) return res.status(400).json({ error: 'empty properties array' });

    const out = { created: 0, updated: 0, nochange: 0, deleted: 0, errors: [], details: [] };
    for (const rec of records) {
      const full = Object.assign({}, rec, { branchId, branchName: rec.branchName || body.branchName });
      if (rec.action === 'delete' || rec.action === 'archive') {
        const sourceId = normalizeSyncSourceId(full);
        const found = sourceId ? findCentralProperty(branchId, sourceId) : null;
        if (found) {
          found.status = found.status && /محجوز|حجز/i.test(found.status) ? found.status : (full.status || 'مؤرشف');
          found.updatedAt = new Date().toISOString();
          out.deleted++;
          out.details.push({ sourceId, action: 'delete' });
        }
        continue;
      }
      const { status, prop, error } = upsertSyncedProperty(full);
      if (error) { out.errors.push(error); continue; }
      if (status === 'created') out.created++;
      else if (status === 'updated') out.updated++;
      else out.nochange++;
      out.details.push({ sourceId: prop.sourceId, status });
    }
    saveProperties();
    appendSyncLog({
      at: new Date().toISOString(),
      branch: branchId,
      action: 'batch',
      created: out.created,
      updated: out.updated,
      nochange: out.nochange,
      deleted: out.deleted,
      errorCount: out.errors.length,
    });
    res.json(out);
  });
}

module.exports = { register };