---
title: Local Player Coach - Plan
type: feat
date: 2026-12-18
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
deepened: 2026-12-18
---

# Local Player Coach - Plan

## Goal Capsule

- **Objective:** After a play, the player can read that play on their own machine and see one next step that names what to practice, with no monthly host and with the stream overlay unchanged for viewers.
- **Means:** A local play log and a tiny on-device model that picks a skill and a stored map (KD2, KTD2).
- **Authority:** Product Contract over Planning Contract over Implementation Units. An R wins on product behavior. A KTD wins on mechanism inside the Rs it cites. A unit overrides neither.
- **Stop conditions:** Stop if a version-1 history file can be replaced by an empty profile. Stop if coach text is added to the overlay `state` event. Stop if the model calls the osu! API or receives the client secret or the admin token.
- **Execution profile:** Code. Prove the history migration with a failing test before changing the loader. Exercise the coach with a stub model in unit tests. The real weight file is a manual install check, not a unit fixture.
- **Finishes and ships:** The implementer finishes when the Definition of Done holds. The maintainer ships.

---

## Product Contract

### Summary

osuLiveTrack gains a breakdown of the player's own plays and a small companion that shows accuracy plus one next step. Both stay on the machine that already runs the tracker. A static page explains install. The stream overlay keeps its current job.

### Problem Frame

The tracker already shows rank, the current map, and the latest score to a stream. It does not keep a play the player can study after restart, and it does not say what to play next. A hosted coach would need a server, a shared osu! secret, and a monthly bill. The player needs the advice beside the game, on hardware they already have.

### Key Decisions

- **The coach runs on each player's machine.** (session-settled: user-approved — chosen over a public site that stores accounts and plays: the scope confirmation kept play data and the coach local.) Governs R1, R8.
- **A tiny local model chooses the next step.** (session-settled: user-approved — chosen over a fixed weakness-to-map coach with the model left optional: the scope confirmation kept the on-device model.) Governs R4.
- **A focus is a skill drill.** (session-settled: user-approved — chosen over groups of players training together: the scope confirmation kept aim, speed, accuracy, and reading.) Governs R5.
- **The companion stays quiet during a map.** (session-settled: user-approved — chosen over commentary while the map is playing: the scope confirmation kept updates on results and between maps.) Governs R6.
- **The stream overlay stays the viewer surface.** (session-settled: user-approved — chosen over putting the coach in the stream slot: the scope confirmation kept the overlay for viewers.) Governs R7.

### Requirements

**Where it runs**

- R1. The play log, the model weights, and the osu! client secret stay on the player's computer.
- R8. A public page explains install and setup, and it contains no plays, secrets, or weights.

**What the player sees**

- R2. The breakdown lists stored plays for the active mode, newest first, including fails, with map title, difficulty name, grade, accuracy, mods, and pass or fail.
- R3. The companion shows accuracy and one next step in its own window.
- R4. The next step names one skill focus and one map taken from plays this player has already stored.
- R5. The skill focus is one of aim, speed, accuracy, or reading, in every ruleset.
- R9. With no credentials, no stored plays, or no model file, the tracker still runs and the companion shows a fixed empty state for that case.
- R12. Demo mode shows a sample sentence and writes no coach rows.

**When it speaks**

- R6. The companion updates after a map, on the results screen and between maps, and does not change while a map is playing.
- R10. Switching ruleset shows that ruleset's plays and that ruleset's last next step.

**What stays put**

- R7. The stream overlay keeps its current panels, and its `state` event stays free of coach fields.
- R11. Resetting the session, including the idle reset, does not delete stored plays.

### Actors

- A1. Player. Owns credentials, the weight file, the optional chibi, and both local pages.
- A2. Local model. Selects a skill and a shortlist index. It does not see secrets and it does not call the network.
- A3. Stream viewer. Sees the existing overlay only.

### Key Flows

- F1. First open
  - **Trigger:** The player starts osuLiveTrack with no client secret, or with a secret and no weight file.
  - **Actors:** A1
  - **Steps:** The existing server starts. The companion shows the matching empty state from R9. Demo, when that is the running mode, follows R12.
  - **Covered by:** R1, R9, R12
