![osuLiveTrack Banner](docs/assets/banner.svg)

**osuLiveTrack** is a lightweight, open-source Streamlabs Desktop / OBS Browser Source overlay and rolling rank tracker built primarily for **osu!lazer** on **macOS, Windows, and Linux**.

Its centerpiece is an **inverted rolling rank bar graph** (7, 14, or 30 days) so viewers can see weekly rank climb at a glance, paired with **Now Playing**, **What-If / Live PP**, **Session & Last Play**, and **Recent Best** panels inside a transparent `462×540` (or `462×256` compact) Streamlabs slot.

---

## Screenshots (Rendered via Playwright)

| Slot (`462×540`, Default) | Slot Compact (`462×256`, With-Cam) |
| --- | --- |
| ![Slot Overlay](tests/__screenshots__/slot.png) | ![Slot Compact Overlay](tests/__screenshots__/slot-compact.png) |

| Wide (`640×200`) | Compact (`360×120`) | Minimal (`360×56`) |
| --- | --- | --- |
| ![Wide Overlay](tests/__screenshots__/wide.png) | ![Compact Overlay](tests/__screenshots__/compact.png) | ![Minimal Overlay](tests/__screenshots__/minimal.png) |

---

## Quick Start

Requires **Node.js 20+**:

```bash
git clone https://github.com/Vioxniv/osuLiveTrack.git
cd osuLiveTrack
npm ci
npm run build
npm start
```

