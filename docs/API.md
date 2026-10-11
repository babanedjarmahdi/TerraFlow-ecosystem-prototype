# HTTP API

Base: `http://localhost:3001` (or the public URL). Auth methods:

* **Employee/cookie auth** — `POST /api/login` sets `tf_session` cookie
  (HttpOnly, SameSite=Lax, 30 days). Most endpoints require it → `401 {error:"auth required"}`.
* **Sync-agent auth** — `Authorization: Bearer <syncKey>` from `data/auth.json`
  (or `?key=`), used by `/api/sync/*`.

Property statuses: `متوفر`, `محجوز`, `مباع`, `للإيجار`, `مؤرشف`, `متاح`.
Photo sizes: `sm` (≈400px) · `md` (≈800px, default) · `lg` (≈1600px); aliases
`thumb→sm`, `web→md`. Photo variants are JPEG.

## Pages

| Method | Path           | Auth | Notes                                             |
|--------|----------------|------|---------------------------------------------------|
| GET    | `/`            | ✔    | index.html with injected public URL; 302→/login   |
| GET    | `/login`       | –    | login page (302→/ if already authed)              |
| GET    | `/logout`      | –    | clears session cookie                              |
| POST   | `/api/login`   | –    | `{passcode}` → `{ok:true}`; 401 wrong; 429 rate-limited (5 fails/15min/IP) |

## Properties

| Method | Path                                          | Body / notes                                  |
|--------|-----------------------------------------------|-----------------------------------------------|
| GET    | `/api/properties`                             | array incl. `photoStamp` (cache-busting stamp)|
| GET    | `/api/properties/:id`                         | single property, 404 if missing               |
| POST   | `/api/properties`                             | create manual listing → `N{n}` id, persisted as override |
| PATCH  | `/api/properties/:id`                         | editable fields; status must be whitelisted; recorded for re-import |
| DELETE | `/api/properties/:id`                         | `mode=front` (soft/voided) or `mode=db` (→ trash, 30d restore) |

Editable on PATCH: `visibility, notes, description, googleEarthUrl, type, status,
location, area, priceOriginal, priceNum, priceType, owner, seller, phone,
googleMapsUrl, coords, dateAdded, saleDate, propertyName`.

## Photos & folders

| Method | Path                                            | Notes |
|--------|-------------------------------------------------|-------|
| GET    | `/api/photo/:propertyId`                        | cover thumbnail; `?size=` (default `sm`), immutable |
| GET    | `/api/photo/:propertyId/*`                      | optimized JPEG; `?size=`, `?v=`→immutable; falls back to original bytes |
| GET    | `/api/original/:propertyId/*`                   | original bytes, `attachment` download |
| GET    | `/api/photos/:propertyId`                       | photo list; `?all=1` → relative (incl. subfolders) |
| GET    | `/api/photos/:propertyId/subfolders`            | subfolder metadata (`logo`/`processed` priority, newest-first) |
| GET    | `/api/folders`                                  | available photo folders + `claimedBy` |
| POST   | `/api/properties/:id/photos`                    | `{photosDir}` durable pin (single-claim) |
| DELETE | `/api/properties/:id/photos`                    | release the pin |
| POST   | `/api/properties/:id/unmatch`                   | permanent unmatch (block auto-matcher) |
| POST   | `/api/properties/:id/cover`                     | `{file}` set cover; invalidates photo stamp |
| DELETE | `/api/properties/:id/photo/*`                   | move photo to `data/photo-trash/` (recoverable) |
| POST   | `/api/properties/:id/photos/upload`             | `multipart/form-data` upload (≤250 MB/request) |

## Trash

| Method | Path                        | Notes                                        |
|--------|-----------------------------|----------------------------------------------|
| GET    | `/api/trash`                 | removable items, newest first, `daysLeft`    |
| POST   | `/api/trash/:id/restore`     | restore within 30 days; 410 if expired       |

## Sharing (WhatsApp)

| Method | Path                                     | Auth | Notes |
|--------|------------------------------------------|------|-------|
| POST   | `/api/share/:propertyId`                 | ✔    | `{token,url}` |
| GET    | `/share/:token`                          | –    | standalone Arabic gallery page |
| GET    | `/api/public/share/:token`               | –    | `{id,title,details,files}` (private → 404) |
| GET    | `/api/public/share/:token/photo/*`       | –    | JPEG, `?size=` (default `md`) |
| GET    | `/api/public/share/:token/original/*`    | –    | original bytes (attachment) |

Share tokens are 32–64 hex chars; invalid/private tokens → 404.

## Branch sync (`Authorization: Bearer <syncKey>`)

| Method | Path                     | Notes |
|--------|--------------------------|-------|
| POST   | `/api/sync/properties`   | idempotent upsert of one record |
| PATCH  | `/api/sync/properties/:id` | same upsert semantics            |
| POST   | `/api/sync/batch`        | `{branchId, branchName, properties:[...]}`; `action: delete|archive` supported |
| GET    | `/api/branches`          | (cookie auth) branch list + property counts |
| GET    | `/api/sync/log`          | (cookie auth) last 200 sync events |

Upsert key: `branchId` + `sourceId` (falls back to `id`). Unknown branches
auto-register.

## Admin / live updates

| Method | Path                 | Notes |
|--------|----------------------|-------|
| GET    | `/api/events`        | Server-Sent Events: `event: db` frames on every DB change |
| POST   | `/api/cache/prewarm` | regenerate missing JPEG covers |

## Errors

All API failures: HTTP status + JSON `{ "error": "..." }`. 404 for unknown
`/api/*`, 500 suppressed to logs (central handler in `errors.js`).