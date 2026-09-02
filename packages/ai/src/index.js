// TerraFlow Gallery — Hybrid LLM layer (name extraction / second opinion).
//
// DESIGN (hybrid + safe + free-tier conscious):
//  * The rule-based matcher in import.js stays the ONLY thing that auto-assigns
//    folders. The LLM NEVER auto-matches on its own and NEVER assigns photos.
//  * The LLM is used as a SECOND OPINION for the manual-review tier: it reads a
//    folder name + a property's owner/seller and tells us whether the person name
//    is actually present (catches names that aren't positioned first, Arabic name
//    variants, and transliterations my tokenizer misses).
//  * Results are CACHED to disk so repeated import runs don't re-bill the same
//    question, and capped per run to stay within free limits.
//  * Off by default: if data/llm-key.json is absent or empty, the whole layer is
//    inert and the import behaves exactly as rule-based only.

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..', '..');
const KEY_FILE = path.join(ROOT, 'data', 'llm-key.json');
const CACHE_FILE = path.join(ROOT, 'data', 'llm-cache.json');

let cfg = { enabled: false, baseUrl: '', model: '', apiKey: '', maxCallsPerRun: 20, timeoutMs: 20000 };
let cache = {};

function loadConfig() {
  try {
    if (fs.existsSync(KEY_FILE)) {
      const raw = JSON.parse(fs.readFileSync(KEY_FILE, 'utf8'));
      const key = String(raw.apiKey || raw.key || '').trim();
      if (raw.enabled !== false && key) {
        cfg = Object.assign(cfg, {
          enabled: true,
          baseUrl: raw.baseUrl || 'https://opencode.ai/inference/openai/v1',
          model: raw.model || 'big-pickle',
          apiKey: key,
          maxCallsPerRun: Number(raw.maxCallsPerRun) > 0 ? Number(raw.maxCallsPerRun) : 20,
          timeoutMs: Number(raw.timeoutMs) > 0 ? Number(raw.timeoutMs) : 20000,
        });
      } else if (raw.enabled === false) {
        cfg.enabled = false;
      }
    }
  } catch (_) { cfg.enabled = false; }
  try {
    if (fs.existsSync(CACHE_FILE)) cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
  } catch (_) { cache = {}; }
  return cfg;
}

function saveCache() {
  try { fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2), 'utf8'); } catch (_) {}
}

let callsThisRun = 0;

function resetBudget() { callsThisRun = 0; }

function isAvailable() { return cfg.enabled && !!cfg.apiKey; }

// Cache key from a stable signature of inputs (so identical questions hit cache).
function cacheKey(folderTokens, owner, seller) {
  return [String(folderTokens.join(' ')), String(owner || ''), String(seller || '')].join(' ||| ');
}

// Ask the opencode inference API for ONE folder-vs-owner judgement. Returns:
//   { match: boolean, reason: 'name_found'|'name_absent'|'error', extractedName?: string }
async function ask(folderName, owner, seller) {
  if (!isAvailable()) return { match: false, reason: 'disabled', extractedName: '' };
  if (callsThisRun >= cfg.maxCallsPerRun) return { match: false, reason: 'budget', extractedName: '' };
  callsThisRun++;

  const system = `You are a name-matching assistant for a real-estate photo gallery (Arabic, Algeria).
A property has a registered owner "USER" and seller "SELLER". A photo FOLDER has this name. Tell me whether the property owner's NAME appears in the folder name.

The owner's name may appear anywhere, possibly as a variant (أ/ا, ى/ي, ة/ه) or surname+surname ordering. A single TOO-common given name alone (محمد، عيسى، أحمد، سعيد، صالح، علي equivalent) is NOT enough to call it a match.
Reply ONLY with JSON: {"extractedName":"<the person name found in the folder, or empty string>","confidence":0.0-1.0}`;
  const user = `OWNER: ${owner || '(empty)'}
SELLER: ${seller || '(empty)'}
FOLDER: ${folderName}`;

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), cfg.timeoutMs) : null;
  try {
    const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(cfg.apiKey ? { 'Authorization': `Bearer ${cfg.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: cfg.model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        temperature: 0,
        max_tokens: 120,
        stream: false,
      }),
      signal: controller ? controller.signal : undefined,
    });
    if (!res.ok) {
      return { match: false, reason: `http_${res.status}`, extractedName: '' };
    }
    const data = await res.json();
    const text = (data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
    let parsed = { extractedName: '', confidence: 0 };
    try {
      const start = text.indexOf('{');
      const end = text.lastIndexOf('}');
      if (start !== -1 && end !== -1) parsed = JSON.parse(text.slice(start, end + 1));
    } catch (_) {}
    const name = String(parsed.extractedName || '').trim();
    const conf = Math.max(0, Math.min(1, Number(parsed.confidence) || 0));
    return {
      match: name.length > 0 && conf >= 0.7,
      reason: name.length ? 'name_found' : 'name_absent',
      extractedName: name,
      confidence: conf,
    };
  } catch (e) {
    return { match: false, reason: 'error', extractedName: '' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Cached wrapper: check disk cache first, then call, then cache result.
async function analyze(folderName, owner, seller, folderTokens) {
  const key = cacheKey(folderTokens || [], owner, seller);
  if (cache[key]) {
    // A cached answer is reused — it never re-bills or re-counts budget.
    return cache[key];
  }
  const result = await ask(folderName, owner, seller);
  if (result && result.reason !== 'disabled' && result.reason !== 'budget' && result.reason !== 'http_5' && result.reason !== 'error') {
    cache[key] = result;
    saveCache();
  }
  return result;
}

module.exports = { loadConfig, resetBudget, isAvailable, analyze, getConfig: () => cfg };