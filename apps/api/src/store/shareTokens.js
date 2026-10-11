'use strict';

// Public share links. A property gets a single unguessable token; the token's
// public endpoints let anyone with the link view the optimized photos WITHOUT
// the passcode — this is what makes the WhatsApp "share link" path usable from
// any browser/device. Tokens persist to data/share-tokens.json so links survive
// restarts. shape: { "<propertyId>": { token, at } }

const crypto = require('crypto');
const fs = require('fs');
const { SHARE_TOKENS_FILE } = require('../config');
const { getProperties } = require('./properties');
const logger = require('../logger');

let shareTokens = {};

function loadShareTokens() {
  try {
    if (fs.existsSync(SHARE_TOKENS_FILE)) {
      const s = JSON.parse(fs.readFileSync(SHARE_TOKENS_FILE, 'utf8'));
      if (s && typeof s === 'object') shareTokens = s;
    }
  } catch (e) {
    logger.error('SHARE', `Could not read share-tokens.json: ${e.message}`);
  }
}

function saveShareTokens() {
  fs.writeFileSync(SHARE_TOKENS_FILE, JSON.stringify(shareTokens, null, 2), 'utf8');
}

function getShareToken(propId) {
  const hit = shareTokens[propId];
  if (hit && hit.token) return hit.token;
  const token = crypto.randomBytes(18).toString('hex');
  shareTokens[propId] = { token, at: new Date().toISOString() };
  saveShareTokens();
  return token;
}

function propByShareToken(token) {
  for (const id of Object.keys(shareTokens)) {
    if (shareTokens[id].token === token) {
      const prop = getProperties().find(p => p.id === id);
      if (prop) return prop;
    }
  }
  return null;
}

module.exports = { loadShareTokens, saveShareTokens, getShareToken, propByShareToken };