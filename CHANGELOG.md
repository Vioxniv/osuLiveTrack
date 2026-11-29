# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