- F2. A score becomes a next step
  - **Trigger:** A score submitted while the app is running appears in a later successful refresh.
  - **Actors:** A1, A2
  - **Steps:** The play is stored under that score's ruleset. The model runs for the newest such score when a coach page has been polled and the screen is not `PLAYING`. A cancelled run stays pending until a later allowed screen. The sentence is shown on results or between maps, and held while a map is playing.
  - **Covered by:** R2, R4, R6
- F3. Ruleset switch
  - **Trigger:** The player changes mode from the dashboard, from `game.ini`, or by submitting a score in another ruleset.
  - **Actors:** A1
  - **Steps:** The breakdown and companion show the stored rows and sentence for the mode now active. The switch itself does not call the model.
  - **Covered by:** R10

### Acceptance Examples

- AE1. Covers R2, R4, R6. Given a live score that arrives after startup with `pp` null, when the results screen is up and generation finishes, the breakdown shows that score's title, difficulty, and accuracy, and the companion can show one sentence. A later refresh that fills in `pp` updates the row and does not generate again.
- AE2. Covers R6, R7. Given `screenState` `PLAYING`, the companion text stays as it was, and an overlay `state` event contains no skill, focus, or next-map text.
- AE3. Covers R9. Given no weight file, the server starts, the overlay still loads, and the companion shows the no-model state.
- AE4. Covers R10. Given stored rows in two modes, switching mode shows that mode's rows and sentence and does not call the model.
- AE5. Covers R1, R11. Given a version-1 history file with rank buckets, loading and saving keeps those buckets. Plays sit beside them. A failed coach section does not clear the buckets.
- AE6. Covers R12. Given demo mode, `data/history.json` is unchanged.

### Success Criteria

- A player can point at one score id and see the same title, difficulty, grade, accuracy, mods, and pass or fail on the breakdown and in the stored row.
- The overlay `state` payload for an unchanged fixture matches the payload from before this work, aside from timestamps.
- During one in-flight generation, the diagnostics event-loop lag p99 stays at or under 50 ms.
- Nothing in this work opens a port off loopback or adds a paid host.

### Scope Boundaries

- The companion window is a normal local page. Exclusive fullscreen covers it. An always-on-top shell is deferred.
- The shortlist contains maps already stored for this player and mode. The Songs folder and maps the player has never played are out of this work.
- The app does not download the weight file.
- The same four skill names are used for osu, taiko, fruits, and mania in this version.

#### Deferred to Follow-Up Work

- An always-on-top window.
- A per-ruleset skill vocabulary.
- Coach-controlled skin changes, session reset, and credential edits.
- A separate llama.cpp process used only as a kill switch.
- Scanning the local Songs folder for maps not yet played.

#### Outside this product's identity

- A hosted account system or shared leaderboard.
- A cloud model.
- Replacing the existing what-if pp formulas.
- Training groups of players.

### Sources

- `src/core/history-store.ts` keeps a file only when `version` is 1, and the next save writes the whole in-memory document.
- `src/providers/osu-api-provider.ts` `toPlaySummary` drops `beatmap.id`. `recordPlay` keeps a score id and session counters, not the play.
- `src/server/http-server.ts` writes the whole `TrackerState` on `event: state`. `GET /` is the only HTML response that receives the admin token.
- `src/core/config-store.ts` allows `server.host` to be loopback only. `.gitignore` ignores `data/`.
- osu! API v2 documents the recent-score object, including beatmap id, accuracy, mods, statistics, pp, and passed, and tells apps to keep the client secret private: https://osu.ppy.sh/docs/
- `node-llama-cpp` 3.22.4, MIT, published 2026-11-25, provides prebuilt binaries and JSON-schema constrained generation: https://www.npmjs.com/package/node-llama-cpp
- `Qwen/Qwen3.5-0.8B` Q4_K_M GGUF is about 0.5–0.6 GB: https://huggingface.co/bartowski/Qwen_Qwen3.5-0.8B-GGUF
- Companella is a local mania practice helper over maps the player already has, and it is prior art rather than a dependency: https://github.com/Leinadix/companella
- GitHub Pages serves static files and has no place for a secret: https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits

---

## Planning Contract

### Key Technical Decisions

