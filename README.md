![osuLiveTrack Banner](docs/assets/banner.svg)

> **Project Status:** Initial documentation, architecture, visual design system, and repository scaffold (`v0.1.0-docs`). Runtime code and tests land next in `v0.1`. All visuals below are design previews/placeholders.

**osuLiveTrack** is a lightweight, open-source Streamlabs Browser Source overlay and rank progress tracker built primarily for **osu!lazer** on **macOS, Windows, and Linux**.

Its centerpiece is an **inverted rolling rank bar graph** (default 7 days, configurable up to 30 days) so viewers can immediately see weekly rank growth at a glance, paired with a live **current beatmap card** and **post-play scoring & session stats** — without requiring Windows-only RAM scraping.

---

## Why osuLiveTrack?

Existing osu! overlays generally fall into two buckets:
- **RAM memory readers** (such as `tosu` or `StreamCompanion`): great for live mid-song PP on Windows/Linux, but **not supported on macOS**, where System Integrity Protection (SIP) and Hardened Runtime block cross-process memory reading.
- **Polling stat trackers** (such as `osu-tracker`): track session deltas via the osu! API, but don't provide a modern, Streamlabs-ready visual rank progression graph or live osu!lazer beatmap state out of the box.

**osuLiveTrack** bridges that gap cleanly across every desktop OS osu!lazer runs on:
1. Tails **osu!lazer's local log files** (`runtime.log` + `network.log`) for instant screen transitions, active beatmap detection, and score-submission triggers — zero special OS permissions required.
2. Enriches telemetry with **osu! API v2** (OAuth2 Client Credentials) to seed your daily `rank_history` immediately on day one and fetch beatmap artwork, star ratings, and submitted score stats.
3. Serves sleek, transparent-background **Streamlabs Browser Source** routes over a local loopback server (`http://127.0.0.1:3727`) with live SSE updates and a zero-config **Demo Mode** for sizing your stream layout first.

---

## Overlay Preview & Streamlabs Routes

![Overlay Design Preview](docs/assets/overlay-preview.svg)

Add any route below as a **Browser Source** in Streamlabs Desktop (or OBS Studio). A clean URL stays synced live with edits you make in the dashboard; optional query parameters (`?days=14&theme=osu-pink`) let you override settings per source.

| Route | Purpose | Recommended Size |
| --- | --- | --- |
| `/overlay/full` | Combined stack: Rank Graph + Now Playing + Session & Last Play | `360 × 460` |
| `/overlay/rank-graph` | Standalone rolling 7d / 14d / 30d inverted rank bar graph | `360 × 220` |
| `/overlay/now-playing` | Standalone beatmap cover, metadata, and `PLAYING` / `BROWSING` / `RESULTS` / `IDLE` state | `360 × 120` |
| `/overlay/session` | Standalone session rank/PP delta, play count, and latest play summary | `360 × 110` |

See [docs/STREAMLABS_SETUP.md](docs/STREAMLABS_SETUP.md) for the step-by-step Streamlabs walkthrough.

---

## Key Features

- **Inverted Rising Rank Bar Graph:** Lower rank numbers are better in osu!, so bars scale upward as you climb (`worst = 28%`, `best = 100%`, `flat = 60%`). Seeded immediately from osu! API v2 `rank_history` and updated live from local snapshots (`data/history.json`) bucketed by your local calendar day.
- **Cross-Platform osu!lazer Detection:** Automatically locates osu!lazer's log directory on macOS (`~/Library/Application Support/osu/logs`), Windows (`%APPDATA%/osu/logs`), and Linux (`$XDG_DATA_HOME/osu/logs` / `~/.local/share/osu/logs`), handling timestamped log rotation across game restarts.
- **Instant Post-Play & Session Tracking:** Listens for osu!lazer's `Score submission completed!` event to refresh your latest play (grade, accuracy, PP, combo, mods) and session deltas without hammering API rate limits.
- **Local / Unranked Map Fallback:** When playing unsubmitted or local beatmaps, falls back gracefully to map metadata parsed directly from `runtime.log`.
- **Built-in Setup Dashboard (`/`):** Configure your osu! username, game mode (`osu`, `taiko`, `fruits`, `mania`), OAuth Client ID/Secret, theme preset (`dark-glass`, `osu-pink`, `minimal-transparent`), day window, and section toggles with a live preview and one-click **Copy Streamlabs URL**.
- **Privacy & Security by Design:** Binds to `127.0.0.1` by default, stores credentials in gitignored `config.json`, and never exposes `clientSecret` or OAuth bearer tokens to browser views or SSE streams.

