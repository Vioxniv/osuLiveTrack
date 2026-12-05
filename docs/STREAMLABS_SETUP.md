# Streamlabs Desktop & OBS Setup Guide

Follow this guide to connect your osu! account, add **osuLiveTrack** as a transparent Browser Source in **Streamlabs Desktop** or **OBS Studio**, and run through the pre-stream checklist.

---

## 1. Create an osu! OAuth Application

1. Sign in to [osu.ppy.sh](https://osu.ppy.sh/) and open **Settings → OAuth** (`https://osu.ppy.sh/home/account/edit#oauth`).
2. Click **New OAuth Application**.
3. Set **Application Name** to `osuLiveTrack` and set **Application Callback URL** to `http://127.0.0.1:3721/callback` (or leave it blank).
4. Copy the **Client ID** and **Client Secret**.

---

## 2. Configure & Start osuLiveTrack

Requires **Node.js 20+**:

```bash
git clone https://github.com/Vioxniv/osuLiveTrack.git
cd osuLiveTrack
npm ci
npm run setup
npm start
```

- `npm run setup` prompts interactively with **hidden Client Secret input** and stores only non-secret config in gitignored `config.json`, while writing your Client Secret to gitignored `config.local.json` (`0600`) — or prints `OSU_CLIENT_SECRET` env export commands if you prefer shell env vars.
- Prefer browser UI setup? Double-click `osuLiveTrack.command` / `.cmd` / `.sh`: it opens `http://127.0.0.1:3727/` until credentials are saved (or run `npm start -- --open`).
- Want a quick sanity check first? Run `npm run doctor` (read-only; redacts home paths and secrets).

### Default osu!lazer Logs Locations (`logsPath: "auto"`)

| OS | Default Path |
| --- | --- |
| **macOS** | `~/Library/Application Support/osu/logs` |
| **Windows** | `%APPDATA%\osu\logs` |
| **Linux** | `$XDG_DATA_HOME/osu/logs` (fallback `~/.local/share/osu/logs`) |

---

## 3. Add Streamlabs Browser Sources

Copy either slot URL directly from the startup banner, `GET /api/urls`, or the **Copy** buttons on `http://127.0.0.1:3727/`:

1. In Streamlabs Desktop (or OBS Studio), click **`+` → Browser Source**.
2. Paste one of the primary slot URLs:
   - **No-handcam scene:** `http://127.0.0.1:3727/overlay/tracker?layout=slot&w=462&h=540` — Width **`462`**, Height **`540`**
   - **Handcam scene:** `http://127.0.0.1:3727/overlay/tracker?layout=slot-compact&w=462&h=256` — Width **`462`**, Height **`256`**
   - *(Legacy / optional routes)* `layout=wide&w=640&h=200`, `layout=compact&w=360&h=120`, `layout=minimal&w=360&h=56`, or `/overlay/full`, `/overlay/rank-graph`, `/overlay/now-playing`, `/overlay/session`.
3. Keep **Custom CSS** empty (background transparency and `12px` inner padding for rounded scene frames are built in).
4. Uncheck **Shutdown source when not visible** so scene switches stay instant and SSE stays connected.
5. *(Optional)* Leave **Control audio via Streamlabs** unchecked (overlay makes no sound).

---

## 4. Go Live Checklist

Run through these 13 checks before going live:

- [ ] Node.js `>= 20` is installed and `npm ci` completed without errors.
- [ ] `npm run setup` (or dashboard setup) saved your osu! username, game mode, Client ID, and Client Secret cleanly (`git status` stays clean; `config.local.json` and `data/` stay untracked).
- [ ] `npm run doctor` reports `[OK]` for Node, config, credentials, API authentication, osu!lazer logs folder, and free/running port.
- [ ] osu!lazer has been launched once after enabling Setup so `runtime.log` and `network.log` exist.
- [ ] `npm start` prints the startup banner showing `mode: live` (unless intentionally testing Demo Mode).
- [ ] Dashboard opens cleanly at `http://127.0.0.1:3727/` and preview matches your chosen theme and panels.
- [ ] No-handcam Streamlabs scene uses `layout=slot&w=462&h=540` with Browser Source **Width = 462, Height = 540**.
- [ ] Handcam Streamlabs scene uses `layout=slot-compact&w=462&h=256` with Browser Source **Width = 462, Height = 256**.
- [ ] **Custom CSS** is completely empty in every osuLiveTrack Browser Source.
- [ ] **Shutdown source when not visible** is unchecked in Streamlabs Browser Source properties.
- [ ] The unconfigured `Demo data — run setup to go live` chip is gone (confirming live credentials are active).
- [ ] Selecting a beatmap in osu!lazer updates **Now Playing** and **What-If PP** within ~1 second in the preview.
- [ ] osuLiveTrack is running for the whole stream: launcher window left open, or `npm run autostart:install` once so it starts at login.

---

## 5. Troubleshooting

| Symptom | Likely Cause | Fix |
| --- | --- | --- |
| Overlay shows `Demo data — run setup to go live` (or `DEMO`) | Missing Client ID / Client Secret, or `?demo=1` in URL | Run `npm run setup` (or save keys in dashboard) and remove `?demo=1` from the Streamlabs URL |
| Browser Source is completely blank | `npm start` is not running, port mismatch, or `Width`/`Height` set to `0` | Start `npm start`, run `npm run doctor`, and verify Streamlabs URL port and `w=`/`h=` match |
| Overlay shows `RECONNECTING…` or dims to `72%` opacity | `osuLiveTrack` server stopped or restarted | Restart `npm start`; Streamlabs Browser Source auto-reconnects silently over SSE |
| Overlay shows `STALE` while osu! is idle | Firewall/proxy stalled SSE or outdated cached tab | Click **Refresh cache of current page** in Streamlabs Browser Source properties |
| **Now Playing** stays on previous map or local maps show without cover | osu!lazer logs folder not found, or map is unsubmitted | Check `npm run doctor` log detection; verify `lazer.logsPath` matches osu!lazer's real logs folder |
| **Live Mid-Song PP / Combo** shows `—` on macOS | Expected: macOS SIP blocks RAM inspection and `tosu` has no macOS build | `osuLiveTrack` automatically shows calculated **What-If PP** (95–100%) instead |
| **Live Mid-Song PP** shows `—` on Windows / Linux | `tosu` is not running or disabled in config | Start `tosu`, enable `tosu.enabled: true` in dashboard, check `ws://127.0.0.1:24050/websocket/v2` |
| `403 Forbidden` or settings fail to save in browser | Accessing via LAN IP/non-loopback hostname instead of `127.0.0.1` | Always open `http://127.0.0.1:3727/` (or `localhost:3727`) directly and reload the page |
| Port `3727` already in use on startup | Another process (or existing osuLiveTrack instance) holds `3727` | Stop the existing instance or set a different loopback `server.port` in `config.json` |