- KTD1. **Plays extend the existing history document, and the file stays version 1.** The loader already accepts only version 1 and then saves the whole document. A version 2 file would look corrupt to a build already on disk, and the next rank sync would replace it with an empty profile. Play rows and the last sentence sit on the same `userId:mode` entry, beside the rank buckets, session, and seen score ids. Each mode keeps at most 100 play rows and drops the oldest. A coach section that fails to parse is dropped and the rank section is kept. If an existing file fails to load, that process does not save again, including a later rank sync. Each save writes a unique temp file in the same directory, fsyncs it, and renames it onto `history.json`, leaving the previous file in place until the rename succeeds. Immediately before the first save that adds play fields, copy the current bytes to a sibling that is never rewritten. The player restores that snapshot by copying the sibling back. `recordPlay` is not the writer for play rows. The existing single-instance probe remains the only saver process. Implements R1, R11.
- KTD2. **The model returns a skill and a shortlist index. A template prints the sentence.** (session-settled: user-approved — chosen over a fixed weakness-to-map coach with the model left optional: the scope confirmation kept the on-device model.) Implements R4, R5. Conflict: a 0.8B model cannot be trusted to invent a map title or to pick a skill when the options are not in the prompt. The app builds a shortlist of at most five stored maps and a short factual brief. The brief includes that score's accuracy, pass or fail, combo, hit counts, miss count, difficulty name, approach rate when the score payload has it, and aim and speed when the attribute cache already has them. It says when aim or speed is absent. The model returns only the skill enum and an in-range index. Thinking is off. The context is the brief, not a long chat. Invalid output leaves the previous sentence in place.
- KTD3. **Inference uses `node-llama-cpp` on CPU, with weights the player places under `data/models/`.** GPU layers stay off. The package is the November 2026 3.22.4 MIT release, which ships prebuilds and falls back to cmake. A failed import or a missing file takes the R9 no-model path, and the server still starts. The app does not download weights. This was not a bake-off: the other runtimes were concrete enough to judge. A child llama-server is easier to kill and is deferred. A resident Ollama daemon and an in-browser WebGPU model stay loaded beside the game, so they are out.
- KTD4. **A refresh generates only for the newest post-start score, and the worker only infers.** (session-settled: user-approved — chosen over commentary while the map is playing: the scope confirmation kept the companion quiet during play.) Implements R6. The coach runner stays on the main thread beside the other `StateStore` subscribers and is the only writer of the sentence, through the process `HistoryStore`. The worker receives the secret-free brief and returns the skill and the index. It does not open `history.json`. Generation starts for that newest id only when `GET /api/coach` was requested in the last 15 seconds and the screen is `RESULTS`, `BROWSING`, or `IDLE`. Other new ids on that refresh are stored and do not generate. The first hydration page may seed rows and must not generate. The run uses one thread, at most 32 new tokens, and a 10 second hard stop. Weights load once per process, and not while the screen is `PLAYING`. `PLAYING`, a timeout, or a missed poll keeps the previous sentence on screen and leaves that same id pending. Invalid output also keeps the previous sentence and clears the pending id. A valid result is revealed on `RESULTS`, `BROWSING`, or `IDLE`, and is dropped if a newer score id was stored first. At most one run starts per visit to those screens.
- KTD5. **The breakdown and the companion are new loopback pages, and coach JSON is a different route from overlay state.** `GET /api/coach` takes no user, mode, or file selector. Status is chosen in this order: `demo`, then `no-credentials` when the client secret is missing, then `no-model`, then `no-plays`, then `waiting`, then `ready`. The body returns that status, the active ruleset, the sentence, accuracy, focus, map title, and each row's title, difficulty name, grade, accuracy, mods, and pass or fail. It does not include the client secret, the bearer token, the admin token, or log paths. While either page is visible it polls every 2 seconds, and a ruleset change replaces the painted rows and sentence in the same paint. While status is `waiting`, the companion keeps the previous accuracy and sentence together. With no previous sentence it shows a fixed waiting line and no accuracy number. The pages do not use the dashboard document, so they do not receive the admin meta tag, and they are not added to `OVERLAY_ROUTES`. The skin route serves only the fixed name `companion.svg`, and only when its canonical path is a regular file inside the canonical `data/skins` directory. The page shows that file as an image. The skin response is `image/svg+xml` with `X-Content-Type-Options: nosniff` and a `Content-Security-Policy` of `sandbox` that allows neither scripts nor same-origin. Failures from these routes go through the existing error redaction and include no filesystem path. Implements R3, R7, R9, R10.
- KTD6. **Accuracy is the companion metric. `pp` is filled in later without a second generation.** A row is stored when the score id is new, even if `pp` is null. A later refresh for the same id patches `pp` and the breakdown number. Implements R2, R3.
- KTD7. **Rows and the last sentence are stored per `userId:mode`, and a score is filed under the ruleset on that score.** A mode switch restores that mode's sentence and does not generate. The difficulty name is stored as the API returned it, including a mania key count. Aim and speed attributes are copied only when the existing attribute cache already holds that beatmap. Missing attributes stay absent. The brief says they are absent. No extra attribute fan-out is added. Implements R5, R10.

