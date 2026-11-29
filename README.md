![osuLiveTrack Banner (SVG Concept Art)](docs/assets/banner.svg)

# osuLiveTrack

> Status: Pre-release (`v0.1.0-rc`) · Cross-platform (**macOS**, **Windows**, **Linux**)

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

Requires **Node.js 20+**:

```bash
git clone https://github.com/Vioxniv/osuLiveTrack.git
cd osuLiveTrack
npm ci
npm run setup
npm start
```

- **Zero-config Demo Mode:** You can skip `npm run setup` and run `npm start` right away to preview Streamlabs sizing with realistic simulated plays.
- **Auto-build:** `npm start` checks `dist/` and builds automatically on first launch or after source updates.
- **Open Dashboard Automatically:** `npm start -- --open` launches `http://127.0.0.1:3727/` in your browser.
- **Read-only Self-Check:** `npm run doctor` validates Node.js, `config.json`, credential presence (never printing secrets), redacted log path detection, recognized osu!lazer log signatures, and port status.

### Entering Your osu! Credentials

1. Open [osu! Account Settings → OAuth](https://osu.ppy.sh/home/account/edit#oauth) and click **New OAuth Application**.
2. Enter application name `osuLiveTrack` and a local callback URL (e.g. `http://127.0.0.1:3721/callback` or blank).
3. Run `npm run setup` (with hidden Client Secret input saved to gitignored `config.local.json` with mode `0600`) **or** set `OSU_CLIENT_ID` / `OSU_CLIENT_SECRET` in your environment **or** enter them in the local dashboard at `http://127.0.0.1:3727/`.
4. **Never commit `config.json`, `config.local.json`, `.secrets/`, `.env*`, or `data/`.** Secrets never appear in `/api/config`, `/api/state`, `/api/stream`, `npm run doctor`, or logs.

---

## Streamlabs Browser Source URLs

Run `npm start` and copy either URL from the terminal banner, `GET /api/urls`, or the **Copy** buttons on `http://127.0.0.1:3727/`:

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
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — `TrackerState` v2 schema, `DataProvider` contracts, loopback security, log signatures, and `what-if` PP math.
- [docs/DESIGN.md](docs/DESIGN.md) — `--olt-*` design tokens, self-hosted `Inter` + `JetBrains Mono` typography, and accessibility fallbacks.

## License

MIT License — see [LICENSE](LICENSE). Copyright © 2026 Vioxniv.
