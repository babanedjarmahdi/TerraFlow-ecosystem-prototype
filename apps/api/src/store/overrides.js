'use strict';

// Manual overrides ledger — persists human edits + newly-added properties so
// import.js re-applies them on top of the fresh Excel import every run.
// shape: { edits: { "<propId>": { "<field>": value, ... } }, added: [ <propRecord> ],
//         remove: [ "<propId>" ], folderClaims: [ "<folder path>" ],
//         unmatch: [ "<propId>" ] }

const fs = require('fs');
const { OVERRIDES_FILE } = require('../config');

function readOverrides() {
  try {
    if (fs.existsSync(OVERRIDES_FILE)) {
      const o = JSON.parse(fs.readFileSync(OVERRIDES_FILE, 'utf8'));
      return {
        edits: o.edits || {},
        added: Array.isArray(o.added) ? o.added : [],
        remove: Array.isArray(o.remove) ? o.remove : [],
        folderClaims: Array.isArray(o.folderClaims) ? o.folderClaims : [],
        unmatch: Array.isArray(o.unmatch) ? o.unmatch : [],
      };
    }
  } catch (_) {}
  return { edits: {}, added: [], remove: [], folderClaims: [], unmatch: [] };
}

function writeOverrides(o) {
  fs.writeFileSync(OVERRIDES_FILE, JSON.stringify(o, null, 2), 'utf8');
}

// Record a field edit so it survives the next import.
function recordEdit(propId, field, value) {
  const o = readOverrides();
  if (!o.edits[propId]) o.edits[propId] = {};
  if (value === undefined) delete o.edits[propId][field];
  else o.edits[propId][field] = value;
  if (Object.keys(o.edits[propId]).length === 0) delete o.edits[propId];
  writeOverrides(o);
}

module.exports = { readOverrides, writeOverrides, recordEdit };