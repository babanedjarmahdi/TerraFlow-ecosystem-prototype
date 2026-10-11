# TerraFlow Gallery — Project Status & Task Tracker

> **This is the living master checklist for TerraFlow Gallery.** It records every
> step, task and feature — done vs. not done — and is updated after **every**
> completed step, task or feature.

**Legend:** ✅ done · 🔄 in progress · ⏳ planned · ⛔ blocked · ⚠️ needs care

---

## 1. The plan — master checklist

### Objective
Deliver **TerraFlow Gallery** (port **3001**): a browser app to browse, match,
assign and manage property photos against the CRM Excel workbook, with a
name-first automatic matcher, manual folder assignment, edit/add persistence
across re-imports, and an optional hybrid LLM review aid.

### Part 1 — Library & Excel import loop ✅
- [x] `apps/api/src/server.js` — Express API. Session auth (passcode gate),
  serves static web from `apps/web/public/`, REST routes for properties /
  photos / folders / sync / branches.
- [x] Static UI in `apps/web/public/` (`index.html` gallery, `login.html` gate,
  `style.css`, `app.js`).
- [x] Excel import — `packages/ingest/src/index.js`: reads the workbook sheet
  `العقارات` (264 rows → 30 dup-id → **234 unique** local-central + 3 external =
  **237 props**), strips and normalizes Arabic data, persists
  `data/properties.json` (git-ignored).
- [x] Photo discovery — **217 photo folders** mapped under the photo root.

### Part 2 — Folder assignment (matching) ✅
- [x] Name-first matcher (import pass): weighted scoring
  `MATCH_W = {name:0.50, type:0.20, area:0.15, token:0.15}`;
  auto threshold 0.80; review band 0.40–0.45; name gate rejects when
  `nameScore < 0.5`; branch barrier enforced; folders used exclusively.
- [x] Manual folder assignment — `POST /api/photos/assign`:
  pick any folder for a property, releases the prior claimant, durable pin to
  `data/manual-matches.json`.
- [x] Folder **at property creation** — `POST /api/properties` accepts optional
  `photosDir` (validated under photo root, path-traversal safe) and assigns it
  exclusively; "＋ إضافة عقار" modal offers "📁 مجلد الصور (اختياري)" + "اختر مجلد".
