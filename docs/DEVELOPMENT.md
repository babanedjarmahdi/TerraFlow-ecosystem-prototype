# Development

## Requirements

* Node.js ≥ 18 (developed on v24). No build step, no TypeScript.

## Hello world

```bash
npm install
npm start                      # :3001
npm run watch                  # importer (separate terminal, optional)
```

Open http://localhost:3001 → login (passcode in `data/auth.json`, default `2026`).

For a throwaway instance that doesn't touch the live data or photos:

```powershell
$env:TF_DATA_DIR = "$env:TEMP\tf-dev-data"
$env:TF_PHOTO_ROOT = "$env:TEMP\tf-dev-photos"   # pre-create + drop some .jpg
$env:PORT = 3002
node apps/api/src/server.js
```

## Verify

```bash
npm run check     # syntax-check every server/routes/store file
npm test          # hermetic unit tests (node:test) — never touches live data
 npm run smoke    # E2E against a running server
```

Smoke needs a live server + `BASE`:

```powershell
$env:PORT=3002; Start-Process node apps/api/src/server.js
$env:BASE='http://127.0.0.1:3002'; node test/smoke.js
Stop-Process -Id <pid>
```

PowerShell tip: the bash `workdir` parameter is unreliable with spaces — always
`Set-Location` first. Long exact-match `Edit` operations against old monolith
files failed on CRLF/Unicode drift; use line-range node scripts (see
`C:\Users\USER\AppData\Local\Temp\opencode\strip.js`).

## Layout conventions

* **State lives in `store/*`** — one module per topic, JSON-backed, no globals.
  `properties.js` must keep the stable-array contract (splice in place) or the
  SSE/SSE-listener and every route capture break.
* **Routes** — `routes/*.js` export `register(app)`. No business logic outside;
  stores own state, `media.js`/`images.js` own bytes.
* **New endpoints** — add to the matching route module; update `docs/API.md` and
  `docs/openapi.yaml`.
* **Errors** — throw/next `HttpError(status, message)`; the central handler in
  `errors.js` formats `{error}`. Wrap async handlers with `asyncRoute`.
* **No comments rule** — schema notes only where they encode behavior (status
  whitelist, TTLs); keep code self-documenting.
* **Environment** — every path must come from `config.js`; never hard-code a
  file path inside a route/store. Add an env override when a new knob appears.

## Testing rules

* Unit tests are hermetic: `TF_DATA_DIR` / `TF_PHOTO_ROOT` point at
  `os.tmpdir()` copies. Never write to the live `data/`.
* New store modules → `test/unit/<topic>.test.js`.
* `npm run verify` runs `check` + `test`. Run it before asking for review.

## Frontend

`apps/web/public/` is plain HTML/JS/CSS served with `Cache-Control: no-cache`
(revalidates — no stale JS). Edits are picked up on refresh; no bundler.

## Known landmines

* `start-tunnel.cmd` no longer exists — the Funnel/tunnel.ps1 stack replaced it.
  Do not reintroduce stale trycloudflare URLs; read `data/gallery-config.json`.
* `apps/web/public/app.js` and `apps/api/src/app.js` share a filename — don't
  confuse them when editing.
* The "other engine" on :3000 (`AppData\Local\TerraFlow`) is out of scope.