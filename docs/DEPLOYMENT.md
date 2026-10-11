# Deployment & Operations

## Topology

One Windows machine runs everything:

* **API server** — `node apps/api/src/server.js` on **:3001** (all interfaces).
* **Import pipeline** — `node packages/ingest/src/index.js --watch` (writes `data/properties.json`).
* **Public URL** — `data/gallery-config.json → publicUrl`. Published via
  **Tailscale Funnel** (stable `https://desktop-tnjs54f.tail98aba6.ts.net`)
  with a Cloudflare/ngrok quick tunnel as a backup (random URL).
* **Other engine** — a second TerraFlow install on **:3000** (`AppData\Local\TerraFlow`)
  is unrelated and must stay untouched.

## Autostart (logon)

Scheduled task runs `scripts/autostart/*.ps1` (hidden):

* `server.ps1` — probes 127.0.0.1:3001 every 10s; starts the server if down,
  restarts it if it exits. Logs → `data/server-auto.log`.
* `import-watch.ps1` — the `--watch` importer. Logs → `data/import-watch.log`.
* `tunnel.ps1` — keeps a Cloudflare quick tunnel to :3001; starts ngrok as
  secondary. Logs → `data/tunnel-auto.log`.

Manual controls:

```
scripts/start.cmd        start server (checks 3001 first); prints public URL
scripts/show-url.cmd     print the current public URL
scripts/change-passcode.cmd   change login passcode
scripts/photo-migrate.js      migrate photos / report failures
scripts/photo-inventory.js    scan the photo tree
```

## Public URL / Tailscale Funnel

The `publicUrl` in `data/gallery-config.json` is injected into the frontend and
used in share-links tooling. If `https://…ts.net` stops resolving:

```powershell
& 'C:\Program Files\Tailscale\tailscale.exe' status
& 'C:\Program Files\Tailscale\tailscale.exe' funnel --bg 3001
& 'C:\Program Files\Tailscale\tailscale.exe' funnel status
```

Funnel config persists in tailscaled across reboots. `scripts/tunnel.ps1`'s
Cloudflare/ngrok tunnels are a fallback, not the advertised URL.

## Configuration (env vars)

All optional (defaults match historical behavior):

| Var                  | Default                                   | Effect            |
|----------------------|-------------------------------------------|-------------------|
| `PORT`               | `3001`                                    | HTTP listen port  |
| `TF_PHOTO_ROOT`      | `D:\GPT immobilier\صور وفيديوهات`        | photo archive root |
| `TF_DATA_DIR`        | `<repo>\data`                             | JSON state dir (needed by `photo-migrate.js` et al.) |
| `GALLERY_PUBLIC_URL` | from `data/gallery-config.json` → fallback | public share URL  |

## Restarting the server

**Never kill via task manager blindly** — `server.ps1` will just start a new one.
To deploy new code:

```powershell
Stop-Process -Id <pid> -Force          # watchdog restarts within ~10s
# or, controlled:
start scripts\autostart\server.ps1
```

After restart, verify:

```powershell
(Test-NetConnection 127.0.0.1 -Port 3001).TcpTestSucceeded
```

## Backups

* `data/backups/properties-<ts>.json` — newest 50, one per ≤5min on every save.
* `data/photo-trash/` — photos removed from the UI (recoverable).
* Trash ledger: `data/trash.json` (30-day restore window).

## Legacy photo cache (decision: keep, do not delete automatically)

`data/photo-cache/` holds generated WebP variants. `v2/` is the live cache
(current scheme). `thumbnails/` and `web/` are the **v1 layout, no longer
served**; they only waste disk (~GBs). We keep them because deletion is
non-recoverable and they are harmless at rest. To reclaim space manually:

```powershell
Remove-Item data\photo-cache\thumbnails -Recurse -Force
Remove-Item data\photo-cache\web -Recurse -Force
# v2 is regenerated on demand; delete it too if you ever want a cold start:
# Remove-Item data\photo-cache\v2 -Recurse -Force
```

## Common failures

| Symptom | Fix |
|---------|-----|
| Public URL won't open | `tailscale funnel --bg 3001`; verify config `publicUrl` |
| 3001 down | server.ps1 should auto-restart; check `data/server-auto.log` |
| Photos missing | `TF_PHOTO_ROOT` must match the real archive path |
| Corrupt HEIC photos | auto-fallback serves original bytes; see `scripts/logs/photo-migrate-failures.log` |