### High-Level Technical Design

The overlay path and the coach path share the history file and do not share the overlay snapshot.

```mermaid
flowchart TB
  subgraph viewerPath [Viewer path]
    logs[Lazer log watcher]
    api[Osu API refresh]
    state[StateStore]
    sse["GET /api/stream event state"]
    overlay[Stream overlay]
    logs --> state
    api --> state
    state --> sse --> overlay
  end
  subgraph coachPath [Coach path]
    api --> capture[Play capture]
    capture --> history[HistoryStore]
    history --> runner[Main-thread runner]
    runner --> worker[Inference worker]
    worker --> runner
    runner --> history
    history --> coachApi["GET /api/coach"]
    coachApi --> pages[Breakdown and companion]
  end
```

A new score moves through one generation, then waits out the map.

```mermaid
stateDiagram-v2
  [*] --> Stored: new score id after startup
  Stored --> Generating: polled, and screen is RESULTS, BROWSING, or IDLE
  Generating --> Ready: valid skill and index
  Generating --> Stored: PLAYING or timeout
  Generating --> Previous: invalid output
  Ready --> Shown: RESULTS, BROWSING, or IDLE
  Shown --> Shown: PLAYING keeps the same sentence
```

Directional output the model must match, not an implementation schema:

```text
skill: aim | speed | accuracy | reading
index: 0 .. shortlist length - 1
```

The template owns the sentence. The shortlist owns the map title.

### Sequencing

1. U1 lands before any writer touches `history.json`.
2. U2 lands before the runner, so generation has rows to read.
3. U3 lands before the companion has a real sentence to show.
4. U4 can land after U2 and does not wait on the model.
5. U5 lands after U3 and U4.
6. U6 lands after the pages exist.

### System-Wide Impact

- `data/history.json` remains the rank and session store. A bad coach write is a rank-graph outage, so KTD1 is the first unit.
- Overlay SSE stays on the Node event loop. The worker returns an enum and an index. The main-thread `HistoryStore` is the only writer, so a generation does not take a second copy of `history.json` and does not sit on the stack that writes `event: state` (KTD4).
- The osu! poll, the 429 backoff, and the attribute LRU stay the only API traffic. The coach adds none.
- Demo and `?demo=1` use a sample sentence and do not append to the player's file.
- macOS still has no live in-play fields. The brief uses the stored score and cached attributes, not `live`.

### Risks

- The current loader treats any version other than 1 as empty and the next rank sync would save that empty document. KTD1 keeps the file at version 1 so an older build can still open it. After a failed load, that same decision skips every later save in that process. The one-time sibling is the rollback copy, because `data/` is gitignored.
- `node-llama-cpp` prebuilds can miss a platform. The no-model path must be the result, not a crash on boot.
- Qwen 3.5 uses a newer architecture. If 3.22.4 cannot load the GGUF, the same no-model path applies. Swapping the file for another sub-1B instruct GGUF the binding can load is an install change, not a product change.
- CPU generation takes seconds and will hitch the game if it runs during `PLAYING`. KTD4 cancels that run when play starts, caps it at 10 seconds, and starts it only while a coach page is open.
- Fresh scores often have null `pp`. Waiting on `pp` would skip the results screen. KTD6 stores the row anyway.
- A ruleset change can drop an in-flight refresh for the previous mode. KTD7 files the score under the ruleset on the score, not under whatever mode the UI has reached.
- Publishing weights on GitHub Pages would blow the site size cap and would ship the model as a public blob. Weights stay in `data/`, which is already gitignored.
- A loopback browser source may GET coach JSON without the admin token, the same way it may GET overlay state. KTD5 keeps that body to an allowlist. The skin response's sandbox policy, not the image embed alone, keeps a direct load of that URL from running script on the dashboard origin.

