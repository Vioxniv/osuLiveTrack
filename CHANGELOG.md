# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] - 2026-12-05

### Added

- **Seamless game mode switching:** the active ruleset follows osu!lazer's selection (`game.ini` watcher, `src/providers/ruleset-watcher.ts`), confirmed per submitted score via `GET /scores/{id}` `ruleset_id`. It switches live without restarting providers, with per-mode stat caching for instant switch-back. Overlay numbers snap on a switch and show a `→ <mode>` cue.
- `osu.autoDetectMode` config (default `true`), `TrackerState.gameModeSource` (`config` / `lazer` / `score` / `manual`), `POST /api/mode`, `gameMode` in `/api/health`, and a dashboard header mode switch that updates live over SSE.
- **One-click start:** double-click launchers `osuLiveTrack.command` (macOS), `osuLiveTrack.cmd` (Windows), `osuLiveTrack.sh` (Linux) via `scripts/launch.mjs`. It auto-installs dependencies, builds, and opens the dashboard until credentials are set. Also exposed as the `osulivetrack` bin and `npm run launch`.
- **Single instance:** `npm start` / launchers detect an already-running osuLiveTrack and reuse it, and report clearly when another program holds the port.
- **Diagnostics log:** `data/logs/metrics.jsonl` (per-minute CPU, memory, event-loop lag, API requests per endpoint, cache hits, SSE bytes, log-watcher work, timings, plus mode-switch / score / rate-limit events; privacy-safe, 5 MB rotation), `npm run diag` report, and `GET /api/diagnostics`. Config: `diagnostics.enabled`, `diagnostics.intervalSeconds`.
- **Start at login:** `npm run autostart:install | uninstall | status` (macOS LaunchAgent, Windows Startup folder, Linux systemd user service with XDG autostart fallback); logs go to `data/logs/osulivetrack.log`.

### Fixed

- **What-if PP was far off outside osu!standard** (mania ~4–5× too high, taiko up to 8×, catch up to 25×). mania, catch, and taiko now use ports of osu!'s official performance calculators, validated against real scores (mania/catch exact, taiko within ~1–3%). Converts without ruleset attributes show `—` instead of native-mode numbers.
- In-flight API results for a previous mode can no longer overwrite the new mode's state, and plays from a newly entered mode are hydrated per mode.
- What-if PP is no longer computed for maps that can't be converted to the active ruleset (shown as `—`).
- The current map no longer flickers back to log-only text in mania: the osu! API prefixes difficulty names with the key count (`[4K] Hard`) while osu!lazer's log does not, and already-resolved maps are now re-resolved instantly from cache.
- Leaving the results screen no longer briefly reports `PLAYING` (osu!lazer unwinds its screen stack through the finished player).
- A mode switch no longer brings back the last ranked map after a local/unranked map was selected, and a slow score-ruleset lookup can no longer undo a newer ruleset switch.
- mania difficulties that differ only by key count (`[4K] Hard` / `[7K] Hard`) are never confused through their shared log name.
- Converted maps without ruleset attributes show `★ —` instead of the native mode's star rating.
- Changing the configured player clears the other modes' cached stats.
- Diagnostics keep recording after repeated log rotations on Windows; Linux autostart units escape `%` in paths.

### Changed

- The log watcher re-lists the osu!lazer logs folder every 5 s (or immediately when the active file disappears) instead of on every 500 ms poll; between scans it only reads the two active files.
- SSE state frames are not serialized when no overlay is connected.
- osu! API `User-Agent` reports the real package version.
- Map, artist and difficulty names from the osu! API and lazer logs are HTML-entity-decoded before display (defensive; the overlay escapes text itself).

## [0.1.0] - 2026-11-28

### Added

- **Transparent Streamlabs & OBS Overlay (`web/`):**
  - Inverted rolling rank bar graph (`7d`, `14d`, `30d`), **Now Playing**, **What-If / Live PP**, **Session & Last Play**, and **Recent Best** panels.
  - Primary scene slots: `layout=slot` (`462×540` no handcam) and `layout=slot-compact` (`462×256` with handcam), plus legacy/optional `wide`, `compact`, `minimal`, and preset routes.
  - Self-hosted `Inter` + `JetBrains Mono` typography (`web/fonts/`), `vidoxlabs` default dark-navy glass theme, container-query layouts, named `event: ping` SSE heartbeats, reconnect/stale states, and reduced-motion/transparency fallbacks.
- **One-Command Tooling & Setup Dashboard (`scripts/` & `web/`):**
  - `npm start` auto-builds `dist/` when missing/stale, prints a secret-free startup banner with ready-to-paste URLs, and supports `--open`.
  - `npm run setup` provides an interactive TTY wizard with hidden Client Secret entry (`config.local.json`, mode `0600`) and optional 1-call API check.
  - `npm run doctor` performs read-only diagnostics with default home-path & secret redaction (`--verbose` / `--offline`).
  - Dashboard (`http://127.0.0.1:3727/`) includes preset copy buttons fed by `GET /api/urls`.
- **Cross-Platform Providers (`src/providers/`):**
  - `DemoProvider` deterministic preview loop for out-of-the-box Streamlabs setup without API keys.
  - `LazerLogWatcher` cross-platform osu!lazer log tailer (`runtime.log` & `network.log`) with rotation handling, 16 KB line / 256 KB chunk caps, streaming `StringDecoder('utf8')`, stale-signature hysteresis, and per-signature counters.
  - `OsuApiProvider` with memory-only OAuth2 Client Credentials caching, `429` retry/backoff, 10s request timeouts, 40 req/min sliding-window rate limiting, beatmap/attribute LRU caching, selection debounce/sequence guards, and calculated `what-if` PP (`95/98/99/100%`).
  - Optional `TosuProvider` WebSocket v2 client for live mid-play telemetry on Windows and Linux.
- **Verification & Documentation:**
  - Unit tests (`npm test`), Playwright E2E visual & transparency suite (`npm run test:e2e`), smoke runner (`npm run test:smoke` & `--fresh-start`), fail-closed secret/PII scanner (`npm run leak-scan`), and 6-job cross-OS CI matrix.
  - Updated `README.md`, `docs/STREAMLABS_SETUP.md` (13-item Go live checklist & troubleshooting table), `docs/ARCHITECTURE.md`, and `docs/DESIGN.md`.

### Security

- Loopback-only HTTP + SSE binding (`127.0.0.1` / `localhost` / `[::1]`) with `Host` DNS-rebinding protection and `Origin` allowlisting (`403`).
- Per-run 32-byte `X-OLT-Admin-Token` and `Content-Type: application/json` (`415`) enforcement on all mutating `POST` routes.
- Separation of OAuth Client Secrets (`OSU_CLIENT_SECRET` env or untracked `config.local.json` mode `0600`) from `config.json`, error logs, `/api/*` responses, and `doctor` output.

### Platform Notes

- **macOS (primary target):** Full baseline telemetry, osu!lazer log tracking, rolling rank graph, session/recent best stats, and calculated **What-If PP**. Live mid-song RAM reading is unavailable under SIP/Hardened Runtime (`what-if` shown instead).
- **Windows / Linux:** Full baseline + optional `tosu` live mid-play telemetry (`ws://127.0.0.1:24050/websocket/v2`).
