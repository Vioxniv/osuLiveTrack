# osuLiveTrack — Design Document

**Date:** 2026-11-28  
**Owner:** Vioxniv  
**Status:** Approved (Pre-Implementation Specification)

---

## 1. Intent & Why

Build **`osuLiveTrack`**, a personal open-source Streamlabs Browser Source overlay & rank progress tracker hosted under the `Vioxniv` GitHub account, targeting **osu!lazer** primarily and working cleanly across **macOS, Windows, and Linux**.

The core goal is a super simple, genuinely good-looking stream overlay centered on a **rolling rank progress bar graph** (default 7 days, configurable up to 30 days) so viewers can immediately see weekly rank climb at a glance, paired with **current beatmap** and **post-play scoring/session stats**, with minimal-friction Streamlabs integration.

---

## 2. Goals, Non-Goals, Anti-Goals

### Goals
- **Streamlabs-Ready Browser Source Overlays:** Transparent backgrounds, smooth live SSE updates, double-bezel crystal glass styling, and modular routes (`/overlay/full`, `/overlay/rank-graph`, `/overlay/now-playing`, `/overlay/session`).
- **Rolling Rank Bar Graph:** Seeded immediately from osu! API v2's `rank_history` and updated live from local snapshots (`data/history.json`). Bars rise upward as rank improves (lower rank number = taller bar), paired with exact `#rank` labels and an N-day delta badge.
- **Current Beatmap & Play-State Detection:** Cross-platform osu!lazer log tailing (`network.log` + `runtime.log`) enriched with osu! API v2 beatmap metadata (cover art, title, artist, difficulty, star rating, BPM, AR/OD/CS/HP) and graceful fallback to log-parsed map text for local/unranked maps.
- **Instant Post-Play Score & Session Stats:** Triggered by osu!lazer's `Score submission completed!` log event (plus fallback polling), showing latest play grade/accuracy/PP/combo/mods plus session rank delta, PP delta, play count, and manual session reset.
- **Built-in Setup Dashboard (`http://127.0.0.1:3727/`):** Configure osu! username, game mode (`osu`, `taiko`, `fruits`, `mania`), OAuth Client ID/Secret, auto-detected osu!lazer logs folder, theme/day-range/visibility controls, live preview, and one-click **Copy Streamlabs URL** with recommended dimensions.
- **Out-of-the-Box Demo Mode:** Realistic sample data when OAuth credentials aren't configured yet so anyone can test Streamlabs layout and sizing immediately.
- **Scalable Open-Source Architecture:** Clean provider/store/server/overlay boundaries (MIT license, zero private data committed).

### Non-Goals (v1)
- No mid-song hit-by-hit live PP/combo/UR memory reading (macOS blocks RAM scraping under SIP/Hardened Runtime; `tosu` does not support macOS).
- No Electron/Tauri native desktop app wrapper or macOS Gatekeeper notarization.
- No cloud backend or external database; runs 100% locally.
- No third-party external score-rank mirror APIs.

### Anti-Goals
- Confusing non-inverted rank bars where improving rank shrinks the bar.
- Ugly developer-table styling on stream.
- Requiring users to hand-edit JSON files or hunt down macOS hidden folders.
- Exposing OAuth `clientSecret` or bearer tokens to browser/SSE endpoints or git.
- Coupling overlay markup tightly to raw osu! API v2 schemas (would block future providers like `tosu` or `client.realm`).

---

## 3. Approaches Considered & Selected

### Selected — Approach 1: Modular TypeScript Local Server + Static Web Overlays
- **4 clean layers:**
  1. `src/providers/` (`DataProvider` contract: `OsuApiProvider`, `LazerLogWatcher`, `DemoProvider`; designed so future `TosuProvider` or `RealmProvider` plugs in without touching overlays).
  2. `src/core/` (`StateStore` holding normalized `TrackerState`, `HistoryStore` merging API `rank_history` + local snapshots per user/mode into local-day buckets & session baseline, `ConfigStore` with OS path detection).
  3. `src/server/` (Local HTTP + SSE server on `127.0.0.1:3727`: `/api/state`, `/api/stream`, `/api/config`, `/api/session/reset`, `/api/refresh`, static serving of dashboard & overlays).
  4. `web/` (Setup Dashboard at `/` + modular overlays at `/overlay/full`, `/overlay/rank-graph`, `/overlay/now-playing`, `/overlay/session`, sharing an auto-reconnecting SSE `overlay-client.js` and `--olt-*` CSS tokens).