### Documentation / Operational Notes

- README and `docs/ARCHITECTURE.md` gain a short coach section: local pages, the weight path, the empty states, and the fullscreen limit.
- `site/index.html` is the static explainer for GitHub Pages. It does not call loopback and it does not embed a secret.
- The player copies a Q4 GGUF of about 0.5–0.6 GB to `data/models/`. The repo does not contain it.
- Optional reskin is an SVG at `data/skins/companion.svg`. A missing file uses the built-in SVG, then plain text if that also fails.
- Diagnostics may count coach generations and generation time. They must not record score ids, titles, or paths.

---

## Output Structure

```text
src/core/history-store.ts          # version 1 and 2 reader, play rows, atomic save
src/core/coach-runner.ts           # shortlist, worker, template
src/core/types.ts                  # play row and coach status types
src/providers/osu-api-provider.ts  # keep beatmap id, seed and patch rows
src/server/http-server.ts          # GET /api/coach and the two pages
web/breakdown.html
web/breakdown.js
web/breakdown.css
web/companion.html
web/companion.js
web/companion.css
web/companion.svg
site/index.html
tests/history-store.test.ts
tests/coach-runner.test.ts
tests/osu-api-provider.test.ts
tests/server-security.test.ts
```

The tree is the expected shape. Unit file lists remain the authority.

---

## Implementation Units

### U1. Keep rank history when plays are added

- **Goal:** Version-1 history files keep their rank and session data when play rows are introduced.
- **Requirements:** R1, R11
- **Dependencies:** none
- **Files:** `src/core/history-store.ts`, `src/core/types.ts`, `tests/history-store.test.ts`
- **Approach:** Follow KTD1. Add the play list and the last sentence beside the existing bucket fields. Idle reset and session reset keep replacing `session` only.
- **Execution note:** Write the failing history tests first. A loader change that is not proven against a version-1 fixture can wipe a user's rank graph.
- **Patterns to follow:** `HistoryStore` temp-directory tests in `tests/history-store.test.ts`. Zod boundaries in `src/core/config-store.ts` for any new config field, without putting secrets in `config.json`.
- **Test scenarios:**
  - A version-1 fixture with `dailyRanks`, a session, and seen score ids loads and saves as version 1 with those fields unchanged and an empty play list.
  - A version-1 file with two play rows reloads those rows and the rank buckets.
  - A version-1 file whose play section is not an array still reloads the rank buckets and saves an empty play list.
  - A truncated file is not overwritten by the following failed load.
  - `resetSession` and the idle reset clear session counters and leave play rows in place.
  - The 101st play in a mode leaves 100 rows, and the rank buckets are unchanged.
  - A file that fails to load causes no later save, including a rank sync in that process.
  - The first save of a version-1 fixture leaves a sibling copy of the original bytes, and a second save does not rewrite that sibling.
- **Verification:** The version-1 fixture round-trips. A corrupt coach section does not produce an empty profile save.

### U2. Store plays from the refresh the app already does

- **Goal:** Scores the API refresh already fetches become play rows, including the first page after startup, without extra osu! requests.
- **Requirements:** R2, R10, R12
- **Dependencies:** U1
- **Files:** `src/providers/osu-api-provider.ts`, `tests/osu-api-provider.test.ts`
- **Approach:** Follow KTD6 and KTD7. Extend the score mapping to keep beatmap id, title, difficulty name, difficulty rating, approach rate, combo, and hit counts when the recent-score payload includes them. Copy aim and speed only from the existing attribute cache. Seed the first recent page, fails included, without incrementing session counters and without a coach generation. Patch `pp` on a later sighting of the same score id. Ignore `source` `demo` and `mode` `demo`.
- **Execution note:** Add characterization coverage for today's seen-id hydration before changing what the first fetch persists.
- **Patterns to follow:** `toPlaySummary`, `hydrateSeenScore`, and the stale-mode drop in `OsuApiProvider`.
- **Test scenarios:**
  - A recent score with a beatmap id, null `pp`, and `passed` false is stored once, and the session play count stays where `recordPlay` left it.
  - The first fetch for a mode stores up to five recent scores, fails included, and does not mark the runner as having a new post-start score.
  - A second fetch for the same score id with `pp` set updates `pp` and does not append a second row.
  - A score whose ruleset is taiko is stored on the taiko bucket even if the UI mode changed before the refresh finished.
  - A demo score does not append a row.
  - An attributes cache hit for that beatmap id copies aim and speed onto the row. A miss leaves them absent and does not call the attributes endpoint again.
