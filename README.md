# TerraFlow Gallery

**From Excel spreadsheets to a browsable, photo-matched real-estate gallery — without retyping anything.**

TerraFlow Gallery is an internal (office‑only) tool that imports property rows from an
agency's Excel workbook into a central catalog, automatically matches each property to
its photo folder by **owner name (name‑first)**, and serves a responsive Arabic
(RTL) gallery with photo viewing, manual folder assignment, and add/edit that survives
daily re-imports.

> **It is a companion product in the TerraFlow family**, sharing the same design
> language and engineering conventions as the [TerraFlow Engine](https://github.com/anomalyco/opencode):
> thin API, single source of truth, safe manual-over-machine behaviour, dark premium UI.

- Single source of truth: `data/properties.json` (git‑ignored; contains personal data).
- Import: Excel → canonical JSON, multi-branch aware, duplicate-safe (id de‑dup).
- Matching: name-first weighted scorer; folders are exclusive (never double-booked).
- Human in the loop: auto-only at high confidence, everything else → manual review.
- Optional hybrid LLM second opinion (opencode free inference) — never auto-assigns.

See `docs/ARCHITECTURE.md` for the layout, `docs/DATA_MODEL.md` for the schema and
matching rules, and `docs/API.md` for the REST surface.

## Product structure

```
apps/api/            Express REST API + session auth (thin adapter)
apps/web/            Static frontend (HTML/CSS/JS, RTL Arabic) served by the API
packages/ai/         Hybrid LLM second-opinion layer (opencode inference, cached, capped)
packages/ingest/     Excel -> properties.json import + name-first photo-folder matcher
scripts/             .cmd helpers (start, tunnel, show-url, change-passcode) + autostart watchdogs
data/                Runtime state (properties, auth, overrides …) — git-ignored
docs/                Architecture, data model, API reference
```

## Quick start

```bash
npm install                 # install dependencies
npm run start               # serve API + gallery on http://localhost:3001
npm run import              # one-shot: Excel -> properties.json (build/refresh)
npm run watch               # re-run import whenever the photo folder changes
scripts/start-tunnel.cmd    # (optional) open it to the internet via Cloudflare
```

Login with the passcode in `data/auth.json` (default `2026`, change with
`scripts/change-passcode.cmd`).

## Auto-start (runs on every Windows logon)

TerraFlow Gallery starts itself each time the PC logs in so it is **always running** —
the gallery server (`:3001`), the public Cloudflare tunnel, and the Excel/photo import
watcher each run under a light **watchdog** that restarts them if they ever crash.

- Launchers are places in your startup folder:
  `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\TFGallery-*.cmd`
- Each launcher runs a hidden PowerShell watchdog in `scripts/autostart/`:
  `server.ps1`, `tunnel.ps1`, `import-watch.ps1`.
- Watchdog logs are written to `data/*-auto.log`;
  the tunnel URL appears in `data/tunnel-url.txt`.

To **stop/disble** auto-start: delete the three `TFGallery-*.cmd` files from your
Startup folder (or remove their check from startup). To start everything manually at
any time, run the three `.cmd` launchers, or `scripts/start.cmd` + `start-tunnel.cmd`.

## Safety & privacy

- Everything under `data/` (including `llm-key.json`, employee passcode, and property PII)
  is git-ignored — never committed.
- The rule-based matcher is the **only** thing that auto-assigns folders; the LLM only
  surfaces review suggestions and never writes.
- Path traversal is blocked: photo folders are validated against the configured root.
- Photo folders are exclusive — assigning one releases it from the previous property.
- Upstream Excel is never overwritten; imports only read from it.

## API (condensed)

| Method | Route | Description |
|---|---|---|
| POST | `/api/login` | Session passcode login |
| GET | `/api/properties` | Catalog (237 properties) |
| GET/POST | `/api/properties/:id` / `/api/properties` | Property detail / create (with optional `photosDir`) |
| PATCH | `/api/properties/:id` | Edit (recorded in `overrides.json`) |
| GET | `/api/folders` | 217 photo folders + `claimedBy` + `photoCount` |
| POST/DELETE | `/api/properties/:id/photos` | Assign / unassign a photo folder |
| GET | `/api/photo/:propertyId/:filename` | Serve web/thumbnail image |
| GET | `/api/original/:propertyId/:filename` | Download the original |
| POST/PATCH | `/api/sync/properties[/:id]` | Branch sync agent upsert |

Full reference in [`docs/API.md`](docs/API.md).