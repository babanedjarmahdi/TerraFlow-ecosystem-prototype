# TerraFlow Gallery — Data Model

## Property record

```jsonc
{
  "id": "H1000D",            // human-facing id (Excel id, or "N1" for manual adds)
  "branchId": "local-central",
  "branchName": "GPT immobilier",
  "type": "منزل",            // required
  "status": "متوفر",
  "owner": "…",              // required
  "seller": "مع المالك",
  "propertyName": "…",       // defaults to owner
  "location": "",
  "area": 140,               // m², nullable
  "priceOriginal": "",
  "priceNum": 3150000,       // DZD, nullable
  "priceType": null,
  "phone": "",
  "notes": "",
  "description": "",
  "googleMapsUrl": "",
  "googleEarthUrl": "",
  "coords": "",
  "dateAdded": "2026-09-01",
  "saleDate": "",
  "photosDir": null,         // absolute path to the assigned photo folder (or null)
  "visibility": "private",
  "manualAdded": true,       // true for gallery-created records
  "createdAt": "…ISO",
  "updatedAt": "…ISO"
}
```

## Runtime state files (`data/`, git-ignored)

| File | Purpose |
|---|---|
| `properties.json` | **Source of truth** — the full catalog (237 properties). |
| `branch-sources.json` | Branch definitions: `{ branches: [{ id, name, excel, photos, sheet }] }`. |
| `branches.json` | Branch metadata cache (server). |
| `overrides.json` | Ledger: `{ edits: { <id>: {field:val} }, added: [ <property> ] }` — survives imports. |
| `manual-matches.json` | Durable photo-folder pins: `{ <propertyId>: "<absolute path>" }`. |
| `auth.json` | Employee passcode (server session gate). |
| `llm-key.json` | LLM config + key (git-ignored; key only here). |
| `llm-cache.json` | LLM answer cache (avoids re-billing identical questions). |
| `matching-review.json` | Review report for the manual tier. |
| `sync-log.json` | Branch sync agent activity log. |
| `backups/` | Timestamped `properties.json` backups before destructive writes. |
| `photo-cache/v2/` | Generated WebP variants (`sm` 400w / `md` 800w / `lg` 1600w) + `meta/` sidecars. Originals untouched. Legacy `thumbnails/`+`web/` JPEG caches from v1 may be removed after migration. |

## Matching algorithm (packages/ingest)

**Config**

| Constant | Value | Means |
|---|---|---|
| `MATCH_W` | `{ name:0.50, type:0.20, area:0.15, token:0.15 }` | Weighted score components |
| `AUTO_THRESHOLD` | `0.80` | ≥ 80% → automatic match |
| `REVIEW_THRESHOLD` | `0.40 / 0.45` | below auto → manual review tier |
| `REVIEW_MIN` | `0.30` | floor for surfacing candidates |
| NAME GATE | `nameScore < 0.5` | rejects the candidate outright |

**Rules**
- The owner's **name is the dominant signal** (weight 0.50). A folder that doesn't
  score ≥ 0.5 on name is ineligible.
- Branch barrier: a property only claims folders under its own branch's photo root.
- Area gate: candidates beyond ~35% area mismatch are rejected.
- **Folders are exclusive** — one property claims one folder; reassignment releases
  the previous claimant.
- Near-misses (rejected only on the name gate) are tracked as `nameMiss` for review.

**Outcome tiers**
1. `AUTO` — confidence ≥ 0.80 → assigned automatically.
2. `REVIEW` — 0.30–0.80 → listed in `matching-review.json` for a human.
3. LLM second opinion (optional) — only enriches review; **never assigns**.

## ID scheme
- Excel rows: reuse the Excel id (234 unique after de-duplicating 30 duplicate-id rows).
- External branch-synced: `TL200`, `AZ1/AZ2`, … via `upsertSyncedProperty`.
- Gallery-created: `N1, N2, …` — skips ids already in memory or persisted `added`.

## Source numbers (reference)
- Excel rows: 264 populated → 30 duplicate-id rows → **234 unique** central +
  3 external = **237 properties** total.
- Photo folders scanned: **217**. Auto-matched at last run: **22**. Manual pins: edited
  via the `manual-matches.json` ledger.