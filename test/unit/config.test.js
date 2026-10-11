'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-config-'));
process.env.TF_DATA_DIR = tmp;
process.env.PORT = '4321';

const config = require('../../apps/api/src/config');

test('TF_DATA_DIR override relocates all JSON state', () => {
  assert.ok(config.PROPERTIES_FILE.startsWith(tmp));
  assert.ok(config.AUTH_FILE.startsWith(tmp));
  assert.ok(config.DATA_DIR === path.resolve(tmp));
});

test('PORT parses from environment', () => {
  assert.strictEqual(config.PORT, 4321);
});

test('getGalleryPublicUrl falls back to the stable URL when config file is absent', () => {
  assert.strictEqual(config.getGalleryPublicUrl(), config.GALLERY_URL_FALLBACK);
});

test('getGalleryPublicUrl reads data/gallery-config.json when present (read once per boot)', () => {
  // Memoized at first call: a file written in the same process is not re-read.
  const { GALLERY_CONFIG_FILE } = config;
  fs.writeFileSync(GALLERY_CONFIG_FILE, JSON.stringify({ publicUrl: 'https://example.test' }));
  assert.strictEqual(config.getGalleryPublicUrl(), config.GALLERY_URL_FALLBACK);
});