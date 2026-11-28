# osuLiveTrack Architecture

![osuLiveTrack System Architecture](assets/architecture.svg)

This document defines the technical architecture, module contracts, osu!lazer log parsing strategy, osu! API v2 integration, history/session persistence, and HTTP/SSE interfaces for **osuLiveTrack**.

---

## 1. Platform Constraint & Core Insight (Why No RAM Scraping)

Traditional osu! stream overlays (`tosu`, `gosumemory`, `StreamCompanion`) read the game process's RAM directly to extract live hit-by-hit PP, combo, and unstable rate. On **macOS**, System Integrity Protection (SIP) and Hardened Runtime restrictions prevent third-party user-space processes from reading `osu!lazer` memory without disabling OS security or signing with privileged entitlements. As a result, `tosu`'s process reader does not support macOS.

**osuLiveTrack** solves this portably across **macOS, Windows, and Linux** by combining two zero-privilege telemetry sources:
1. **osu!lazer local logs (`runtime.log` and `network.log`)** — written continuously by osu!lazer with timestamps, screen transitions, active beatmap IDs/names, and exact score-submission completion events.
2. **osu! API v2 (OAuth2 Client Credentials)** — supplies daily `rank_history`, global/country rank, PP, beatmap metadata/artwork, and submitted score details.

> **Scope Trade-off (v1):** `osuLiveTrack` intentionally omits mid-song hit-by-hit PP/combo counters in `v1` so the exact same codebase works out of the box on macOS, Windows, and Linux. Because overlays consume a normalized `TrackerState` via `DataProvider`, an optional `TosuProvider` for Windows/Linux can be added in a future release with zero overlay changes.

---

## 2. End-to-End Data Flow

```mermaid
flowchart LR
    subgraph Providers["1. Data Providers"]
        Logs["LazerLogWatcher\n(runtime.log + network.log)"]
        Api["OsuApiProvider\n(osu! API v2 OAuth2)"]
        Demo["DemoProvider\n(Unconfigured fallback)"]
    end

    subgraph Core["2. Core Engine"]
        Config["ConfigStore\n(config.json + OS paths)"]
        History["HistoryStore\n(data/history.json)"]
        State["StateStore\n(Normalized TrackerState)"]
    end

    subgraph Server["3. Loopback Server (127.0.0.1:3727)"]
        HTTP["REST Endpoints\n(/api/state, /api/config,\n/api/session/reset, /api/refresh)"]
        SSE["SSE Stream\n(/api/stream)"]
    end

    subgraph Clients["4. Browser Clients"]
        Dash["Setup Dashboard (/)"]
        Overlay["Streamlabs Browser Sources\n(/overlay/full, /rank-graph,\n/now-playing, /session)"]
    end

    Logs -->|"Screen state, beatmap ID,\nscore submitted trigger"| State
    Logs -->|"Beatmap ID / submit event"| Api
    Api -->|"User stats, rank_history,\nbeatmap metadata, recent scores"| State
    Api -->|"Daily rank & score snapshots"| History
    Demo -->|"Mock state when unconfigured"| State
    Config -->|"Sanitized displayConfig & OS paths"| State
    History -->|"Scaled rank bars & session deltas"| State
    State --> HTTP
    State --> SSE
    HTTP --> Dash
    SSE --> Dash
    SSE --> Overlay
```

---

## 3. Normalized `TrackerState` Contract

Overlays never read raw osu! API v2 JSON or raw log lines. Everything flows through a single normalized `TrackerState` payload emitted by `StateStore`:

