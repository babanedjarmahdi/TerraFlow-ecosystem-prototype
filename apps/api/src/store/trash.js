'use strict';

// Trash (soft delete + 30-day restore). Removed properties are kept in
// trash.json with a deletion timestamp; after 30 days they are purged for good.
// Restoring within the window puts them back with a new manual override so the
// daily import does not resurrect an Excel row we deliberately removed.
// shape: { removed: [ { deletedAt, prop, ... } ], autoPurged: n }

const fs = require('fs');
const { TRASH_FILE, TRASH_KEEP_MS } = require('../config');
const logger = require('../logger');

function readTrash() {
  try {
    if (fs.existsSync(TRASH_FILE)) {
      const t = JSON.parse(fs.readFileSync(TRASH_FILE, 'utf8'));
      return { removed: Array.isArray(t.removed) ? t.removed : [], autoPurged: t.autoPurged || 0 };
    }
  } catch (_) {}
  return { removed: [], autoPurged: 0 };
}

function writeTrash(t) {
  fs.writeFileSync(TRASH_FILE, JSON.stringify(t, null, 2), 'utf8');
}

function purgeExpiredTrash() {
  const t = readTrash();
  const now = Date.now();
  const before = t.removed.length;
  const alive = t.removed.filter(r => now - Date.parse(r.deletedAt) < TRASH_KEEP_MS);
  if (alive.length !== before) {
    const purged = before - alive.length;
    t.removed = alive;
    t.autoPurged = (t.autoPurged || 0) + purged; // counts purged items, not purge rounds
    writeTrash(t);
    logger.log('TRASH', `Purged ${purged} expired items (retained ${alive.length})`);
  }
}

module.exports = { readTrash, writeTrash, purgeExpiredTrash };