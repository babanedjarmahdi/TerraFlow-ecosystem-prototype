'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-trash-'));
process.env.TF_DATA_DIR = tmp;

const trash = require('../../apps/api/src/store/trash');
const { TRASH_FILE } = require('../../apps/api/src/config');

test('readTrash defaults when file absent', () => {
  fs.rmSync(TRASH_FILE, { force: true });
  const t = trash.readTrash();
  assert.deepStrictEqual(t, { removed: [], autoPurged: 0 });
});

test('writeTrash/readTrash roundtrip', () => {
  trash.writeTrash({ removed: [{ deletedAt: new Date().toISOString(), prop: { id: 'a' } }], autoPurged: 3 });
  const t = trash.readTrash();
  assert.strictEqual(t.removed.length, 1);
  assert.strictEqual(t.autoPurged, 3);
});

test('purgeExpiredTrash removes only items past retention and counts them exactly', () => {
  const old = new Date(Date.now() - 40 * 24 * 3600 * 1000).toISOString(); // > 30 days
  const fresh = new Date(Date.now() - 1000).toISOString();
  trash.writeTrash({ removed: [
    { deletedAt: old, prop: { id: 'old1' } },
    { deletedAt: old, prop: { id: 'old2' } },
    { deletedAt: fresh, prop: { id: 'keep' } },
  ], autoPurged: 0 });

  trash.purgeExpiredTrash();
  const t = trash.readTrash();
  assert.strictEqual(t.removed.length, 1);
  assert.strictEqual(t.removed[0].prop.id, 'keep');
  assert.strictEqual(t.autoPurged, 2, 'autoPurged counts purged items, not purge rounds');
});