```ts
export type GameMode = 'osu' | 'taiko' | 'fruits' | 'mania';

export type ScreenState = 'IDLE' | 'BROWSING' | 'PLAYING' | 'RESULTS';

export type ThemePreset = 'dark-glass' | 'osu-pink' | 'minimal-transparent';

export interface RankBarPoint {
  date: string;          // Local calendar day: YYYY-MM-DD
  label: string;         // Short axis label, e.g. "Mon" or "Today"
  rank: number;          // Global rank integer (lower is better)
  heightPct: number;     // Inverted normalized height in [28, 100] (60 if flat)
  isToday: boolean;
}

export interface TrackerState {
  mode: 'live' | 'demo';
  gameMode: GameMode;
  profile: {
    userId: number | null;
    username: string;
    avatarUrl: string | null;
    countryCode: string | null;
    globalRank: number | null;
    countryRank: number | null;
    pp: number | null;
    accuracy: number | null;
  };
  rankHistory: {
    days: number;        // 7 | 14 | 30
    delta: number;       // Positive = climbed ranks (firstVisibleRank - todayRank)
    bars: RankBarPoint[];
  };
  screenState: ScreenState;
  lazerRunning: boolean;
  currentMap: {
    beatmapId: number | null;
    beatmapSetId: number | null;
    title: string;
    artist: string;
    mapper: string;
    difficulty: string;
    coverUrl: string | null;
    stars: number | null;
    bpm: number | null;
    ar: number | null;
    od: number | null;
    cs: number | null;
    hp: number | null;
    status: string | null; // ranked | loved | unranked | local
    source: 'api' | 'log-fallback' | 'demo';
  } | null;
  session: {
    startedAt: string;   // ISO timestamp
    startRank: number | null;
    startPp: number | null;
    rankDelta: number;   // startRank - currentRank (positive = gained ranks)
    ppDelta: number;     // currentPp - startPp
    playCount: number;
  };
  lastPlay: {
    scoreId: number | string;
    beatmapTitle: string;
    difficulty: string;
    grade: string;       // SS, S, A, B, C, D, F
    passed: boolean;
    accuracy: number;    // 0..100
    pp: number | null;
    score: number;
    maxCombo: number;
    mods: string[];
    playedAt: string;    // ISO timestamp
  } | null;
  displayConfig: {
    days: 7 | 14 | 30;
    theme: ThemePreset;
    showRankGraph: boolean;
    showNowPlaying: boolean;
    showSession: boolean;
    showLastPlay: boolean;
    showBeatmapStats: boolean;
    collapseWhenIdle: boolean;
  };
  connection: {
    apiStatus: 'ok' | 'unconfigured' | 'error' | 'demo';
    logStatus: 'watching' | 'waiting' | 'not-found';
    lastSyncedAt: string | null;
    lastError: string | null; // Sanitized message; never contains secrets/tokens
  };
}
```

---

## 4. Module Contracts

### 4.1 `DataProvider` Interface (`src/providers/types.ts`)

All telemetry sources share a lifecycle contract so providers can be swapped, combined, or extended cleanly:

```ts
export interface ProviderContext {
  getConfig(): PublicConfig;
  emit(event: ProviderEvent): void;
}

export interface DataProvider {
  readonly name: string;
  start(ctx: ProviderContext): Promise<void>;
  stop(): Promise<void>;
  refresh?(): Promise<void>;
}
```

**Planned Providers:**
- `LazerLogWatcher`: Emits `screenChanged`, `beatmapSelected`, `scoreSubmitted`, and `lazerStateChanged`.
- `OsuApiProvider`: Emits `profileSynced`, `beatmapResolved`, `recentScoresSynced`, and `apiStatusChanged`.
- `DemoProvider`: Emits realistic synthetic data whenever `clientId`, `clientSecret`, or `username` are missing or invalidly blank.
- **Future (`v0.2+`):** `TosuProvider` (WebSocket client to `127.0.0.1:24050/websocket/v2` on Windows/Linux) and `RealmProvider` (read-only `client.realm` local score lookup).

---

### 4.2 `LazerLogWatcher` (`src/providers/lazer-log-watcher.ts`)

#### Cross-Platform Log Directory Auto-Detection
When `lazer.logsPath` is `"auto"`, `ConfigStore` resolves the default directory per platform:

| OS | Default Path |
| --- | --- |
| **macOS** | `~/Library/Application Support/osu/logs` |
| **Linux** | `$XDG_DATA_HOME/osu/logs` (fallback `~/.local/share/osu/logs`) |
| **Windows** | `%APPDATA%\osu\logs` |

#### Log Rotation & Tailing
osu!lazer creates a new pair of timestamp-prefixed files on each launch:
- `<epoch>.runtime.log`
- `<epoch>.network.log`

`LazerLogWatcher`:
1. Scans the logs directory for the highest `<epoch>` pair on startup and watches the directory for newly created `<epoch>.runtime.log` / `<epoch>.network.log` files (re-attaching tail offsets on osu!lazer restart).
2. Reads newly appended bytes incrementally (preserving partial trailing lines across chunks) without polling the entire file.
3. Supports a manual `logsPath` override from the Setup Dashboard if a user uses a non-standard osu! data folder.

#### Verified osu!lazer Log Signatures
Verified against live osu!lazer logs:

