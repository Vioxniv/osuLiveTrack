# Streamlabs Desktop & OBS Setup Guide

Follow this guide to connect your osu! account and add **osuLiveTrack** as a transparent Browser Source in **Streamlabs Desktop** or **OBS Studio**.

---

## 1. Create an osu! OAuth Application

1. Sign in to [osu.ppy.sh](https://osu.ppy.sh/) and open **Settings → OAuth** (`https://osu.ppy.sh/home/account/edit#oauth`).
2. Click **New OAuth Application**.
3. Set **Application Name** to `osuLiveTrack` and leave **Application Callback URL** blank.
4. Copy the **Client ID** and **Client Secret**.

---

## 2. Start osuLiveTrack

Requires **Node.js 20+**:

```bash
git clone https://github.com/Vioxniv/osuLiveTrack.git
cd osuLiveTrack
npm ci
npm run build
npm start
```

Open **`http://127.0.0.1:3727/`**. Even before entering keys, **Demo Mode** runs automatically so you can test Streamlabs sizing first.

In the dashboard:
1. Enter your **osu! Username / ID**, **Game Mode**, and **OAuth Client ID**.
2. Paste your **OAuth Client Secret** (stored only in gitignored `config.local.json`, or supply `OSU_CLIENT_SECRET` via environment variable before `npm start`).
3. Leave **osu!lazer Logs Folder** set to `auto` unless you moved osu! data:
   - **macOS:** `~/Library/Application Support/osu/logs`
   - **Windows:** `%APPDATA%\osu\logs`
   - **Linux:** `$XDG_DATA_HOME/osu/logs` (fallback `~/.local/share/osu/logs`)
4. Click **Save Configuration**.

---

## 3. Add to Streamlabs Desktop / OBS

1. Add a **Browser Source** (OBS: **Browser**) to your osu! scene.
2. Copy the URL from the dashboard, or choose a preset:
   - **Full slot (no-cam scene):** `http://127.0.0.1:3727/overlay/tracker?layout=slot&w=462&h=540` — Width `462`, Height `540`
   - **Compact slot (with-cam scene):** `http://127.0.0.1:3727/overlay/tracker?layout=slot-compact&w=462&h=256` — Width `462`, Height `256`
   - **Wide bar:** `http://127.0.0.1:3727/overlay/tracker?layout=wide&w=640&h=200` — Width `640`, Height `200`
   - **Under-cam ticker:** `http://127.0.0.1:3727/overlay/tracker?layout=minimal&w=360&h=56` — Width `360`, Height `56`
3. Keep **Custom CSS** empty (transparency and `12px` rounded-frame inner padding are built in).
4. Uncheck **Shutdown source when not visible** so scene switches stay instant.

---

## 4. Troubleshooting

- **Overlay shows `DEMO`:** Enter your osu! username, Client ID, and Client Secret in the dashboard (or remove `?demo=1` from the URL).
- **Overlay shows `RECONNECTING…`:** Start `npm start` locally; the Browser Source reconnects automatically without refreshing the scene.
- **No mid-song combo/PP on macOS:** Expected — macOS blocks RAM scraping under SIP/Hardened Runtime. All other features (rank bar graph, maps, what-if PP, session, and post-play stats) work natively.
- **Port 3727 already in use:** Set a different `server.port` in `config.json`.
