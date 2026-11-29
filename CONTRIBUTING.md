# Contributing to osuLiveTrack

Thanks for helping improve **osuLiveTrack**!

## Development Setup

Requires **Node.js 20+**:

```bash
npm ci
npm run lint
npm run typecheck
npm test
npm run build
```

## Rules for Contributors

1. **Never commit secrets or local configs.** Keep `config.json`, `config.local.json`, `.secrets/`, `.env*`, and `data/` untracked.
2. **Keep overlays OS-agnostic.** Any new telemetry source must implement `DataProvider` and degrade gracefully when unavailable (for example, macOS does not support cross-process RAM reading).
3. **Run the checks before opening a PR:**
   - `npm run lint`
   - `npm run typecheck`
   - `npm test`
   - `npm run build`
   - `npm run leak-scan`
4. Keep PRs focused on a single concern and open them against `main`.
