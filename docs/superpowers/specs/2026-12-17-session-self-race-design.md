# Session self-race overlay

**Date:** 2026-12-17  
**Owner:** Vioxniv  
**Status:** Approved

## Intent

The Streamlabs URLs stay the same. The session panel becomes the story of this stream: how far global rank and pp have moved since the session started, plus the best play of that session. Rank bars, now playing, and what-if pp stay as they are. There is no new setting, endpoint, or session rule.

## What viewers see

Full slot, `layout=slot` at 462×540, inside the session panel:

```text
THIS STREAM
▲142                 +18.4 pp
#42,322 → #42,180 · 6 plays
BEST  [S] Map [Diff]     98.50% · 214pp
LAST  [A] Other map      97.10% · 140pp
```

- Rank and pp deltas are 22px. The global rank number on the rank panel stays 26px.
- `▲` and green when `session.rankDelta` is positive (the rank number went down). `▼` and red when it is negative. `0` in secondary color when it is zero.
- Pp keeps a leading `+` when the delta is zero or positive, one decimal, and a `pp` suffix.
- The from-line is `session.startRank` → `profile.globalRank`, then the play count.
- BEST is `session.bestPlay`: grade, title, difficulty, accuracy, and pp.
- LAST is the existing last-play row, labeled `LAST`.
- A change in either delta keeps the existing gain and drop flash.

The handcam slot (`layout=slot-compact`, 462×256), wide (`layout=wide`, 640×200), and the legacy `/overlay/session` route (360×110) show the race, the from-line, and BEST. They omit LAST. Deltas are 16px on the handcam slot and on wide so they fit beside the rank bars. The legacy route is a `slot` layout in a short frame, so its deltas also drop to 16px.

`layout=compact` and `layout=minimal` already hide the session panel. That stays.

## Data and session rules

Everything is already on `TrackerState` and arrives over the existing SSE `state` event. `src/core/types.ts` and `src/core/history-store.ts` stay as they are.

- A session starts at the first rank seen, survives an app restart, and is stored per player and ruleset in `data/history.json`.
- It clears itself after 240 minutes with no submitted score (`session.autoResetAfterIdleMinutes`, default 240). The dashboard Reset Session button still works.
- Best play is already chosen: highest pp, then higher accuracy. A score with no pp counts as lower than any scored pass. The first submitted score becomes BEST until a better one arrives.
- Switching ruleset snaps to that mode's own race. The existing `→ osu!mania` cue stays.
- Demo mode already sends `bestPlay`, `startRank`, and the deltas, so the preview works with no credentials.

Missing `startRank`, current rank, or `bestPlay` renders as `—`. An API error keeps the last race on screen. The existing reconnect and stale pills stay. A reset snaps deltas to 0 and clears BEST. There is no extra banner.

Country rank stays in the payload and is not drawn.

## Implementation

- `web/overlay-client.js`: rewrite `renderSession`. Omit the LAST row unless `layout === 'slot'` and the path is not `/overlay/session`.
- `web/overlay.css`: race-number sizes (22px on `slot`, 16px on `slot-compact` and `wide`, and 16px when the frame is shorter than 140px). Hide LAST if it is rendered on a short layout.
- `web/dashboard.js`: rename the panel label from "Session & Last Play" to "This stream". No new controls.

## Tests

- `tests/history-store.test.ts`: at 239 minutes the best play and rank delta remain; at 240 minutes `bestPlay` is null, `playCount` is 0, and `startRank` equals the rank passed into that sync.
- `tests/overlay.playwright.mjs`: the full slot includes `THIS STREAM`, `BEST`, and `LAST`, and does not overflow. The handcam slot includes `THIS STREAM` and `BEST`, the last-play row is not visible, and it does not overflow. Wide does not overflow. Refresh `tests/__screenshots__/` and the slot previews in `docs/assets/`.