- [x] Overrides re-applied on every re-import (user's picks survive).

### Part 3 — Edit & add persistence ✅
- [x] Inline edit of every property field.
- [x] Add property (new row persisted to `properties.json`; assigned folder
  pinned).
- [x] Both survive re-imports (manual-matches + overrides layered on top of
  fresh Excel data).

### Part 4 — Hybrid LLM review aid ✅ (graceful)
- [x] `packages/ai/src/index.js` — opencode inference wrapper (capped, cached,
  `data/llm-key.json` git-ignored).
- [x] Model locked to `big-pickle` (free). Provider re-probed this session:
  free `big-pickle`/`mimo-v2.5-free` → **429** rate-limited; user key → **401**.
  **Decision: scaffold degrades gracefully to rule-based** when the LLM is
  unavailable — the app never blocks on AI.

### Part 5 — Engine-style architecture (Pragmatic restructure) ✅
- [x] Mirrors `TerraFlow engine` conventions: `apps/api/src/server.js`,
  `apps/web/public/` (static), `packages/ai/` + `packages/ingest/` modules,
  `docs/`, `scripts/`.
- [x] Root `package.json` v0.2.0 with `workspaces:["packages/*"]`;
  scripts `start / api / import / watch / check`.
- [x] `@terraflow/ai` + `@terraflow/ingest` workspace package.json.
- [x] Helper launchers moved to `scripts/` (start, start-tunnel, show-url,
  change-passcode) with corrected `cd /d "%~dp0\.."` and `node apps\api\src\server.js`.
- [x] Verified restructured app: gallery server from new path, port 3001,
  health 237 props / 217 folders / 22 claimed; import watcher running; engine
  server (New folder (2), :3000) untouched.

### Part 6 — Design system (dark premium) ✅
- [x] Dark TerraFlow palette — `--bg:#0a0b0f`, accent gradient
  `#22d3ee → #3b82f6`, flow-arrow logo (chevron head + stem).
- [x] `login.html` — dark TerraFlow gate (gradient logo, ambient glows).
- [x] `index.html` — inline `.brand-logo` SVG, `.grad` "TerraFlow **Gallery**",
  flow-mark favicon, "＋ إضافة عقار" button.
- [x] `style.css` — `:root` flipped to dark palette (semantic var names kept),
  `::selection`, ambient body gradients, gradient `.btn-primary` /
  `.btn-edit.active` / `.filter-btn.active`, dark scrollbar, dark input/
  placeholder/notes, all hardcoded light colors converted.

---

## 2. Done log (chronological)

| Date | What | Files |
|---|---|---|
| (today) | **v52 — fix photo-card clickability.** `renderPhotoGallery`/`updateMainPhoto` referenced an **undefined `src`** (leftover from the blur-up change), so opening any property **with photos** (273 of 1215) threw a `ReferenceError` and the detail modal never appeared — those cards looked non-clickable. Pointed the "⬇ ويب" download at the `md` variant (`${md}`). | `apps/web/public/app.js`, `apps/web/public/index.html` |
| (today) | **v51 — JPEG variants + native share + gallery sort-by-date.** Photo variants switched WebP→JPEG (`sm 400` / `md 800` / `lg 1600`, `mozjpeg`, flattened); share button now opens the OS share sheet sending **originals** plus property info only (no owner/phone, no downloads); slideshow blur-up + `md` preload; gallery now renders **newest-first by `dateAdded`** (falls back to folder/listed date); also removed phantom `qaa-latn` keyboard (`HKCU\Keyboard Layout\Preload` `00002000` + its Substitute). Smoke 22/22, syntax OK. | `apps/web/public/app.js`, `apps/web/public/index.html`, `apps/api/src/images.js`, `apps/api/src/routes/{photo,share}.js`, `docs/*` |
| (today) | **Design polish (dark premium)** — converted remaining hardcoded light colors: gradient `.btn-primary` + glow hover, `--accent-grad` button text `#04121a`, branch active → `--accent-light`, dark scrollbar (`scrollbar-color` + thin webkit), `.no-photos-placeholder` dark gradient, edit-focus glow → cyan, `.internal-notes` border dark-amber, added `--input-bg`/`--accent-soft` to `:root`, folder-search input dark + focus ring. Added `docs/STATUS.md`. Server restarted (PID 18340) serving new static; `/login` 200 with logo, `/style.css` 200 dark vars. | `apps/web/public/style.css`, `docs/STATUS.md` |
| (today) | **Restructure executed (Pragmatic)** — moved `server.js` → `apps/api/src/server.js` (added `ROOT`, static serves `apps/web/public/`), `public/*` → `apps/web/public/`, `import.js`→`packages/ingest/src/index.js`, `llm.js`→`packages/ai/src/index.js`; rewrote root `package.json` v0.2.0 (workspaces, scripts) + `@terraflow/ai`/`@terraflow/ingest`; scripts to `scripts/`; docs `README.md`, `docs/ARCHITECTURE.md`, `docs/DATA_MODEL.md`, `docs/API.md`, `docs/DESIGN.md`. Gallery server new path PID 18768, health verified. | structure, docs |
| (earlier) | **Folder-at-creation task** — full + tested: `POST /api/properties` optional `photosDir` (validated, releases prior claimant, `matchManual:true`, durable pin); add modal "📁 مجلد الصور (اختياري)" + "اختر مجلد"; `addPropertyFolder` state, `_pickerContext`, `openAddFolderPicker`, mode-aware `renderFolderPicker`/`assignFolder`; `.folder-picked` CSS. API-tested: created `N1` exclusive claim; cleaned fully (238→237 props, manual-matches empty). | `apps/api/src/server.js`, `apps/web/public/{index.html,app.js,style.css}` |

---

## 3. In progress (current)

- ✅ **Design + restructure complete.**
- ✅ **JPEG variants + native-share + sort-by-date shipped (v51)** — see Done log.
- 🔄 **Cache warm**: `photo-migrate.js` warmed sm/md ≈7464 and lg ≈7153 of ~7594;
  any remaining `lg` is generated on demand by `ensureVariant`.
- 🔄 **Ready to commit** — next step is to ask the user how to scope the commit
  (dedicated gallery repo vs. the parent `CRM_PRO` repo) and create it under the
  name **"TerraFlow Gallery"** (keep `data/` + `.env` git-ignored).
- ⛔ **LLM live confirmations blocked** — external 429/401 (transient, not
  locally resolvable). App degrades gracefully to rule-based.

## 4. Security notes

- `.gitignore` ignores all `data/` + `.env` — protects `llm-key`, passcode
  (currently `2026`), `syncKey`, and customer PII. No keys in any tracked `.js`.