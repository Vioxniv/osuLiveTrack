![osuLiveTrack Banner (SVG Concept Art)](docs/assets/banner.svg)

# osuLiveTrack

> Status: Release (`v0.2.0`) · Cross-platform (**macOS**, **Windows**, **Linux**)

**osuLiveTrack** is an open-source Streamlabs Desktop & OBS Browser Source overlay and rolling rank tracker built primarily for **osu!lazer**.

Its centerpiece is an **inverted rolling rank bar graph** (7, 14, or 30 days) so viewers see weekly rank climb at a glance, paired with **Now Playing**, **What-If / Live PP**, **Session & Last Play**, and **Recent Best** panels inside transparent Streamlabs scene slots (`462×540` without camera or `462×256` with camera).

---

## Live Screenshots (Rendered via Playwright)

| No-Handcam Slot (`462×540`, Default) | Handcam Compact Slot (`462×256`) |
| --- | --- |
| ![Slot Overlay](docs/assets/preview-slot.png) | ![Slot Compact Overlay](docs/assets/preview-slot-compact.png) |

<details>
<summary>Early SVG Concept Art &amp; Legacy Layout Captures</summary>

- [SVG Concept Banner](docs/assets/banner.svg) and [SVG Concept Preview](docs/assets/overlay-preview.svg) are static early design concept graphics.
- Additional live Playwright captures: [`wide` (640×200)](tests/__screenshots__/wide.png), [`compact` (360×120)](tests/__screenshots__/compact.png), [`minimal` (360×56)](tests/__screenshots__/minimal.png).

</details>

---

## Quick Start

Requires **Node.js 20+**. Clone once:

```bash
git clone https://github.com/Vioxniv/osuLiveTrack.git
```

Then just **double-click the launcher** for your OS in the `osuLiveTrack` folder:

| OS | Launcher | Notes |
| --- | --- | --- |
| macOS | `osuLiveTrack.command` | First time: right-click → **Open** if Gatekeeper asks. Finds Node from Homebrew, nvm, Volta, or fnm. |
| Windows | `osuLiveTrack.cmd` | |
| Linux | `osuLiveTrack.sh` | Or run it from a terminal. |

The launcher installs dependencies on first run (and after updates), builds, and starts the server. Until your osu! credentials are set it opens the dashboard so you can enter them there, with no terminal wizard needed. If osuLiveTrack is **already running**, double-clicking just reports it (and opens the dashboard) instead of failing on a busy port. Keep the window open while you stream.

**Never think about it again:** start osuLiveTrack automatically at login, so your Streamlabs Browser Source always has something to connect to (it idles cheaply while osu! is closed):

```bash
npm run autostart:install     # macOS LaunchAgent · Windows Startup folder · Linux systemd user service
npm run autostart:status      # is it registered, and is the server responding?
npm run autostart:uninstall
```

Prefer the terminal? Everything still works: `npm ci && npm start` (`npm start -- --open` opens the dashboard), `npm run setup` for the interactive wizard, and `npm link` adds a global `osulivetrack` command.

- **Zero-config Demo Mode:** Without credentials you get realistic simulated plays to preview Streamlabs sizing.
- **Read-only Self-Check:** `npm run doctor` validates Node.js, `config.json`, credential presence (never printing secrets), redacted log path detection, recognized osu!lazer log signatures, and port status.

### Seamless Game Mode Switching

osuLiveTrack follows the ruleset you pick in osu!lazer. Switch from osu! to mania in song select and the overlay swaps profile rank, rank graph, session, last play, recent best, and what-if PP to mania within about a second, with no restart and no config edit.

- **How it knows:** osu!lazer saves the selected ruleset to `game.ini` next to its `logs/` folder; osuLiveTrack watches that file. Each submitted score is also checked against the osu! API (`ruleset_id`) as confirmation.
- **Instant switch back:** each mode's stats are cached in memory, so returning to a mode you already played this session is immediate while fresh data loads in the background.
- **Viewers see it:** numbers snap (no fake "rank climb" animation between modes) and a short `→ osu!mania` cue appears.
- **Manual control:** the dashboard header has an `osu! / taiko / catch / mania` switch. Turn off **Auto-switch with osu!lazer's selected ruleset** (`osu.autoDetectMode: false`) to pin the **Default Game Mode** instead.
- Maps that can't be converted (e.g. a mania map while in osu! mode) show `—` for what-if PP instead of wrong numbers.

