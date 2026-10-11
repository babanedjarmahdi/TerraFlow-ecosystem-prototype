'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-db-'));
process.env.TF_DATA_DIR = tmp;

const store = require('../../apps/api/src/store/properties');
const { PROPERTIES_FILE, BACKUP_DIR } = require('../../apps/api/src/config');

test('getProperties returns a stable (live) array reference', () => {
  const a = store.getProperties();
  const b = store.getProperties();
  assert.strictEqual(a, b);
});

test('loadProperties loads rows from file; saveProperties persists array', () => {
  const seed = [{ id: 'x1', title: 'One' }, { id: 'x2', title: 'Two' }];
  fs.writeFileSync(PROPERTIES_FILE, JSON.stringify(seed));
  store.loadProperties();
  assert.strictEqual(store.getProperties().length, 2);

  store.getProperties().push({ id: 'x3', title: 'Three' });
  store.saveProperties();
  const onDisk = JSON.parse(fs.readFileSync(PROPERTIES_FILE, 'utf8'));
  assert.strictEqual(onDisk.length, 3);
});

test('saveProperties keeps the stable array reference across reload', () => {
  const before = store.getProperties();
  store.loadProperties();
  assert.strictEqual(store.getProperties(), before);
});

test('loadProperties with missing file empties the array without throwing', () => {
  fs.rmSync(PROPERTIES_FILE, { force: true });
  store.loadProperties();
  assert.strictEqual(store.getProperties().length, 0);
});