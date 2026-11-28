# Local Server (`src/server/`)

> **Status:** Scaffold placeholder — implementation lands in `v0.1`. See [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md) for full contracts.

## Planned Responsibility

Hosts the local HTTP + Server-Sent Events (SSE) API and serves the Setup Dashboard and modular Browser Source overlays. Binds to `127.0.0.1:3727` by default so credentials and local log state never leave loopback without explicit configuration.

### Planned Endpoints

- `GET /api/state`: Returns sanitized `TrackerState` JSON (no `clientSecret` or OAuth tokens).
- `GET /api/stream`: Live SSE stream pushing state and display-config updates to connected Streamlabs Browser Sources and the dashboard preview.
- `GET /api/config` / `POST /api/config`: Reads (with masked secret indicator) and saves configuration changes.
- `POST /api/session/reset`: Resets the active session baseline, PP/rank deltas, and play counter.
- `POST /api/refresh`: Triggers an immediate manual osu! API v2 sync.
- Static routes for `/` (Setup Dashboard) and `/overlay/*` (Streamlabs Browser Sources).
