'use strict';

// Branch registry — persisted to data/branches.json.
// Central branch is seeded on first boot; sync agents auto-register on arrival.

const fs = require('fs');
const { BRANCHES_FILE, DEFAULT_BRANCH } = require('../config');
const logger = require('../logger');

let branches = [];

function loadBranches() {
  try {
    if (fs.existsSync(BRANCHES_FILE)) {
      const b = JSON.parse(fs.readFileSync(BRANCHES_FILE, 'utf8'));
      if (Array.isArray(b)) branches = b;
    }
  } catch (e) {
    logger.error('SYNC', `Could not read branches: ${e.message}`);
  }
  if (!branches.some(b => b.id === DEFAULT_BRANCH.id)) {
    branches.push({ id: DEFAULT_BRANCH.id, name: DEFAULT_BRANCH.name, firstSeenAt: new Date().toISOString() });
    saveBranches();
    logger.log('SYNC', `Seeded default branch ${DEFAULT_BRANCH.id}`);
  }
}

function saveBranches() {
  fs.writeFileSync(BRANCHES_FILE, JSON.stringify(branches, null, 2), 'utf8');
}

// Registered branches (branchId -> branch record). If a branch is unknown and
// its payload carries a name, we auto-register it — keeps the MVP frictionless.
function registerBranch(branchId, branchName) {
  const existing = branches.find(b => b.id === branchId);
  if (!existing) {
    branches.push({ id: branchId, name: branchName || branchId, firstSeenAt: new Date().toISOString() });
  } else if (branchName && existing.name !== branchName) {
    existing.name = branchName;
  }
  saveBranches();
}

function getBranches() {
  return branches;
}

module.exports = { loadBranches, saveBranches, registerBranch, getBranches };