| Event | Log File | Pattern / Signal | Resulting State |
| --- | --- | --- | --- |
| **Enter Gameplay** | `runtime.log` | `OsuScreenStack#... entered (SoloPlayer\|MultiplayerPlayer\|PlaylistPlayer)#` | `screenState = 'PLAYING'`, `lazerRunning = true` |
| **Results Screen** | `runtime.log` | `OsuScreenStack#... entered SoloResultsScreen#` | `screenState = 'RESULTS'` |
| **Song Select** | `runtime.log` | `OsuScreenStack#... entered SoloSongSelect#` (or `resume to SoloSongSelect#`) | `screenState = 'BROWSING'` |
| **Main Menu** | `runtime.log` | `OsuScreenStack#... entered MainMenu#` (or `resume to MainMenu#`) | `screenState = 'IDLE'` |
| **Client Exit** | `runtime.log` | `Host execution state changed to Stopped` | `screenState = 'IDLE'`, `lazerRunning = false` |
| **Local Map Text** | `runtime.log` | `Invalidating working beatmap cache for <Artist> - <Title> (<Mapper>) [<Difficulty>]` | Immediate fallback map text + local/unranked placeholder |
| **Beatmap API ID** | `network.log` | `https://osu.ppy.sh/api/v2/beatmaps/<beatmapId>/(solo/scores\|scores)` | Triggers debounced beatmap metadata lookup (`~400ms`) |
| **BeatmapSet ID** | `network.log` | `https://osu.ppy.sh/api/v2/beatmapsets/<beatmapSetId>` | Secondary ID hint if beatmap ID not yet seen |
| **Score Submitted** | `runtime.log` | `Score submission completed! (token:<token> id:<scoreId>)` | Triggers post-play API refresh (`+2s` and follow-up `+6s`) |

> **Local / Unranked Beatmap Fallback:** If a map has no beatmap ID in `network.log` (or the API returns 404 for an unsubmitted/local beatmap), `StateStore` keeps the parsed `<Artist>`, `<Title>`, `<Mapper>`, and `<Difficulty>` from `Invalidating working beatmap cache for ...` with `source: 'log-fallback'` so the Now Playing card still displays cleanly.

---

### 4.3 `OsuApiProvider` (`src/providers/osu-api.ts`)

- **Authentication:** OAuth2 Client Credentials grant (`POST https://osu.ppy.sh/oauth/token` with `grant_type=client_credentials` and `scope=public`). Access tokens are cached **in memory only** and refreshed 60 seconds prior to `expires_in`.
- **Endpoints Used:**
  - `GET /api/v2/users/{usernameOrId}/{mode}` — profile, global/country rank, PP, accuracy, and `rank_history.data` (array of daily global ranks).
  - `GET /api/v2/users/{userId}/scores/recent?include_fails=1&mode={mode}&limit=5` — latest submitted plays (passes and fails, flagged via `passed` boolean).
  - `GET /api/v2/beatmaps/{beatmapId}` — full beatmap + beatmapset metadata, cover image URL, star rating, BPM, CS/AR/OD/HP, and ranked status.
