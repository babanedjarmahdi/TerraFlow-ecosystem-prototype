# Architecture

## Overview

TerraFlow Gallery is a single-process, JSON-file-backed Node.js Express app. It
serves a static frontend (no build step) plus a JSON API, and it watches
`data/properties.json` so the daily Excel import is reflected live without a
restart.

```
Excel (.xlsx)
   │  packages/ingest (--watch)
   ▼                  │ rewrites files
data/properties.json ◄┘
   │ fs.watch + 1.5s poll   (app.js reload monitor)
   ▼
routes/gallery.js  ─── ───>  store/properties.js (stable in-memory array)
        │                         │ setDbListener
        │                         ▼
        └─ frontend (apps/web) ◄─ routes/admin.js /api/events (SSE broadcast)
```

## Process model

* One `node apps/api/src/server.js` process owns the HTTP listener (:3001) and
  all in-memory state. On boot it runs `prewarmCache()` (generates JPEG variants
  for covers) and `purgeExpiredTrash()` (30-day retention).
* The import pipeline (`packages/ingest --watch`) is a separate process that only
  writes `data/*.json`. The API picks changes up via the reload monitor and
  pushes SSE notifications to every connected browser tab.
* A scheduled task at logon runs the watchdogs under `scripts/autostart/`:
  `server.ps1` (restart :3001 if it dies), `import-watch.ps1`, `tunnel.ps1`.

## Module responsibilities

| Module                | Owns                                                        |
|-----------------------|-------------------------------------------------------------|
| `config.js`           | all file paths & tunables; `TF_DATA_DIR`, `TF_PHOTO_ROOT`, `PORT`, `GALLERY_PUBLIC_URL` env overrides |
| `store/properties.js` | the live property array (stable reference), load/save, 5-min capped backups |
| `store/branches.js`   | branch registry + default branch seed                        |
| `store/trash.js`      | soft-delete ledger + purge logic (autoPurged counts items)   |
| `store/overrides.js`  | durable manual-edit ledger (edits/removes/added)             |
| `store/syncLog.js`    | ring-buffer sync log (cap 500)                               |
| `store/shareTokens.js`| one-time share tokens per property                           |
| `store/manualMatches.js` | durable photo-folder ↔ property pins                      |
| `media.js`            | size aliases, traversal-safe file resolution, ETag/304 + immutable caching, photo stamp |
| `images.js`           | sharp-based `sm/md/lg` JPEG variants (shared with scripts)   |
| `photoTree.js`        | recursive folder walking, priority folders, relative lists  |
| `auth.js`             | passcode sessions (cookie), sync-key bearer auth, rate limiting |
| `routes/*`            | HTTP surface; each `register(app)`                           |
| `app.js`              | middleware, security headers, request logging, 404 + central `errorHandler` |

## Key invariants

* **Stable array reference** — `store/properties.js` mutates a single array in
  place (splice). Every module captures `getProperties()` once; a reload swaps
  content, never the reference.
* **Error shape** — API errors are `{ error: <message> }`; `errors.js`
  `errorHandler` keeps `>=500` responses logged with stack. Express-4 async
  handlers are wrapped with `asyncRoute` (routes that `await` use it directly).
* **Photo resolution** — `resolvePhotoFile()` blocks traversal outside the photo
  root; variants fall back to original bytes on decode failure (corrupt HEIC).
* **HTTP caching** — versioned photo URLs (`?v=<photoStamp>`) are served
  `immutable`; non-versioned responses revalidate via ETag/304.
* **Thumb aliases** — `thumb→sm`, `web→md`; default `md`.
* **Share privacy** — `visibility=private` returns 404 on public share routes.
* **Status whitelist** — `متوفر | محجوز | مباع | للإيجار | مؤرشف | متاح`; invalid
  status on PATCH falls back to `متوفر`.

## Boot order (app.js)

1. middleware (security headers, request logging, json, static)
2. `/` gate → indexed HTML with injected `GALLERY_PUBLIC_URL`
3. auth routes, then gallery / photo / share / sync / admin modules
4. terminal `notFound` + `errorHandler`
5. boot loads (`loadProperties`, `initAuth`, `loadBranches`, `loadSyncLog`,
   `loadShareTokens`)
6. reload monitor (poll + fs.watch) and branchId migration