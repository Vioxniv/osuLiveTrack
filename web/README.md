# Web Dashboard & Overlays (`web/`)

> **Status:** Scaffold placeholder — implementation lands in `v0.1`. See [docs/DESIGN.md](../docs/DESIGN.md) and [docs/STREAMLABS_SETUP.md](../docs/STREAMLABS_SETUP.md).

## Planned Routes

- `/`: Setup Dashboard for OAuth credentials, osu! username/mode, auto-detected osu!lazer logs folder, theme/day-range/visibility controls, live preview, and one-click "Copy Streamlabs URL" with recommended dimensions.
- `/overlay/full` (`360x460`): Combined vertical stack (Rank Graph + Current Map + Session & Last Play).
- `/overlay/rank-graph` (`360x220`): Standalone rolling rank progress bar graph.
- `/overlay/now-playing` (`360x120`): Standalone current beatmap card and play-state badge.
- `/overlay/session` (`360x110`): Standalone session deltas and latest play summary.

## Shared Client Primitives

- `overlay-client.js`: Lightweight, auto-reconnecting SSE subscriber that preserves the last visible frame during reconnects and merges URL query-param overrides (`?days=14&theme=osu-pink`) over live dashboard defaults.
- `tokens.css` / `overlay.css`: `--olt-*` CSS custom properties implementing the double-bezel crystal glass aesthetic, `tabular-nums` metrics, and `prefers-reduced-motion` / `prefers-reduced-transparency` fallbacks.
