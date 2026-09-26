#!/usr/bin/env node
// TerraFlow Gallery — Safe Property Deduplication
// Groups properties by owner+type+area and merges duplicates safely.
// Creates a backup before making changes.
// Usage: node scripts/safe-dedup.js [--dry-run]

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const PROPERTIES_FILE = path.join(DATA_DIR, 'properties.json');
const OVERRIDES_FILE = path.join(DATA_DIR, 'overrides.json');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');

const DRY_RUN = process.argv.includes('--dry-run');

function normAr(s) {
  return String(s || '').toLowerCase()
    .replace(/[\u064B-\u0652\u0640]/g, '')
    .replace(/[أإآا]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim();
}

function readProps() {
  try {
    return JSON.parse(fs.readFileSync(PROPERTIES_FILE, 'utf8'));
  } catch (e) {
    console.error('Could not read properties.json:', e.message);
    process.exit(1);
  }
}

function writeProps(props) {
  fs.writeFileSync(PROPERTIES_FILE, JSON.stringify(props, null, 2), 'utf8');
}

function readOverrides() {
  try {
    return JSON.parse(fs.readFileSync(OVERRIDES_FILE, 'utf8'));
  } catch (e) {
    return { edits: {}, added: [], remove: [], folderClaims: [] };
  }
}

function writeOverrides(ov) {
  fs.writeFileSync(OVERRIDES_FILE, JSON.stringify(ov, null, 2), 'utf8');
}

function backup() {
  if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(BACKUP_DIR, `properties-pre-dedup-${ts}.json`);
  fs.copyFileSync(PROPERTIES_FILE, dest);
  console.log(`Backup created: ${dest}`);
  return dest;
}

// Score a property for canonical selection (higher = better)
function canonicalScore(p) {
  let score = 0;
  // Has photos is highest priority
  if (p.photosDir) score += 1000;
  // Has manual pin
  if (p.matchManual) score += 500;
  // Has owner name
  if (p.owner && p.owner.trim()) score += 100;
  // Has phone
  if (p.phone && p.phone.trim()) score += 50;
  // Has location (non-coordinate)
  if (p.location && !/^[\d.,\s]+$/.test(p.location.trim())) score += 30;
  // Has notes/description
  if (p.notes && p.notes.trim()) score += 20;
  // Has price
  if (p.priceNum && p.priceNum > 0) score += 20;
  // Prefer clean IDs (no @, A-E suffixes)
  if (/^[A-Z]\d+[A-Z]?$/.test(p.id)) score += 10;
  // Penalize IDs with @ suffix (duplicates)
  if (p.id.endsWith('@')) score -= 50;
  // Penalize IDs with letter suffixes (A, B, C, D, E)
  if (/[A-E]$/.test(p.id) && /\d+[A-E]$/.test(p.id)) score -= 30;
  // Prefer older listedAt (first listed)
  if (p.listedAt) {
    const days = Math.floor((Date.now() - Date.parse(p.listedAt)) / 86400000);
    score += Math.min(days, 100); // Cap at 100 days bonus
  }
  return score;
}

// Merge fields from duplicate into canonical
function mergeFields(canonical, duplicate) {
  const mergeable = [
    'owner', 'seller', 'phone', 'notes', 'description', 'propertyName',
    'priceOriginal', 'priceNum', 'priceType', 'location', 'area',
    'saleDate', 'coords', 'googleMapsUrl', 'googleEarthUrl',
    'listedAt', 'dateAdded', 'status',
  ];
  
  let merged = 0;
  for (const field of mergeable) {
    const dupVal = duplicate[field];
    const canVal = canonical[field];
    
    // Skip if duplicate has no value
    if (dupVal === undefined || dupVal === null || dupVal === '') continue;
    
    // Keep canonical if it has a value
    if (canVal !== undefined && canVal !== null && canVal !== '') {
      // But prefer longer/more complete values for text fields
      if (typeof dupVal === 'string' && typeof canVal === 'string') {
        if (dupVal.length > canVal.length * 1.5 && field !== 'status') {
          canonical[field] = dupVal;
          merged++;
        }
      }
      continue;
    }
    
    // Use duplicate's value if canonical has none
    canonical[field] = dupVal;
    merged++;
  }
  
  // Preserve photo assignment from duplicate if canonical has none
  if (!canonical.photosDir && duplicate.photosDir) {
    canonical.photosDir = duplicate.photosDir;
    if (duplicate.matchManual) canonical.matchManual = true;
    merged++;
  }
  
  // Preserve the earlier listedAt
  if (duplicate.listedAt && canonical.listedAt) {
    if (duplicate.listedAt < canonical.listedAt) {
      canonical.listedAt = duplicate.listedAt;
      merged++;
    }
  }
  
  return merged;
}

function main() {
  console.log('=== TerraFlow Safe Deduplication ===');
  console.log('');
  
  const props = readProps();
  console.log(`Total properties: ${props.length}`);
  
  // Group by owner+type+area
  const groups = {};
  props.forEach(x => {
    const owner = normAr(x.owner);
    const type = normAr(x.type);
    const area = x.area;
    if (!owner || !type) return;
    const areaKey = area ? Math.round(area / 10) * 10 : 0;
    const key = owner + '|' + type + '|' + areaKey;
    if (!groups[key]) groups[key] = [];
    groups[key].push(x);
  });
  
  // Find duplicates
  const dupGroups = Object.entries(groups).filter(([k, v]) => v.length >= 2);
  console.log(`Duplicate groups: ${dupGroups.length}`);
  
  let totalMerged = 0;
  const removedIds = [];
  const mergedProps = [];
  const canonicalRefs = new Set(); // object identity of canonicals we keep
  const groupMemberRefs = new Set(); // object identity of every group member (canonical + dupes)
  
  // Process each group
  for (const [key, group] of dupGroups) {
    // Sort by canonical score (highest first)
    group.sort((a, b) => canonicalScore(b) - canonicalScore(a));
    
    const canonical = group[0];
    const duplicates = group.slice(1);
    
    // Merge duplicates into canonical
    for (const dup of duplicates) {
      const merged = mergeFields(canonical, dup);
      totalMerged += merged;
      removedIds.push(dup.id);
      groupMemberRefs.add(dup);
    }
    
    canonicalRefs.add(canonical);
    groupMemberRefs.add(canonical);
    mergedProps.push(canonical);
  }
  
  // Keep only properties that were in no duplicate group (canonicals are re-added
  // once below via mergedProps). Filter by object identity — an id-based filter
  // would drop the canonical AND the merged copy (double-push bug).
  const finalProps = props.filter(p => !groupMemberRefs.has(p));
  finalProps.push(...mergedProps);
  
  console.log('');
  console.log(`Properties to remove: ${removedIds.length}`);
  console.log(`Fields merged: ${totalMerged}`);
  console.log(`Final property count: ${finalProps.length}`);
  console.log('');
  
  if (DRY_RUN) {
    console.log('DRY RUN — no changes made');
    console.log('');
    console.log('Would remove IDs:');
    removedIds.forEach(id => console.log('  ', id));
    return;
  }
  
  // Backup before changes
  backup();
  
  // Write updated properties
  writeProps(finalProps);
  console.log('Properties updated');
  
  // Add removed IDs to overrides suppression list
  const overrides = readOverrides();
  if (!overrides.remove) overrides.remove = [];
  for (const id of removedIds) {
    if (!overrides.remove.includes(id)) {
      overrides.remove.push(id);
    }
  }
  writeOverrides(overrides);
  console.log('Overrides updated with removed IDs');
  
  console.log('');
  console.log('Deduplication complete');
}

main();