- **Caching, Debouncing & Rate-Limit Protection:**
  - **Beatmap cache:** Resolved beatmap objects are cached in memory by `beatmapId` for the lifetime of the process.
  - **Selection debounce (`400ms`):** Rapidly scrolling through `SoloSongSelect` emits bursty `beatmaps/{id}/scores` lines in `network.log`; `OsuApiProvider` waits `400ms` after the last selection change before calling `GET /api/beatmaps/{id}`.
  - **Background poll (`60s` default, `15s` minimum floor):** Keeps rank/profile synced even if osu!lazer logs aren't active.
  - **Post-submission refresh (`+2s` then `+6s`):** When `Score submission completed!` fires, `OsuApiProvider` schedules a fast refresh at `+2s` (captures the newly submitted score immediately) and a follow-up refresh at `+6s` (captures osu!'s asynchronous PP/rank recalculation).

---

### 4.4 `HistoryStore` (`src/core/history-store.ts`)

Persists longitudinal data in `data/history.json` (gitignored), keyed by `<userId>:<gameMode>` so switching modes (`osu`, `taiko`, `fruits`, `mania`) or accounts never mixes rank graphs or sessions.

#### Daily Rank Bucketing (Local Calendar Day)
- Keys daily buckets by **local calendar day** (`YYYY-MM-DD`) so late-night streams in local timezones do not split mid-session across UTC midnight.
- On startup / first API sync:
  1. Seeds missing historical days from osu! API v2's `rank_history.data` array, aligning the final element to today's local date and stepping backward one local day per entry.
  2. Overwrites or updates **today's** bucket whenever a live rank reading arrives from the profile endpoint (latest rank of the day wins).
- **Windowing:** Slices the trailing `N` days (`7`, `14`, or `30`). If fewer than `N` days exist for a brand-new account, pads cleanly with the available range.

#### Inverted Bar Height Formula
Because a **lower** rank number is better in osu!, bars invert around the min/max rank in the visible `N`-day window:

Let $r_{\min} = \min(\text{ranks})$ (best rank in window) and $r_{\max} = \max(\text{ranks})$ (worst rank in window):

- If $r_{\max} === r_{\min}$ (flat history):
  $$\text{heightPct} = 60$$
- Otherwise, for each bar with rank $r$:
  $$\text{heightPct} = 28 + \left(\frac{r_{\max} - r}{r_{\max} - r_{\min}}\right) \times 72$$

This guarantees:
- The worst rank in the window stays clearly visible at `28%` height (never `0px`).
- The best rank in the window reaches `100%` height.
- Zero division-by-zero edge cases when rank hasn't changed.

#### N-Day Delta
- $\text{delta} = r_{\text{firstVisibleBar}} - r_{\text{today}}$
- Positive values mean rank improved (climbed); negative values mean rank dropped. Matching the visible bars ensures the header badge (`▲ 1,240 (7d)`) always agrees with the chart on screen.

#### Session Persistence & Deduplication
- `session.startRank`, `session.startPp`, `session.playCount`, and a bounded list of `seenScoreIds` persist inside `data/history.json`.
- Surviving server restarts prevents mid-stream session loss; `POST /api/session/reset` (or switching username/mode) resets the baseline cleanly.
- On startup before a new play occurs, `lastPlay` hydrates from the latest score returned by `/scores/recent` so `/overlay/session` never renders an empty strip. Newly observed `scoreId` values increment `playCount` once.

---

### 4.5 `ConfigStore` & Security Boundary (`src/core/config-store.ts`)

- Reads/writes `config.json` in the project root (gitignored; template in `config.example.json`).
- **Loopback only:** Default bind host is `127.0.0.1`, port `3727`.
- **Secret isolation:** `ConfigStore.getPublicConfig()` omits `clientSecret` entirely (returning only `hasClientSecret: boolean`). Neither `/api/state`, `/api/stream`, nor `/api/config` ever serialize `clientSecret` or OAuth bearer tokens.

---

## 5. HTTP & SSE Server Contract (`src/server/`)

| Method & Route | Purpose | Notes |
| --- | --- | --- |
| `GET /` | Setup Dashboard | Credential form, OS log path, theme/day/visibility toggles, live preview, Copy URL |
| `GET /overlay/full` | Combined overlay (`360×460`) | Rank Graph + Now Playing + Session & Last Play |
| `GET /overlay/rank-graph` | Rank graph only (`360×220`) | Rolling inverted bar chart + header rank & delta |
| `GET /overlay/now-playing` | Now playing only (`360×120`) | Cover art, map metadata, status pill |
| `GET /overlay/session` | Session & last play (`360×110`) | Session rank/PP deltas, play count, latest play row |
| `GET /api/state` | Snapshot JSON | Returns sanitized `TrackerState` |
| `GET /api/stream` | Server-Sent Events | Sends initial `state` event on connect, then pushes diffs on change + periodic keepalive |
| `GET /api/config` | Read sanitized config | Returns public config + `hasClientSecret` flag + detected OS log path |
| `POST /api/config` | Save config | Validates inputs, updates `ConfigStore`, restarts/reconfigures providers, broadcasts updated `displayConfig` over SSE |
| `POST /api/session/reset` | Reset session | Sets `startRank`/`startPp` to current values and zeroes `playCount` |
| `POST /api/refresh` | Force sync | Triggers immediate `OsuApiProvider.refresh()` |

### Live Sync vs. Query-Param Precedence
- Clicking **Copy Streamlabs URL** copies the clean route (e.g., `http://127.0.0.1:3727/overlay/full`). Any change made in the Setup Dashboard (`theme`, `days`, visibility toggles) propagates live to Streamlabs over SSE without touching Streamlabs settings.
- Optional query parameters (e.g., `?days=14&theme=osu-pink&hideStats=1`) take precedence over dashboard `displayConfig` for that specific Browser Source instance.