- **Verification:** One fixture score id is readable from the history bucket with its beatmap id. Session counters move only through the existing `recordPlay` path.

### U3. Generate one next step off the overlay thread

- **Goal:** A new post-start score produces one skill and one stored map, or changes nothing when the model cannot answer.
- **Requirements:** R4, R5, R6, R9, R12
- **Dependencies:** U1, U2
- **Files:** `src/core/coach-runner.ts`, `src/core/types.ts`, `tests/coach-runner.test.ts`
- **Approach:** Follow KTD2, KTD3, and KTD4. The runner subscribes on the main thread, builds the shortlist from the process `HistoryStore`, and writes the sentence there after the worker returns. A stub stands in for the worker so tests never load a GGUF. Status `no-model` is set when the file or the binding is missing.
- **Execution note:** Test the runner against the stub first. Do not download a GGUF in the test run.
- **Patterns to follow:** `StateStore.subscribe` in `src/index.ts`, and the screen set in `parseRuntimeLine`. Gate on `screenState` before any work, the same way SSE serialization is skipped when nobody is listening.
- **Test scenarios:**
  - A stub that returns `speed` and index 1 writes that map's stored title into the sentence, and a second call for the same score id does not happen.
  - A stub that returns an out-of-range index leaves the previous sentence in place.
  - While the screen is `PLAYING`, the stub is not called and the sentence does not change.
  - When the screen becomes `PLAYING` during a run, the run is cancelled, the previous sentence stays, and the same score id is offered again on the next `BROWSING` visit after a coach poll.
  - A result that finished before `PLAYING` is shown on `RESULTS`, `BROWSING`, or `IDLE`, and is dropped if a newer score id was stored first.
  - Five new score ids in one refresh generate only for the newest id.
  - No request to `GET /api/coach` in the last 15 seconds means the stub is not called.
  - The brief passed to the stub includes the fixture miss count and combo.
  - A missing weight file sets status `no-model` and the subscribe callback returns without throwing.
  - Demo mode does not call the stub and does not write a sentence into the history file.
  - The factual brief passed to the stub contains no client secret, bearer token, or admin token.
- **Verification:** The stub is invoked for the newest post-start score id after a coach poll, and not for the other ids in that refresh. Overlay subscribers still receive a `state` event during a generation that is forced to take a turn on the worker.

### U4. Breakdown page

- **Goal:** The player can read stored plays for the active mode on a local page that is not the stream overlay.
- **Requirements:** R2, R7, R9, R10
- **Dependencies:** U1, U2
- **Files:** `web/breakdown.html`, `web/breakdown.js`, `web/breakdown.css`, `src/server/http-server.ts`, `tests/server-security.test.ts`
- **Approach:** Follow KTD5 and KTD6. Add `GET /api/coach` for the active profile's rows, sentence, and status. Serve the breakdown HTML as its own file. Do not inject the admin token. Use the existing `olt-` prefix and `web/tokens.css` variables.
- **Patterns to follow:** Static file serving in `http-server.ts`, and the host and origin cases in `tests/server-security.test.ts`.
- **Test scenarios:**
  - `GET /api/coach` for a profile with two rows returns those rows newest first, with title, difficulty, grade, accuracy, mods, and pass or fail, plus the sentence and the active ruleset.
  - The response body has no `clientSecret`, bearer token, or admin token.
  - A non-loopback `Host` is rejected the same way existing GETs are rejected.
  - The breakdown document does not contain the admin-token meta tag.
  - An empty play list with a configured secret and a present weight file returns status `no-plays`.
  - A missing client secret returns status `no-credentials` even when the play list is empty and the weight file is missing.
  - Switching the active mode returns the other mode's rows.
- **Verification:** A browser on loopback can read one stored score from the breakdown. `GET /api/state` for the same moment has no play-row or sentence fields added.

### U5. Companion page

