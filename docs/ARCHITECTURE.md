# TerraFlow Gallery — Architecture

Mirrors the conventions of the TerraFlow Engine monorepo: **thin adapter (API) +
static presentation (Web) + reusable packages (ingest, ai) + `data/` as the single
source of truth + `docs/` for the record**.

## Layout

```
apps/api/src/server.js      Express REST API + session auth + photo serving
apps/api/src/server.js ──►  serves the static app from apps/web/public
apps/web/public/            index.html, login.html, app.js, style.css (RTL Arabic)
packages/ingest/src/        import (Excel -> JSON) + name-first folder matcher (CLI)
packages/ai/src/            hybrid LLM second-opinion wrapper (opencode inference)
scripts/                    start.cmd · start-tunnel.cmd · show-url.cmd · change-passcode.cmd
data/                       RUNTIME STATE — the single source of truth (git-ignored)
docs/                       this document set
```

## Data flow

```
Excel (per branch; branch-sources.json)
   │  read-only
   ▼
packages/ingest --match--> data/properties.json          (source of truth)
   │  (rule-based, name-first; folders exclusive)            ▲
   ▼  optional second opinion                                │
packages/ai  ──(cached, capped, never assigns)──> review    │ overrides.json
                                                             │  (manual add/edit)
apps/api  ──serve──>  browser gallery                         │
   ▲                        │ manual folder assign / add/edit │
   └────────────────────────┴── manual-matches.json / overrides.json
```

- **Single source of truth** = `data/properties.json`. The API reads it; the importer
  writes it; the browser never writes it directly.
- **Multi-branch barrier**: a branch's properties may only claim photo folders under
  that branch's own photo root. Adding a branch = one entry in `data/branch-sources.json`.
- **Durability across re-imports**: manual additions live in `overrides.json` (`added`),
  manual edits in `overrides.json` (`edits`), and photo pins in `manual-matches.json`.
  `packages/ingest` re-applies all three after every Excel import.

## Principles (inherited from TerraFlow Engine)

1. **Rule-based matching is the only auto-assigner.** The LLM never assigns photos.
2. **Exclusive folders.** A folder is claimed by exactly one property; assigning
   releases the previous claimant.
3. **Manual > machine.** Auto only above a high-confidence threshold; everything else
   is surfaced for review.
4. **Never overwrite the source.** Excel is read-only to this product.
5. **Path traversal is blocked.** Photo folders are resolved and validated against the
   configured photo root.
6. **Reduce cognitive load.** Features ship only if they save the user time.

## Design system

The UI uses the same dark, minimal, premium design language as the Engine
(`apps/web/public/style.css`): a near-black surface with a cyan→blue accent gradient
(`#22d3ee → #3b82f6`), radial ambient glows, glassy elevated surfaces, RTL Arabic
layout, and a TerraFlow "flow" mark.

| Token | Value | Usage |
|---|---|---|
| `--bg` | `#0a0b0f` | App background |
| `--surface` | `rgba(255,255,255,0.028)` | Glassy cards |
| `--text` | `#f2f4f8` | Primary text |
| `--accent` | `#22d3ee` | Cyan accent |
| `--accent-2` | `#3b82f6` | Blue accent |
| `--accent-grad` | linear-gradient(135deg, #22d3ee, #3b82f6) | Buttons / highlights |
| `--success/--warning/--error` | `#34d399 / #fbbf24 / #f87171` | Status |