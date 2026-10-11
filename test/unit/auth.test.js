'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-auth-'));
process.env.TF_DATA_DIR = tmp;

const auth = require('../../apps/api/src/auth');
const { AUTH_FILE } = require('../../apps/api/src/config');

test('init seeds auth.json with passcode + syncKey when missing', () => {
  fs.rmSync(AUTH_FILE, { force: true });
  auth.init();
  assert.ok(fs.existsSync(AUTH_FILE));
  const a = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8'));
  assert.strictEqual(a.passcode, '2026');
  assert.ok(a.syncKey && /^[0-9a-f]{48}$/.test(a.syncKey));
});

test('init does not overwrite an existing passcode', () => {
  fs.writeFileSync(AUTH_FILE, JSON.stringify({ passcode: '9999', syncKey: 'abc' }));
  auth.init();
  const a = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8'));
  assert.strictEqual(a.passcode, '9999');
  assert.strictEqual(a.syncKey, 'abc');
});

test('isAuthed is false without a valid session cookie', () => {
  assert.strictEqual(auth.isAuthed({ headers: {} }), false);
  assert.strictEqual(auth.isAuthed({ headers: { cookie: 'tf_session=bogus' } }), false);
});

test('requireApiAuth rejects unauthenticated requests with 401 JSON', () => {
  const req = { headers: {} };
  const res = {
    status(c) { this.code = c; return this; },
    json(body) { this.body = body; },
  };
  auth.requireApiAuth(req, res, () => { throw new Error('should not call next'); });
  assert.strictEqual(res.code, 401);
  assert.deepStrictEqual(res.body, { error: 'auth required' });
});

test('requireSyncAuth rejects missing/wrong bearer key', () => {
  const req = { headers: {}, query: {} };
  const res = {
    status(c) { this.code = c; return this; },
    json(b) { this.body = b; },
  };
  auth.requireSyncAuth(req, res, () => { throw new Error('should not call next'); });
  assert.strictEqual(res.code, 401);
});