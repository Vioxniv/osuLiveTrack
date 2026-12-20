# osuLiveTrack Architecture

![osuLiveTrack System Architecture (SVG Diagram)](assets/architecture.svg)

This document describes the implemented architecture of **osuLiveTrack** (`schemaVersion: 2`): provider contracts, CLI/setup/doctor entrypoints, loopback server security, osu!lazer log signatures, osu! API v2 etiquette, `what-if` PP calculation, optional `TosuProvider` support, rank/session persistence, and the local player coach.

---

## 1. Platform Reality & Capability Tiers

Because macOS System Integrity Protection (SIP) and Hardened Runtime block user-space cross-process memory reading, `tosu` does not ship a macOS build. **osuLiveTrack** isolates all telemetry behind `DataProvider` and exposes an honest OS capability matrix at `GET /api/capabilities`:

1. **Baseline (macOS, Windows, Linux — zero privileges):**
   - `LazerLogWatcher` tails osu!lazer's `runtime.log` and `network.log` for screen transitions, active beatmaps, local map fallback names, and `Score submission completed!` events.
   - `OsuApiProvider` fetches profile stats, `rank_history`, beatmap metadata/covers, recent plays (`include_fails=1`), and recent best plays.
2. **Calculated What-If PP (macOS, Windows, Linux):**
   - `src/providers/what-if.ts` computes 95%, 98%, 99%, and 100% what-if PP from cached `POST /api/v2/beatmaps/{id}/attributes` responses (labeled `WHAT-IF`, `source: 'calc'`). mania, catch, and taiko are ports of osu!'s official `*PerformanceCalculator` formulas validated against awarded pp; osu!standard is an estimate because the live formula needs attributes the API does not return.
   - *Design choice (`rosu-pp-js` vs. API attributes):* `osuLiveTrack` uses API difficulty attributes by default for zero native/WASM bundle weight and full MIT compatibility; `rosu-pp-js` (MIT) remains a clean future opt-in flag when offline `.osu` file parsing is added.
3. **Live Mid-Song Telemetry (Windows / Linux opt-in):**
   - `TosuProvider` (`src/providers/tosu-provider.ts`) connects over WebSocket to a locally running `tosu` v2 server (`ws://127.0.0.1:24050/websocket/v2` default) with exponential backoff reconnect.
   - On macOS (`process.platform === 'darwin'`) or when `tosu` is disabled/absent, `osuLiveTrack` reports live in-play unavailable (`what-if shown instead`) and renders `—` for mid-song live fields.

---

## 2. Module Layout & CLI Scripts

- `src/core/types.ts`: `SLOT_DEFAULTS` (`462×540`, `462×256`, bounds `240..1920` × `48..1080`), `TrackerState` (`schemaVersion: 2`), `AppConfig`, `PublicConfig`, `CapabilitiesMatrix`.
- `src/core/config-store.ts`: Zod-validated `config.json`, cross-platform osu!lazer log path detection, and secret separation (`OSU_CLIENT_SECRET` env → `config.local.json` → `.secrets/osu.json`). `getPublicConfig()` exposes `hasClientSecret: boolean` only.
- `src/core/history-store.ts`: Persists local-calendar-day (`YYYY-MM-DD`) rank buckets and session baselines (`playCount`, `passes`, `fails`, `bestPlay`, `seenScoreIds`) in `<rootDir>/data/history.json`. Implements inverted bar scaling (`worst = 28%`, `best = 100%`, `flat = 60%`).
- `src/core/diagnostics.ts`: process-wide metrics recorder (counters, timings, gauges, events) flushed per interval to `data/logs/metrics.jsonl` with CPU %, RSS, and event-loop lag; endpoint paths are normalized (`/users/:user/...`) so no identifiers are logged. Summarized by `scripts/diag.mjs` and exposed at `GET /api/diagnostics`.
- `src/core/state-store.ts`: Holds normalized `TrackerState`, manages screen/live resets, and broadcasts updates to SSE subscribers.
- `src/providers/`:
  - `demo-provider.ts` (`DemoProvider`): Deterministic `BROWSING → PLAYING → RESULTS` cycle for out-of-the-box Streamlabs preview without credentials.
  - `lazer-log-patterns.ts` & `lazer-log-watcher.ts` (`LazerLogWatcher`): Version-tagged regexes (`2026.1`), rotation handling across `<epoch>.runtime.log` / `<epoch>.network.log`, partial-line buffering, stale-line hysteresis, and graceful API-only degradation.
  - `osu-api-provider.ts` (`OsuApiProvider`): Shared `fetch` client with `User-Agent: osuLiveTrack/<package version>`, `AbortController` cancellation, memory-only OAuth2 token refresh (60s early), `429` + `Retry-After` exponential backoff with jitter, 60s poll / 15s floor / idle backoff, request coalescing, oldest-to-newest recent-score hydration, beatmap selection sequence guard (`cancelPendingBeatmap` on local fallback), LRU beatmap & attribute caches, ~400ms song-select debounce, and `+2s`/`+6s` post-submit refresh.
  - `ruleset-watcher.ts` (`RulesetWatcher`): Polls `<lazer data dir>/game.ini` (`Ruleset = <shortName>`) once per second via `stat`; `bootstrap()` turns changes into live `switchGameMode()` calls. Providers read the active mode through an effective-config wrapper, and `StateStore.switchGameMode()` caches per-mode slices for instant switch-back. `OsuApiProvider` drops stale-mode responses and confirms the ruleset of each submitted score.
  - `tosu-provider.ts` (`TosuProvider`): Optional WebSocket v2 client (`ws`) with `NM` mod clearing only on active play frames and `CONNECTING` socket error-safe teardown.
