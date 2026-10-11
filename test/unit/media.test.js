'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-media-'));
const propsDir = 'propset-a';
fs.mkdirSync(path.join(root, propsDir), { recursive: true });
fs.writeFileSync(path.join(root, propsDir, 'pic.jpg'), 'hello');

process.env.TF_PHOTO_ROOT = root;

const { normalizeSize, mimeFor, resolvePhotoFile, SIZE_ALIASES } = require('../../apps/api/src/media');

function prop() { return { id: 'p1', photosDir: path.join(root, propsDir) }; }

test('legacy size aliases map to variant keys', () => {
  assert.strictEqual(normalizeSize('thumb'), 'sm');
  assert.strictEqual(normalizeSize('web'), 'md');
  assert.strictEqual(normalizeSize('sm'), 'sm');
  assert.strictEqual(normalizeSize('md'), 'md');
  assert.strictEqual(normalizeSize('lg'), 'lg');
  assert.strictEqual(normalizeSize('BOGUS'), 'md');
  assert.strictEqual(normalizeSize(undefined), 'md');
});

test('SIZE_ALIASES covers every advertised key', () => {
  for (const k of ['thumb', 'web', 'sm', 'md', 'lg']) assert.ok(SIZE_ALIASES[k]);
});

test('mimeFor maps common image extensions', () => {
  assert.strictEqual(mimeFor('a.jpg'), 'image/jpeg');
  assert.strictEqual(mimeFor('b.webp'), 'image/webp');
  assert.strictEqual(mimeFor('c.heic'), 'image/heic');
  assert.strictEqual(mimeFor('d.bin'), 'application/octet-stream');
});

test('resolvePhotoFile resolves files inside the property photo dir', () => {
  const out = resolvePhotoFile(prop(), 'pic.jpg');
  assert.ok(out);
  assert.ok(path.basename(out) === 'pic.jpg');
});

test('resolvePhotoFile blocks path traversal', () => {
  assert.strictEqual(resolvePhotoFile(prop(), '../outside.jpg'), null);
  assert.strictEqual(resolvePhotoFile(prop(), '..\\outside.jpg'), null);
  assert.strictEqual(resolvePhotoFile(prop(), '/abs/pic.jpg'), null);
  assert.strictEqual(resolvePhotoFile(prop(), 'C:/windows/evil.jpg'), null);
});

test('resolvePhotoFile returns null for missing files', () => {
  assert.strictEqual(resolvePhotoFile(prop(), 'nope.jpg'), null);
});