---

## Architecture Overview

![Architecture Diagram](docs/assets/architecture.svg)

`osuLiveTrack` separates external telemetry (`src/providers/`), state & persistence (`src/core/`), local HTTP/SSE delivery (`src/server/`), and rendering (`web/`). Because all overlays consume a normalized `TrackerState` stream rather than raw osu! API payloads, future providers (such as optional `tosu` WebSocket support on Windows/Linux or `client.realm` local score reading) can be plugged in without touching overlay UI code.

Read the full technical specification in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## Planned Quick Start (`v0.1`)

Once the `v0.1` runtime lands, running `osuLiveTrack` will require **Node.js 20+** (or Bun):

```bash
git clone https://github.com/Vioxniv/osuLiveTrack.git
cd osuLiveTrack
npm install
npm start
```

1. Open `http://127.0.0.1:3727/` in your browser (starts in **Demo Mode** immediately so you can preview overlays right away).
2. Create an OAuth application in your [osu! account settings](https://osu.ppy.sh/home/account/edit#oauth) (no callback URL needed) and paste your **Client ID**, **Client Secret**, and **Username** into the dashboard.
3. Click **Copy Streamlabs URL** and paste it into a Streamlabs **Browser Source** (`360 × 460` for `/overlay/full`).

---

## Repository Structure

```text
osuLiveTrack/
├── docs/
│   ├── ARCHITECTURE.md                  # System architecture, log signatures, API & state contracts
│   ├── DESIGN.md                        # --olt-* visual tokens, crystal glass shell, themes, a11y
│   ├── STREAMLABS_SETUP.md              # OAuth setup, Streamlabs Browser Source & OS path guide
│   ├── assets/
│   │   ├── banner.svg                   # Repository header banner
│   │   ├── overlay-preview.svg          # Design preview placeholder & Streamlabs layout guide
│   │   └── architecture.svg             # 4-stage telemetry pipeline diagram
│   └── superpowers/specs/
│       └── 2026-11-28-osulivetrack-design.md  # Approved project design specification
├── src/
│   ├── providers/                       # DataProvider contract (OsuApi, LazerLogWatcher, Demo)
│   ├── core/                            # StateStore, HistoryStore, ConfigStore
│   └── server/                          # Local HTTP + SSE server (127.0.0.1:3727)
├── web/                                 # Setup Dashboard (/) & Streamlabs overlays (/overlay/*)
├── tests/                               # Unit & contract test plans
├── config.example.json                  # Safe configuration template
├── package.json                         # Node 20+ ES module package manifest
└── LICENSE                              # MIT License
```

---

## Documentation Index

- **[Architecture Blueprint](docs/ARCHITECTURE.md)** — Provider contracts, verified osu!lazer log signatures, OAuth2 polling & debouncing, local-day rank bucketing, and SSE API.
- **[Visual Design System](docs/DESIGN.md)** — `--olt-*` tokens, double-bezel crystal glass specification, contrast rules, theme presets, and accessibility fallbacks.
- **[Streamlabs Setup Guide](docs/STREAMLABS_SETUP.md)** — OAuth credential setup, Browser Source dimensions, live SSE sync vs. query overrides, and OS troubleshooting.
- **[Design Specification](docs/superpowers/specs/2026-11-28-osulivetrack-design.md)** — Project scope, non-goals, architectural trade-offs, and settled design decisions.

---

## Roadmap

- **v0.1 — Core Server & Overlays:** Implement `LazerLogWatcher`, `OsuApiProvider`, `DemoProvider`, `StateStore`, `HistoryStore`, `ConfigStore`, local HTTP/SSE server, Setup Dashboard, and all four Streamlabs overlay routes with full unit tests.
- **v0.2 — Polish & Packaging:** Double-clickable macOS `.command` / Windows `.bat` launchers, `bun build --compile` single-executable releases, custom CSS theme overrides, and live Streamlabs screenshots replacing placeholder diagrams.
- **Future Extensions:** Optional `TosuProvider` (Windows/Linux live mid-song PP/combo bridge) and read-only `RealmProvider` (`client.realm` offline score history).

---

## License

Released under the [MIT License](LICENSE). Copyright © 2026 Vioxniv.