- **Goal:** A small local window shows accuracy and the current sentence, with a chibi when an SVG is present.
- **Requirements:** R3, R5, R6, R9
- **Dependencies:** U3, U4
- **Files:** `web/companion.html`, `web/companion.js`, `web/companion.css`, `web/companion.svg`, `src/server/http-server.ts`, `tests/server-security.test.ts`
- **Approach:** Follow KTD5. The page polls `GET /api/coach` on that decision's interval. It shows one accuracy figure and the sentence. The built-in image is `web/companion.svg`. The skin route serves only `data/skins/companion.svg` as an image. A missing or failed image leaves the text copilot. Copy on the page states that exclusive fullscreen covers the window.
- **Patterns to follow:** `web/overlay.css` custom properties, without editing `renderState` or `PanelId`.
- **Test scenarios:**
  - Status `ready` renders the accuracy number and the sentence from `GET /api/coach`.
  - Status `no-credentials`, `no-model`, `no-plays`, `waiting`, and `demo` each render their own fixed copy and no invented map title.
  - Status `waiting` with a previous sentence keeps that sentence and its accuracy together.
  - A skin response for `companion.svg` is `image/svg+xml` and includes a sandbox policy that allows neither scripts nor same-origin.
  - A request for any skin name other than `companion.svg`, or a path outside `data/skins/`, is rejected with no filesystem path in the body.
  - A missing skin file still returns the companion document and the text sentence.
  - The companion document does not contain the admin-token meta tag.
  - The page is not served from any path in `OVERLAY_ROUTES`.
- **Verification:** The companion shows one metric and one sentence. The stream overlay HTML is unchanged.

### U6. Link the pages and publish the explainer

- **Goal:** The player can find both pages from the dashboard, and a stranger can read how to install them without receiving any local data.
- **Requirements:** R1, R8, R9
- **Dependencies:** U4, U5
- **Files:** `web/index.html`, `web/dashboard.js`, `site/index.html`, `README.md`, `docs/ARCHITECTURE.md`
- **Approach:** Add loopback links for the breakdown and the companion next to the existing overlay URLs. Write `site/index.html` as static install steps: own OAuth application, weights under `data/models/`, optional SVG under `data/skins/`, fullscreen limit, no hosted account. Document the coach in the README and the architecture note without describing it as a stream panel.
- **Patterns to follow:** The overlay URL list already rendered by the dashboard.
- **Test scenarios:**
  - The dashboard HTML includes the breakdown and companion paths and does not include a weight file or a secret.
  - `site/index.html` contains no loopback fetch, no token placeholder, and no play fixture.
  - `npm run leak-scan` still passes with the new pages present.
- **Verification:** A reader of `site/index.html` can follow the install steps. The dashboard links resolve on loopback. The existing overlay e2e scenarios still pass after a build.

---

## Verification Contract

| Check | Command | What it proves |
| --- | --- | --- |
| Unit tests | `npm test` | History migration, score capture, runner stub, and coach HTTP security |
| Types | `npm run typecheck` | New coach types compile against `TrackerState` without adding coach fields to it |
| Lint | `npm run lint` | `src/`, `tests/`, and `web/` JS match the existing Biome rules |
| Secret scan | `npm run leak-scan` | The explainer and the new pages do not contain a client secret or a GitHub token |
| Overlay | `npm run build` then `npm run test:e2e` | Existing slot screenshots and overflow checks still pass |
| Manual | Place a Q4 GGUF at `data/models/` and submit one score | One sentence appears on results or song select, and it does not change during the next map |

`npm test` does not run Playwright and does not load a GGUF. That split stays.

---

## Definition of Done

- U1 through U6 meet their verification lines.
- A version-1 history fixture survives a save and is still version 1.
- Overlay `state` events in `tests/server-security.test.ts` still carry `screenState` and do not carry coach copy.
- The server starts with no weight file.
- During one in-flight generation, the diagnostics event-loop lag p99 stays at or under 50 ms.
- Demo mode leaves `data/history.json` unchanged.
- The maintainer ship includes the manual verification row: a sub-1B GGUF that `node-llama-cpp` 3.22.4 loads produces one sentence naming the returned skill and the stored map, and that sentence does not change during the next map. Unit tests do not download a GGUF. A missing player weight file still uses the no-model state.
- Abandoned experiments, unused model bindings, and scratch prompts are not in the diff.
- `data/models/` and `data/skins/` hold no committed weights or user SVGs.
