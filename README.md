# TerraFlow Gallery

Internal real-estate photo gallery for a small real-estate office. Shows property
listings with their photos, supports manual edits, soft-delete + restore, photo
uploads, WhatsApp share links, and optional branch-sync between offices.

Data lives in plain JSON files (no database). Photos are a flat folder tree on a
local drive. The whole stack is zero-install Node.js — run it, and it works.

## Quick start

```bash
npm install
npm start          # serves on :3001
```

Open http://localhost:3001 → login with the passcode in `data/auth.json`
(default passcode `2026`, changed with `scripts/change-passcode.cmd`).

Public access (optional): the gallery advertises the URL in
`data/gallery-config.json` (`publicUrl`). This machine publishes that URL via a
Tailscale Funnel (`tailscale funnel --bg 3001`); `scripts/tunnel.ps1` watchdog
also keeps a Cloudflare quick tunnel as a backup.

## Layout

```
apps/api/src/        Express server (the whole API + pages)
  server.js          entry point — boots the listener
  app.js             middleware stack + route mounting + boot loads
  config.js          single source of truth for paths/tunables (env-overridable)
  auth.js            passcode sessions, sync-key auth, login rate limiting
  errors.js          HttpError / asyncRoute / 404 / central error handler
  media.js           photo resolution, caching, HTTP serving
  images.js          responsive WebP variant generation (sharp)
  multipart.js       zero-dep multipart parser for photo uploads
  photoTree.js       photo folder walking + listing helpers
  store/             per-topic JSON state modules (properties, trash, …)
  routes/            route modules (gallery, photo, share, sync, admin)
apps/web/public/     frontend (static HTML/JS, no build step)
packages/ingest/     Excel → properties.json importer (import.js --watch)
packages/ai/         classifier helpers (optional)
data/                runtime JSON state (properties, auth, share tokens, …)
scripts/             dev/deploy utilities (start, autostart watchdogs)
test/                smoke (E2E) + unit (node:test) suites
docs/                architecture, API, deployment, development, data model
```

## Scripts (npm)

| Script    | Runs                                                        |
|-----------|-------------------------------------------------------------|
| `start`   | start the API server on :3001                               |
| `watch`   | run the importer in watch mode                              |
| `check`   | syntax-check every server/route/store file                  |
| `test`    | unit tests (node:test, hermetic)                            |
| `smoke`   | end-to-end smoke against a running server (set `BASE`)      |
| `verify`  | check + test                                                |

See `docs/` for the full engineering story.