### What-If PP Accuracy

What-if PP (full combo, no mods, at 95/98/99/100%) uses ports of osu!'s official performance formulas, checked against real scores' awarded pp:

| Mode | Accuracy vs. awarded pp |
| --- | --- |
| osu!mania | Exact formula; from in-game accuracy within about ±2% (mania pp uses a stricter internal accuracy that can't be derived exactly from the displayed %) |
| osu!catch | Exact |
| osu!taiko | Within about 1–3% (the osu! API omits two attributes that only matter at low accuracy) |
| osu!standard | Estimate (the live formula needs attributes the osu! API doesn't return) |

### Diagnostics Log

osuLiveTrack records its own cost so future tuning starts from data. Every minute it appends one line to `data/logs/metrics.jsonl` with CPU %, memory, event-loop lag, API requests per endpoint, cache hit rates, SSE traffic, log-watcher work, and timings. Mode switches, score submissions, and rate limits are recorded as events. Only counts and durations are logged: no usernames, ids, tokens, or paths. The file rotates at 5 MB.

```bash
npm run diag                  # summary report
npm run diag -- --since 2h    # last 2 hours
npm run diag -- --json        # machine-readable
```

Live totals: `GET /api/diagnostics`. Disable with `"diagnostics": { "enabled": false }` in `config.json`.

### Entering Your osu! Credentials

1. Open [osu! Account Settings → OAuth](https://osu.ppy.sh/home/account/edit#oauth) and click **New OAuth Application**.
2. Enter application name `osuLiveTrack` and a local callback URL (e.g. `http://127.0.0.1:3721/callback` or blank).
3. Enter them in the dashboard the launcher opens (`http://127.0.0.1:3727/`) **or** run `npm run setup` (hidden Client Secret input saved to gitignored `config.local.json` with mode `0600`) **or** set `OSU_CLIENT_ID` / `OSU_CLIENT_SECRET` in your environment.
4. **Never commit `config.json`, `config.local.json`, `.secrets/`, `.env*`, or `data/`.** Secrets never appear in `/api/config`, `/api/state`, `/api/stream`, `npm run doctor`, or logs.

### Local player coach

The breakdown and the companion are local pages on the computer that runs osuLiveTrack. The breakdown lists stored plays for the active mode. The companion shows accuracy and one next step. The dashboard on that computer links to both. There is no hosted account. Public install steps are in [`site/index.html`](site/index.html).

Copy a Q4 GGUF of about 0.5 to 0.6 GB (Qwen 3.5 0.8B class) into `data/models/`. osuLiveTrack does not download the model. An optional SVG at `data/skins/companion.svg` reskins the companion.

With no credentials, no stored plays, or no model file, the tracker still runs and the companion shows a fixed empty state for that case (`no-credentials`, `no-plays`, or `no-model`).

The companion is a normal local window. Exclusive fullscreen covers it.

---

## Streamlabs Browser Source URLs

Start osuLiveTrack (launcher or `npm start`) and copy either URL from the terminal banner, `GET /api/urls`, or the **Copy** buttons on `http://127.0.0.1:3727/`:

| Scene Preset | URL | Width × Height | Notes |
| --- | --- | --- | --- |
| **No-handcam slot (default)** | `http://127.0.0.1:3727/overlay/tracker?layout=slot&w=462&h=540` | `462 × 540` | Full stack: Now Playing, What-If/Live PP, Session & Last Play, Rank Bar Graph |
| **Handcam slot** | `http://127.0.0.1:3727/overlay/tracker?layout=slot-compact&w=462&h=256` | `462 × 256` | Compact 2-column slot sized to clear a facecam frame |
| Wide *(Legacy / Optional)* | `http://127.0.0.1:3727/overlay/tracker?layout=wide&w=640&h=200` | `640 × 200` | Horizontal bar overlay |
| Compact *(Legacy / Optional)* | `http://127.0.0.1:3727/overlay/tracker?layout=compact&w=360&h=120` | `360 × 120` | Single-card Now Playing strip |
| Minimal *(Legacy / Optional)* | `http://127.0.0.1:3727/overlay/tracker?layout=minimal&w=360&h=56` | `360 × 56` | Single-line under-cam ticker |
| Preset paths *(Legacy)* | `/overlay/full`, `/overlay/rank-graph`, `/overlay/now-playing`, `/overlay/session` | `360px` presets | Backward-compatible preset aliases |

Leave **Custom CSS** empty in Streamlabs Desktop / OBS and uncheck **Shutdown source when not visible**. See the full [Go live checklist and troubleshooting guide](docs/STREAMLABS_SETUP.md).

---

## URL Query Parameters

Query parameters override `config.json` defaults per Browser Source:

| Parameter | Valid Values / Range | Default | Description |
| --- | --- | --- | --- |
| `layout` | `slot`, `slot-compact`, `wide`, `compact`, `minimal` | `slot` | Responsive container layout |
| `w` / `h` | `240..1920` / `48..1080` | `462` / `540` | Root overlay pixel dimensions |
| `scale` | `0.25..4` | `1` | Uniform zoom multiplier |
| `theme` | `vidoxlabs`, `dark-glass`, `osu-pink`, `minimal-transparent` | `vidoxlabs` | Visual preset |
| `accent` / `accent2` | `#RRGGBB` | `#8B5CF6` / `#06B6D4` | Gradient accent colors |
| `radius` | `0..32` | `16` | Panel corner radius (`px`) |
| `opacity` | `0..1` | `0.88` | Panel background opacity |
| `glass` | `0` or `1` | `1` | Toggle backdrop blur (`0` = solid panel) |
| `days` | `7`, `14`, `30` | `7` | Rolling rank history window |
| `panels` | Comma list of `now-playing,live,session,recent-best,rank-graph` | `now-playing,live,session,rank-graph` | Visible panels |
| `order` | Comma list of panel IDs | `now-playing,live,session,rank-graph` | Panel stack order |
| `hide` | Comma list of panel IDs | — | Panels excluded on this source |
| `hideStats` | `0` or `1` | `0` | Hide beatmap star/BPM/AR/OD/mod chips |
| `lang` | BCP-47 tag (e.g. `en-US`) | `en` | Number formatting locale |
| `demo` | `0` or `1` | `0` | Preview deterministic demo state |
| `debug` | `0` or `1` | `0` | Show sanitized connection/error pills |
| `fps` | `10..60` | `60` | Animation frame-rate cap |

---

## Capability Matrix by OS

| Capability | macOS | Windows | Linux | How It Works |
| --- | --- | --- | --- | --- |
| **Maps, Screens, Rank Graph, Session, Last Play, Recent Best** | Supported | Supported | Supported | osu!lazer log tailing (`runtime.log` + `network.log`) + osu! API v2 |
| **Calculated What-If PP (95/98/99/100%)** | Supported | Supported | Supported | Cached osu! API v2 beatmap attributes (`POST /beatmaps/{id}/attributes`) |
| **Live Mid-Song PP, Combo & Hit Counts** | Unavailable (what-if shown instead) | Optional (`tosu`) | Optional (`tosu`) | Local `TosuProvider` WebSocket client (`ws://127.0.0.1:24050/websocket/v2`) |

> **Why no live memory reading on macOS?** macOS SIP and Hardened Runtime block cross-process memory reading, and `tosu` has no macOS release. osuLiveTrack shows calculated `WHAT-IF` PP from map attributes cleanly on macOS without asking for elevated privileges.

---

## Documentation & Architecture

![Architecture Diagram (SVG Concept Art)](docs/assets/architecture.svg)

- [docs/STREAMLABS_SETUP.md](docs/STREAMLABS_SETUP.md) — **Go live** checklist, Streamlabs/OBS walkthrough, and troubleshooting table.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — `TrackerState` v2 schema, `DataProvider` contracts, loopback security, log signatures, `what-if` PP math, and the local player coach.
- [site/index.html](site/index.html) — public install steps for the local coach.
- [docs/DESIGN.md](docs/DESIGN.md) — `--olt-*` design tokens, self-hosted `Inter` + `JetBrains Mono` typography, and accessibility fallbacks.

## License

MIT License — see [LICENSE](LICENSE). Copyright © 2026 Vioxniv.
