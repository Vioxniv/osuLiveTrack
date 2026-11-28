# Test Suite (`tests/`)

> **Status:** Scaffold placeholder — unit and contract tests land alongside `v0.1`.

## Planned Coverage

- `lazer-log-watcher.test.ts`: Parses `OsuScreenStack` transitions (`SoloPlayer`, `MultiplayerPlayer`, `PlaylistPlayer`, `SoloResultsScreen`, `SoloSongSelect`, `MainMenu`, `Host execution state changed to Stopped`), `Score submission completed!`, `Invalidating working beatmap cache for ...`, `beatmaps/{id}/solo/scores`, `beatmaps/{id}/scores`, and timestamped `<epoch>` log-file rotation.
- `history-store.test.ts`: Local calendar day (`YYYY-MM-DD`) bucketing, merging API `rank_history` with today's live rank, inverted min-max bar scaling (worst = 28%, best = 100%, flat = 60%), N-day delta comparison, and session baseline/seen score ID persistence.
- `osu-api.test.ts`: Client-credentials token caching, beatmap lookup caching and ~400ms debouncing, 2s + 6s post-submission refresh scheduling, and rate-limit interval clamping (15s floor).
- `server.test.ts`: SSE initial snapshot + live broadcast, clean secret-stripping on `/api/state` and `/api/config`, and `/api/session/reset`.
