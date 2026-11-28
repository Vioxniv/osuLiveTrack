# Streamlabs & osu! Setup Guide

This guide covers getting your osu! OAuth credentials, starting **osuLiveTrack**, and adding the overlays to **Streamlabs Desktop** (or OBS Studio) on **macOS, Windows, or Linux**.

> **Note:** `osuLiveTrack` is currently at the `v0.1.0-docs` architecture & scaffold milestone. The steps below document the target `v0.1` setup workflow.

---

## 1. Create an osu! OAuth Application (2 Minutes)

`osuLiveTrack` uses the official **osu! API v2** via Client Credentials. Your credentials stay strictly on your own machine inside `config.json`.

1. Sign in to [osu.ppy.sh](https://osu.ppy.sh/) and open **Settings → OAuth** (`https://osu.ppy.sh/home/account/edit#oauth`).
2. Scroll to **OAuth** and click **New OAuth Application**.
3. Fill in:
   - **Application Name:** `osuLiveTrack` (or any label you prefer)
   - **Application Callback URL:** *Leave blank* (not needed for Client Credentials)
4. Click **Register Application** and copy your **Client ID** and **Client Secret**.

> **Security Tip:** Never commit `config.json` or share screenshots showing your Client Secret. `osuLiveTrack` already gitignores `config.json` and `data/`, and strips secrets from all overlay/API responses.

---

## 2. Run osuLiveTrack Locally

Requires **Node.js 20+** (or Bun).

```bash
git clone https://github.com/Vioxniv/osuLiveTrack.git
cd osuLiveTrack
npm install
npm start
```

Open **`http://127.0.0.1:3727/`** in your browser.

Even before you paste your OAuth keys, `osuLiveTrack` boots into **Demo Mode** so you can immediately preview the rank bar graph and size your Streamlabs scene.

In the Setup Dashboard:
1. Enter your **osu! Username** (or numeric user ID) and choose your primary **Game Mode** (`osu!`, `taiko`, `catch`, or `mania`).
2. Paste your **Client ID** and **Client Secret**.
3. Leave **osu!lazer Logs Path** on **`auto`** unless you moved osu!'s data directory:
   - **macOS:** `~/Library/Application Support/osu/logs`
   - **Windows:** `%APPDATA%\osu\logs`
   - **Linux:** `$XDG_DATA_HOME/osu/logs` (usually `~/.local/share/osu/logs`)
4. Click **Save & Connect**.

---

## 3. Add Browser Sources in Streamlabs Desktop

1. In Streamlabs Desktop, select your **osu!** scene and click **`+` Add Source → Browser Source**.
2. Name it (e.g., `osuLiveTrack`) and click **Add Source**.
3. In the Setup Dashboard, click **Copy Streamlabs URL** for the layout you want and paste it into **URL**:

| Overlay Route | URL | Width | Height | Best For |
| --- | --- | --- | --- | --- |
| **Full Stack** | `http://127.0.0.1:3727/overlay/full` | `360` | `460` | Dropping beneath your camera / avatar in a right sidebar |
| **Rank Graph** | `http://127.0.0.1:3727/overlay/rank-graph` | `360` | `220` | Highlighting weekly rank climb on its own |
| **Now Playing** | `http://127.0.0.1:3727/overlay/now-playing` | `360` | `120` | Placing near the bottom/top edge of gameplay |
| **Session & Last Play** | `http://127.0.0.1:3727/overlay/session` | `360` | `110` | Compact session gain + latest play bar |

4. Leave **Custom CSS** empty (the overlay background is already transparent).
5. Optional Streamlabs checkboxes:
   - **Shutdown source when not visible:** Unchecked (keeps SSE connected so switching scenes shows data instantly without a flash).
   - **Refresh browser when scene becomes active:** Optional; SSE auto-reconnects silently if the server restarts.

---

## 4. Live Sync vs. Per-Source Overrides

- **Clean URLs (`http://127.0.0.1:3727/overlay/full`):** Any change you save in the dashboard — switching between `7d` / `14d` / `30d`, changing theme (`dark-glass`, `osu-pink`, `minimal-transparent`), or toggling sections — pushes **live over SSE** to your Streamlabs Browser Sources without touching Streamlabs.
- **Per-Source Query Overrides:** If you add multiple sources (for example, a 7-day graph on one scene and a 30-day graph on an intermission scene), append query parameters to override dashboard defaults for that source only:
  - `?days=30` (`7`, `14`, or `30`)
  - `?theme=osu-pink` (`dark-glass`, `osu-pink`, `minimal-transparent`)
  - `?hideStats=1` (hides star/BPM/AR/OD line on Now Playing)

---

## 5. Troubleshooting

### macOS: "osu!lazer logs not found"
- Launch **osu!lazer** at least once so it creates `~/Library/Application Support/osu/logs/*.runtime.log`.
- If you installed osu!lazer with a custom data folder (`OSU_EXTERNAL_UPDATE_PROVIDER` or moved storage in osu! settings), paste the `logs` folder path directly into the **Logs Path** field in the dashboard.

### Rank bar graph is flat or missing today's change
- osu! recalculates global rank asynchronously a few seconds after a score submits, and only when a ranked play changes your total PP.
- `osuLiveTrack` refreshes automatically `+2s` and `+6s` after `Score submission completed!`, or you can click **Refresh Now** in the dashboard.

### Streamlabs shows old session numbers
- Session baselines persist across server restarts in `data/history.json` so a crash or reboot mid-stream won't wipe your progress. Click **Reset Session** in the dashboard before going live to start a fresh stream count.