- **Why it wins:** Single language across backend and overlays, tiny memory footprint, works identically on Node 20+ and Bun across macOS/Windows/Linux, trivial for contributors to extend or theme.

### Rejected Alternatives
- **Approach 2 (Python backend + web overlay):** Two-language split, rougher cross-platform runtime setup for non-technical osu! players.
- **Approach 3 (Electron / Tauri desktop app):** Heavyweight build pipeline and hits macOS Gatekeeper notarization friction for v1.

---

## 4. Overlay Layout & Streamlabs Dimensions

- `/overlay/full` (`360 × 460`) — Combined vertical stack sized to fit cleanly in a stream sidebar beneath a webcam:

```text
+--------------------------------------+
| GLOBAL RANK              ▲ 1,240 7d  |
| #42,180   4,812 pp         osu! std  |
|                                      |
|                           42.2k      |
|                     42.4k [███]      |
|               42.6k [███] [███]      |
|        43.1k [███]  [███] [███]      |
|  [███] [███] [███]  [███] [███]      |
|   Mon   Tue   Wed    Thu   Today     |
+--------------------------------------+
| [COVER]  Split EX (Inst.)  [PLAYING] |
|          Ardolf · HIMITSU'S NORMAL   |
|          ★ 4.82  180 BPM  AR9 OD8    |
+--------------------------------------+
| SESSION  Rank ▲142  PP +18.4  6 plays|
| LAST     [S] 98.42% · 142pp · HD     |
+--------------------------------------+
```

- Standalone routes: `/overlay/rank-graph` (`360 × 220`), `/overlay/now-playing` (`360 × 120`), `/overlay/session` (`360 × 110`).
- **Inverted bar math:** Worst rank in window = `28%` height, best rank = `100%`, flat history = `60%`. Auto-thins axis/value labels on 14d/30d views.

---

## 5. Settled Design Decisions

1. **Session persistence & startup hydration:** Session baseline (`startRank`, `startPp`), `playCount`, and `seenScoreIds` persist in `data/history.json` so a server restart mid-stream does not wipe session deltas. Resets occur via **Reset Session** in the dashboard (or when changing username/mode). On startup, `lastPlay` hydrates from the latest osu! API score; submitted plays (passes and fails, clearly badged) update it.
2. **Idle & screen-state visibility:** `SoloSongSelect` shows the highlighted map (`BROWSING`), gameplay (`SoloPlayer` / `MultiplayerPlayer` / `PlaylistPlayer`) shows `PLAYING`, `SoloResultsScreen` shows `RESULTS`, and `MainMenu` / `Host execution state changed to Stopped` shows `IDLE` (keeping Rank Graph and Session visible while Now Playing shows idle or collapses when `collapseWhenIdle` is enabled).
3. **Latest play placement:** Lives permanently as the compact bottom row of `/overlay/session` (and `/overlay/full`) rather than disappearing after a timer.
4. **Live Streamlabs sync:** **Copy Streamlabs URL** copies the clean route (`http://127.0.0.1:3727/overlay/full`) so dashboard edits propagate live over SSE; optional query parameters (`?days=14&theme=osu-pink`) override per source.
5. **Local-time rank buckets & N-day delta:** Daily bars bucket by **local calendar day** (`YYYY-MM-DD`), today's bar shows the latest live rank, and the N-day delta compares today against the first visible bar in the window so the badge always matches the chart.

---

## 6. Left to the Builder (`v0.1` Implementation)

- Minimal HTTP/validation dependencies (Node built-in `http` or lightweight TypeScript stack compatible with Node 20+ and Bun).
- Exact SVG/CSS chart transitions, unit/contract tests (`node:test` or Vitest), and double-clickable `.command` / `.bat` launcher scripts.
