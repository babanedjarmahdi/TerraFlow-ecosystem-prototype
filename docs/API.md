# TerraFlow Gallery — API Reference

All `/api/*` routes require a session cookie from `POST /api/login` (passcode).
Images are served by route and are also auth-gated.

Base URL: `http://localhost:3001`

## Auth

| Method | Route | Body | Returns |
|---|---|---|---|
| POST | `/api/login` | `{ "passcode": "…" }` | `200` + `Set-Cookie: tf_session=…` / `401` |
| GET | `/login` | — | HTML login page (or redirect `/` if authed) |
| GET | `/logout` | — | Clears the session |

## Properties

### `GET /api/properties`
Catalog. Returns an array of property records (see `docs/DATA_MODEL.md`).

### `GET /api/properties/:id`
A single property by its human-facing id.

### `POST /api/properties`
Create a property (persists in `overrides.json` so it survives re-imports).
- Body: `type*` (required), `owner*` (required), plus any editable field. Optionally
  `photosDir` (an absolute path inside the photo root) to assign a folder at creation.
- Returns `201` + the created record; auto id `N1, N2, …`.
- `photosDir` validation: must resolve to an existing directory under the photo root
  (path-traversal blocked); assigning releases the folder from any prior claimant and
  records it in `manual-matches.json`.

### `PATCH /api/properties/:id`
Edit a property. Each field change is recorded in `overrides.json` (`edits`) so manual
edits survive the next import. Supports editing `photosDir` directly too.

## Photo folders

### `GET /api/folders`
Lists photo folders: array of `{ name, path, photoCount, claimedBy }`.

### `POST /api/properties/:id/photos`
Assign a photo folder. Body: `{ "photosDir": "<absolute path>" }`.
- Validates the folder is inside `PHOTO_ROOT` (path-traversal safe).
- Single-claim: releases any other property currently claiming that folder.
- Writes a durable pin to `manual-matches.json`; returns the updated property.

### `DELETE /api/properties/:id/photos`
Unassign the folder; removes the pin.

## Images

| Route | Returns |
|---|---|
| `GET /api/photos/:propertyId` | File list for a property's assigned folder |
| `GET /api/photo/:propertyId/:filename` | Web/thumbnail version (sharp-resized) |
| `GET /api/photo/:propertyId` | First image of the property (thumbnail) |
| `GET /api/original/:propertyId/:filename` | Original full-resolution download |

All image routes are path-traversal protected.

## Smart Search

**Status: being rebuilt.** The previous deterministic search engine has been
removed. The new engine is database-driven (reads `data/properties.json` — the
source of truth; Excel is never consulted) and will expose structured search +
rebuild endpoints here once it lands. Until then the Gallery runs its local
deterministic engine for structured queries.

## Branches & sync

| Method | Route | Auth | Description |
|---|---|---|---|
| GET | `/api/branches` | session | Branch list |
| GET | `/api/sync/log` | session | Recent sync activity |
| POST | `/api/sync/properties` | syncKey | Upsert a branch property (idempotent) |
| PATCH | `/api/sync/properties/:id` | syncKey | Update a synced property |
| POST | `/api/sync/batch` | syncKey | Batch sync from a branch agent |

`requireSyncAuth` authenticates the branch sync agent using the shared `syncKey`
(in `data/auth.json`, not the employee passcode).

## Errors
- `400` — invalid input (missing required fields, bad `photosDir`, path outside root).
- `401` — missing/expired session (frontend redirects to `/login`).

## Status codes summary
| Code | Meaning |
|---|---|
| 200 / 201 | OK / created |
| 302 | Redirect (`/` gate → `/login`) |
| 400 | Bad request / validation |
| 401 | Unauthenticated |