- `src/server/`:
  - `security.ts`: Loopback `Host` allowlist (DNS-rebinding protection), `Origin` validation (allows missing/`null`/`file://` Origin on read-only Browser Source GETs; enforces loopback Origin on state-changing routes), 32-byte random per-run `X-OLT-Admin-Token`, `Content-Type: application/json` enforcement (`415`), and `sanitizeError()` secret/path redaction.
  - `query-params.ts`: Whitelisted query-parameter parser and range validator.
  - `http-server.ts`: Loopback `node:http` + SSE server (`/api/health`, `/api/capabilities`, `/api/urls`, `/api/state`, `/api/stream` with named `event: state` & `event: ping`, `/api/config`, `/api/session/reset`, `/api/refresh`, `/`, `/overlay/*`), IPv6 bracket formatting (`formatHostForUrl`), top-level async error catching, and file stream error cleanup.
- `scripts/`:
  - `launch.mjs` (double-click launchers + `osulivetrack` bin): dependency auto-install, then `start.mjs` with `--open-if-unconfigured`.
  - `lib/instance.mjs`: single-instance probe of `/api/health` used by `start.mjs` and `autostart.mjs`.
  - `autostart.mjs`: login-item install/uninstall/status (LaunchAgent / Startup-folder VBS / systemd user unit).
  - `start.mjs` & `lib/ensure-dist.mjs`: Node `>=20` check, automatic `tsc -p tsconfig.json` build when `dist/` is missing or stale, clean startup banner (`--open` support), and clean signal shutdown.
  - `setup.mjs`: Interactive TTY wizard with hidden no-echo secret prompt writing `config.local.json` (`0600`) and optional 1-call API check.
  - `doctor.mjs`: Read-only diagnostics with path/secret redaction by default (`--verbose` / `--offline`).
  - `smoke.mjs` (`test:smoke` + `--fresh-start`) and `leak-scan.mjs`: End-to-end process, SSE, security, and secret-hygiene verification.

---

## 3. Security Model Summary

1. Binds strictly to loopback (`127.0.0.1` by default; supports `localhost` and `[::1]`).
2. Rejects non-loopback `Host` headers (`403`) to prevent DNS-rebinding attacks.
3. Rejects foreign HTTP(S) `Origin` headers (`403`) and never emits `Access-Control-Allow-Origin: *`.
4. Requires per-run `X-OLT-Admin-Token` (injected into `/` HTML meta tag) + `Content-Type: application/json` (`415`) on all `POST` endpoints.
5. Never writes `clientSecret` to `config.json` and never includes `clientSecret` or bearer tokens in HTTP responses, SSE frames, `doctor` output, startup banners, or `connection.lastError`.

---

## 4. Local Player Coach

The breakdown and the companion are local pages for the player. The dashboard links to them. Coach data is served from `GET /api/coach`, separate from the overlay `state` event, which stays free of coach fields. Viewers keep the existing stream overlay.

The player copies a Q4 GGUF of about 0.5 to 0.6 GB (Qwen 3.5 0.8B class) into `data/models/`. The app does not download the model. An optional SVG at `data/skins/companion.svg` reskins the companion. A missing SVG uses the built-in image, then plain text if that image fails.

With no credentials, no stored plays, or no model file, the tracker still runs. The companion shows a fixed empty state for that case: `no-credentials`, `no-plays`, or `no-model`. A missing client secret is `no-credentials` even when the model file and the play list are also absent.

The companion is a normal local window. Exclusive fullscreen covers it. There is no hosted account.
