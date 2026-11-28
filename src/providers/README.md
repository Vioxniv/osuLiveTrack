# Providers (`src/providers/`)

> **Status:** Scaffold placeholder — implementation lands in `v0.1`. See [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md) for full contracts.

## Planned Responsibility

All external telemetry sources implement the unified `DataProvider` interface (`start()`, `stop()`, `refresh()`), isolating raw API/log/memory formats from `StateStore` and the web overlays.

### Planned Modules

- `types.ts`: `DataProvider` interface and provider event/callback types.
- `osu-api.ts` (`OsuApiProvider`): OAuth2 Client Credentials (`client_credentials`, `scope=public`), in-memory bearer token refresh, user/rank_history polling (60s default, 15s floor), recent scores fetch (`include_fails=1`), beatmap metadata cache with ~400ms selection debounce, and 2s + 6s post-submission refresh.
- `lazer-log-watcher.ts` (`LazerLogWatcher`): Cross-platform tailing of the newest `<epoch>.runtime.log` and `<epoch>.network.log` files, handling log rotation across osu!lazer restarts and falling back to log-parsed map text for local/unranked beatmaps.
- `demo.ts` (`DemoProvider`): Realistic synthetic state for out-of-the-box Streamlabs sizing and preview before OAuth credentials are configured.

### Future Extension Points

- `TosuProvider`: Optional WebSocket bridge for Windows/Linux users who want mid-song hit-by-hit PP and combo alongside `osuLiveTrack`.
- `RealmProvider`: Optional read-only inspection of osu!lazer's `client.realm` database for offline local scores and beatmap metadata.
