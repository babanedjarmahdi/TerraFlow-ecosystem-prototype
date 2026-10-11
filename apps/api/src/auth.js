'use strict';

// Authentication: shared office passcode + cookie sessions, and the sync-agent
// secret. Also owns /api/login, /login page, /logout and login rate limiting.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {
  AUTH_FILE, ROOT, TOKEN_TTL, LOGIN_MAX_ATTEMPTS, LOGIN_WINDOW_MS, DEFAULT_PASSCODE,
} = require('./config');
const logger = require('./logger');

let PASSCODE = DEFAULT_PASSCODE;
const SESSION_TOKENS = new Set();
const sessionExpiry = {};

function loadAuth() {
  try {
    if (fs.existsSync(AUTH_FILE)) {
      const a = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8'));
      if (a && a.passcode) PASSCODE = String(a.passcode);
    }
  } catch (e) {
    logger.error('AUTH', `Could not read auth.json: ${e.message}`);
  }
  if (!fs.existsSync(AUTH_FILE)) {
    fs.writeFileSync(AUTH_FILE, JSON.stringify({ passcode: PASSCODE }, null, 2), 'utf8');
  }
}

function newToken() {
  return crypto.randomBytes(24).toString('hex');
}

function getCookie(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const kv = part.trim().split('=');
    if (kv[0] === name) {
      try {
        return decodeURIComponent(kv.slice(1).join('='));
      } catch (_) {
        return null;
      }
    }
  }
  return null;
}

function isAuthed(req) {
  const tok = getCookie(req, 'tf_session');
  if (!tok || !SESSION_TOKENS.has(tok)) return false;
  const exp = sessionExpiry[tok];
  if (!exp || exp < Date.now()) {
    SESSION_TOKENS.delete(tok);
    delete sessionExpiry[tok];
    return false;
  }
  return true;
}

function requireApiAuth(req, res, next) {
  if (isAuthed(req)) return next();
  return res.status(401).json({ error: 'auth required' });
}

// ── Sync-agent authentication ────────────────────────
// The branch sync agent authenticates with a secret (not the employee passcode).
// Kept simple for the MVP: a shared SYNC_KEY in data/auth.json.

let SYNC_KEY = '';
let syncKeyLoaded = false;

function loadSyncKey() {
  if (syncKeyLoaded) return;
  try {
    if (fs.existsSync(AUTH_FILE)) {
      const a = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8'));
      if (a && a.syncKey) SYNC_KEY = String(a.syncKey);
    }
  } catch (e) {
    logger.error('SYNC', `Could not read syncKey: ${e.message}`);
  }
  if (!SYNC_KEY) {
    SYNC_KEY = crypto.randomBytes(24).toString('hex');
    const a = { passcode: PASSCODE, syncKey: SYNC_KEY };
    fs.writeFileSync(AUTH_FILE, JSON.stringify(a, null, 2), 'utf8');
    logger.log('SYNC', 'Generated new syncKey (written to data/auth.json)');
  }
  syncKeyLoaded = true;
}

function requireSyncAuth(req, res, next) {
  // Header: Authorization: Bearer <syncKey>
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : String(req.query.key || '');
  if (SYNC_KEY && token && token === SYNC_KEY) return next();
  return res.status(401).json({ error: 'sync auth required' });
}

// ── Rate limiting for login attempts ─────────────────
// Simple in-memory rate limiter: max N failed attempts per IP per window.

const loginAttempts = new Map(); // ip -> { count, resetAt }

function checkLoginRateLimit(ip) {
  const now = Date.now();
  const record = loginAttempts.get(ip);
  if (!record || now > record.resetAt) {
    loginAttempts.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    return true;
  }
  if (record.count >= LOGIN_MAX_ATTEMPTS) return false;
  record.count++;
  return true;
}

function resetLoginRateLimit(ip) {
  loginAttempts.delete(ip);
}

// Purge expired entries every 5 minutes
setInterval(() => {
  const now = Date.now();
  for (const [ip, record] of loginAttempts) {
    if (now > record.resetAt) loginAttempts.delete(ip);
  }
}, 5 * 60 * 1000);

// ── Auth-related routes ──────────────────────────────

const noCache = { setHeaders: res => res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate') };

function mountAuthRoutes(app) {
  app.get('/login', (req, res) => {
    if (isAuthed(req)) return res.redirect('/');
    res.sendFile(path.join(ROOT, 'apps', 'web', 'public', 'login.html'), noCache);
  });

  app.get('/logout', (req, res) => {
    const tok = getCookie(req, 'tf_session');
    if (tok) { SESSION_TOKENS.delete(tok); delete sessionExpiry[tok]; }
    res.clearCookie('tf_session', { path: '/' });
    res.redirect('/login');
  });

  app.post('/api/login', (req, res) => {
    const ip = req.ip || req.connection.remoteAddress || 'unknown';
    if (!checkLoginRateLimit(ip)) {
      return res.status(429).json({ error: 'too many attempts, try again later' });
    }
    const { passcode } = req.body || {};
    if (String(passcode).trim() === PASSCODE) {
      resetLoginRateLimit(ip);
      const tok = newToken();
      SESSION_TOKENS.add(tok);
      sessionExpiry[tok] = Date.now() + TOKEN_TTL;
      res.setHeader('Set-Cookie', `tf_session=${tok}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(TOKEN_TTL / 1000)}`);
      return res.json({ ok: true });
    }
    return res.status(401).json({ error: 'wrong passcode' });
  });
}

// Boot: load passcode + syncKey from data/auth.json.
function init() {
  loadAuth();
  loadSyncKey();
}

module.exports = { init, loadAuth, loadSyncKey, isAuthed, requireApiAuth, requireSyncAuth, mountAuthRoutes };