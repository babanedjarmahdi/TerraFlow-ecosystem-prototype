'use strict';

// In-memory property DB backed by data/properties.json.
// IMPORTANT: the array reference is stable — loadProperties() mutates the array
// in place (splice) so any module holding getProperties() keeps seeing live data
// even after an auto-reload swaps in newly-imported rows.

const fs = require('fs');
const path = require('path');
const { PROPERTIES_FILE, BACKUP_DIR } = require('../config');
const logger = require('../logger');

const properties = [];
let lastBackupAt = 0;
let dbListener = null;

// Optional callback fired after every saveProperties() so the server can push
// live DB-change events (SSE) to connected browser tabs.
function setDbListener(fn) {
  dbListener = fn;
}

function getProperties() {
  return properties;
}

function loadProperties() {
  if (fs.existsSync(PROPERTIES_FILE)) {
    const parsed = JSON.parse(fs.readFileSync(PROPERTIES_FILE, 'utf8'));
    properties.splice(0, properties.length, ...parsed);
    logger.log('DB', `Loaded ${properties.length} properties`);
  } else {
    logger.error('DB', 'properties.json not found. Run: node import.js');
    properties.splice(0, properties.length);
  }
}

function notifyDbChange() {
  if (dbListener) dbListener();
}

function saveProperties() {
  // At most one timestamped backup every 5 minutes — every PATCH/DELETE used to
  // write a new file and data/backups/ grew without bound.
  const now = Date.now();
  if (fs.existsSync(PROPERTIES_FILE) && now - lastBackupAt > 5 * 60 * 1000) {
    try {
      if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      fs.copyFileSync(PROPERTIES_FILE, path.join(BACKUP_DIR, `properties-${ts}.json`));
      lastBackupAt = now;
      // Keep only the newest 50 backups.
      const old = fs.readdirSync(BACKUP_DIR)
        .filter(f => /^properties-.*\.json$/.test(f))
        .sort();
      while (old.length > 50) {
        fs.unlinkSync(path.join(BACKUP_DIR, old.shift()));
      }
    } catch (e) {
      logger.error('DB', `backup failed: ${e.message}`);
    }
  }
  fs.writeFileSync(PROPERTIES_FILE, JSON.stringify(properties, null, 2), 'utf8');
  notifyDbChange();
}

module.exports = { getProperties, loadProperties, saveProperties, setDbListener };