# Core Engine (`src/core/`)

> **Status:** Scaffold placeholder — implementation lands in `v0.1`. See [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md) for full contracts.

## Planned Responsibility

Normalizes incoming provider events, persists local rank snapshots and session baselines, and manages validated user configuration.

### Planned Modules

- `state-store.ts` (`StateStore`): Holds the normalized `TrackerState` (`profile`, `rankHistory`, `currentMap`, `screenState`, `session`, `lastPlay`, `displayConfig`, `connection`), drives screen-state transitions (`IDLE`, `BROWSING`, `PLAYING`, `RESULTS`), and notifies SSE subscribers.
- `history-store.ts` (`HistoryStore`): Merges osu! API v2 daily `rank_history` with local snapshots in `data/history.json` bucketed by local calendar day (`YYYY-MM-DD`), persists session baselines and seen score IDs per user/mode, and computes inverted rank bar heights and N-day deltas.
- `config-store.ts` (`ConfigStore`): Loads and validates `config.json` (falling back to defaults/Demo Mode when unconfigured), auto-detects the osu!lazer logs directory on macOS, Windows, and Linux, and strips secrets (`clientSecret`, bearer tokens) from all public snapshots.
