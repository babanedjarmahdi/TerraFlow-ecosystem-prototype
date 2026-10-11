# Data Model

All state is JSON on disk under `data/` (override with `TF_DATA_DIR`). No
database. The server keeps everything in memory and writes on mutation; the
import pipeline rewrites `properties.json` and the server hot-reloads it.

## `data/properties.json`

Array of property records (the master listing store). A property may come from
Excel (import) or be manually added (`manualAdded: true`). Key fields:

| Field             | Type       | Notes                                        |
|-------------------|------------|----------------------------------------------|
| `id`              | string     | human-facing id (`N1`, Excel row refs, …)    |
| `sourceId`        | string\|null| stable branch-sync key (branch agents)      |
| `branchId`        | string     | owning branch (`local-central` default)      |
| `branchName`      | string     | display name (e.g. `المركزي (مباشر)`)        |
| `type`            | string     | listing type                                 |
| `status`          | string     | `متوفر\|محجوز\|مباع\|للإيجار\|مؤرشف\|متاح` |
| `owner`,`seller`  | string     | seller defaults `مع المالك`                  |
| `phone`           | string     | contact phone                                |
| `propertyName`    | string     | title shown in gallery / share               |
| `location`        | string     | area/location text                           |
| `area`            | number\|null| size in m²                                  |
| `priceOriginal`   | string     | display price string                         |
| `priceNum`        | number\|null| numeric price for sorting                    |
| `priceType`       | string\|null| `per_m2` marker etc.                        |
| `visibility`      | `public|private` | `private` blocks public share routes     |
| `photosDir`       | string\|null| absolute photo folder (claimed, single-claim)|
| `coverPhoto`      | string\|null| relative path inside `photosDir`              |
| `photos`          | array|null | synced photo manifest (branch agents)        |
| `googleMapsUrl`,`googleEarthUrl` | string | map links                    |
| `coords`          | string     | coordinates if any                            |
| `dateAdded`,`listedAt` | string (date) |          |                                |
| `saleDate`        | string     | sale date                                    |
| `matchManual`     | bool       | true when folder pinned by hand              |
| `manualAdded`     | bool       | true for POST-created properties             |
| `unmatched`       | bool       | blocked from auto-matching                   |
| `removed`         | object     | voided-row marker (`front` delete mode)      |
| `ownerMismatchFlag` | bool     | flagged by importer                           |
| `createdAt`,`updatedAt`,`lastSyncedAt`,`sourceUpdatedAt` | ISO       | |

## Supporting stores

| File                  | Shape / role                                              |
|-----------------------|-----------------------------------------------------------|
| `auth.json`           | `{ "passcode", "syncKey" }` (syncKey auto-generated once) |
| `branches.json`       | `[ { id, name } ]`, seeded with the default central branch |
| `overrides.json`      | `{ added:[], remove:[], edits:{}, unmatch:[], ... }` — durable ledger so manual edits survive re-imports |
| `manual-matches.json` | `{ propertyId: photosDir }` durable folder pins           |
| `trash.json`          | `{ removed:[{deletedAt,mode,prop}], autoPurged }` — 30-day retention |
| `sync-log.json`       | capped (500) ring buffer of `{at,branch,sourceId,action,…}` |
| `share-tokens.json`   | propertyId → share token (one per property)               |
| `gallery-config.json` | `{ "publicUrl": "https://…" }`                             |
| `llm-cache.json`, `places.json` | importer caches                                  |

## Semantics that must not change

* Array identity: `getProperties()` returns a *stable reference*; reloads splice
  in place — every consumer (routes, SSE count, sync) sees live data.
* `autoPurged` in trash counts **purged items**, not purge rounds.
* Deleting `mode=db` adds the id to `overrides.remove` so the importer never
  resurrects the Excel row; restore clears that block.
* Manually-created ids `N1, N2, …` never collide — POST checks memory + ledger.