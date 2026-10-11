'use strict';

// Manual folder pin between a property and a photo folder. Persisted to
// data/manual-matches.json so the daily import re-applies it.
// format: { "<propertyId>": "<folder path>" }

const fs = require('fs');
const { MANUAL_MATCHES_FILE } = require('../config');

function readManualMatches() {
  try {
    if (fs.existsSync(MANUAL_MATCHES_FILE)) return JSON.parse(fs.readFileSync(MANUAL_MATCHES_FILE, 'utf8'));
  } catch (_) {}
  return {};
}

function writeManualMatches(m) {
  fs.writeFileSync(MANUAL_MATCHES_FILE, JSON.stringify(m, null, 2), 'utf8');
}

module.exports = { readManualMatches, writeManualMatches };