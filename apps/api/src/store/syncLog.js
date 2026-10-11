'use strict';

// Append-only sync log persisted to data/sync-log.json, capped to the most
// recent N entries (in memory AND on disk).

const fs = require('fs');
const { SYNC_LOG_FILE, SYNC_LOG_CAP } = require('../config');

const syncLog = [];

function loadSyncLog() {
  try {
    if (fs.existsSync(SYNC_LOG_FILE)) {
      const l = JSON.parse(fs.readFileSync(SYNC_LOG_FILE, 'utf8'));
      if (Array.isArray(l)) syncLog.splice(0, syncLog.length, ...l);
    }
  } catch (_) {}
}

function appendSyncLog(entry) {
  syncLog.push(entry);
  if (syncLog.length > SYNC_LOG_CAP) syncLog.splice(0, syncLog.length - SYNC_LOG_CAP);
  try {
    fs.writeFileSync(SYNC_LOG_FILE, JSON.stringify(syncLog, null, 2), 'utf8');
  } catch (_) {}
}

function getSyncLog() {
  return syncLog;
}

module.exports = { loadSyncLog, appendSyncLog, getSyncLog };