1. Open **`http://127.0.0.1:3727/`** in your browser. `osuLiveTrack` starts in **Demo Mode** immediately so you can preview and size Streamlabs right away.
2. Create an OAuth application in your [osu! account settings](https://osu.ppy.sh/home/account/edit#oauth) (leave Callback URL blank).
3. Provide your credentials securely:
   - Paste **Username** and **Client ID** in the Setup Dashboard (saved to gitignored `config.json`), and supply your **Client Secret** via `OSU_CLIENT_SECRET` env var or the dashboard secret field (saved only to gitignored `config.local.json`, mode `0600`).
   - **Never commit `config.json`, `config.local.json`, `.secrets/`, `.env*`, or `data/` to git.** Your secret is never returned by `/api/config`, `/api/state`, `/api/stream`, or error logs.

---

## Streamlabs Desktop & OBS Setup

1. In Streamlabs Desktop, click **`+` Add Source → Browser Source**.
2. Paste your copied URL from the Setup Dashboard (for example: `http://127.0.0.1:3727/overlay/tracker?layout=slot&w=462&h=540`).
3. Set **Width** and **Height** to match your slot (`462 × 540` for no-cam slot, `462 × 256` for with-cam compact slot).
4. Leave **Custom CSS** empty (the page background is already transparent, with `12px` inner padding for rounded scene frames).
5. Uncheck **Shutdown source when not visible** (keeps SSE connected when switching scenes); **Refresh browser when scene becomes active** is optional since SSE auto-reconnects silently.

**OBS Studio equivalent:** Add **Browser** source → set URL, Width, and Height → leave Custom CSS empty → uncheck **Shutdown source when not visible**.

See [docs/STREAMLABS_SETUP.md](docs/STREAMLABS_SETUP.md) for full details and troubleshooting.

---

## Layouts & Legacy Route Presets

| Route / Query | Dimensions | Purpose |
| --- | --- | --- |
| `/overlay/tracker?layout=slot&w=462&h=540` | `462 × 540` | Default full vertical stack (Rank Graph, Now Playing, Live/What-If, Session & Last Play) |
| `/overlay/tracker?layout=slot-compact&w=462&h=256` | `462 × 256` | Compact 2-column preset for scenes with a camera |
| `/overlay/tracker?layout=wide&w=640&h=200` | `640 × 200` | Horizontal bar layout |
| `/overlay/tracker?layout=compact&w=360&h=120` | `360 × 120` | Single-card Now Playing strip |
| `/overlay/tracker?layout=minimal&w=360&h=56` | `360 × 56` | Single-line under-cam ticker |
| `/overlay/full`, `/overlay/rank-graph`, `/overlay/now-playing`, `/overlay/session` | Preset sizes | Backward-compatible presets powered by the same renderer |

---

## URL Query Parameters

Query parameters override `config.json` defaults per Browser Source:

| Parameter | Values / Range | Default | Description |
| --- | --- | --- | --- |
| `layout` | `slot`, `slot-compact`, `wide`, `compact`, `minimal` | `slot` | Responsive container layout |
| `w` / `h` | `240..1920` / `56..1080` | `462` / `540` | Exact root overlay dimensions in pixels |
| `scale` | `0.25..4` | `1` | Uniform CSS zoom multiplier |
| `theme` | `vidoxlabs`, `dark-glass`, `osu-pink`, `minimal-transparent` | `vidoxlabs` | Visual preset |
| `accent` / `accent2` | `#RRGGBB` | `#8B5CF6` / `#06B6D4` | Primary and secondary gradient accents |
| `radius` | `0..32` | `16` | Panel corner radius in pixels |
| `opacity` | `0..1` | `0.88` | Panel background opacity |
| `glass` | `0` or `1` | `1` | Toggle backdrop blur (`0` = solid dark panel) |
| `days` | `7`, `14`, `30` | `7` | Rolling rank bar graph window |
| `panels` | Comma list of `now-playing,live,session,recent-best,rank-graph` | `now-playing,live,session,rank-graph` | Visible panels |
| `order` | Comma list of panel IDs | `now-playing,live,session,rank-graph` | Display order |
| `hide` | Comma list of panel IDs | — | Panels to exclude from this source |
| `hideStats` | `0` or `1` | `0` | Hide star/BPM/AR/OD/mod chips on Now Playing |
| `lang` | BCP-47 tag (e.g. `en-US`) | `en` | Locale formatting tag |
| `demo` | `0` or `1` | `0` | Force deterministic Demo Mode preview |
| `debug` | `0` or `1` | `0` | Show sanitized connection/error status pills |
| `fps` | `10..60` | `60` | Frame-rate cap for number tween animations |

---

## Capability Matrix by OS

| Capability | macOS | Windows | Linux | How It Works |
| --- | --- | --- | --- | --- |
| **Baseline (Maps, Screens, Rank Graph, Session, Last Play, Recent Best)** | Supported | Supported | Supported | osu!lazer log tailing (`runtime.log` + `network.log`) + osu! API v2 |
| **Calculated What-If PP (95/98/99/100%)** | Supported | Supported | Supported | Cached osu! API v2 beatmap attributes (`POST /beatmaps/{id}/attributes`) |
| **Live Mid-Song PP, Combo & Hit Counts** | Shows `—` | Supported (opt-in) | Supported (opt-in) | Optional `TosuProvider` WebSocket client (`ws://127.0.0.1:24050/websocket/v2`) |

> **Why no RAM reading on macOS?** Apple's System Integrity Protection (SIP) and Hardened Runtime block cross-process memory inspection, and `tosu` has no native macOS build. `osuLiveTrack` never disables OS protections or asks for Accessibility/Screen Recording permissions.

---

## Troubleshooting

- **Blank Browser Source:** Verify `npm start` is running on `http://127.0.0.1:3727/` and check Width/Height in Streamlabs match your `w=`/`h=` params.
- **Stale / Reconnecting pill:** The overlay dims and displays `RECONNECTING…` if the local server stops, then resumes automatically over SSE with exponential backoff when the server returns.
- **osu!lazer logs not detected:** Launch osu!lazer once so it creates its logs folder (`~/Library/Application Support/osu/logs` on macOS, `%APPDATA%\osu\logs` on Windows, `~/.local/share/osu/logs` on Linux), or set `lazer.logsPath` in the dashboard.
- **Port already in use:** Change `server.port` in `config.json` (or via the dashboard).

---

## Documentation & Architecture

![Architecture Diagram](docs/assets/architecture.svg)

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — `TrackerState` v2 schema, `DataProvider` contracts, security model, osu!lazer log signatures, and `what-if` PP calculation.
- [docs/DESIGN.md](docs/DESIGN.md) — `--olt-*` tokens, self-hosted Inter + JetBrains Mono fonts, `vidoxlabs` theme, container-query layouts, and accessibility fallbacks.
- [docs/STREAMLABS_SETUP.md](docs/STREAMLABS_SETUP.md) — Detailed Streamlabs/OBS walkthrough.

## License

MIT License — see [LICENSE](LICENSE). Copyright © 2026 Vioxniv.
