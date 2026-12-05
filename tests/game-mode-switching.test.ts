import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { ConfigStore, getDefaultConfig } from '../src/core/config-store.js';
import { HistoryStore } from '../src/core/history-store.js';
import { StateStore } from '../src/core/state-store.js';
import type { GameMode, PublicConfig } from '../src/core/types.js';
import { bootstrap } from '../src/index.js';
import { beatmapIdentityKey, OsuApiProvider } from '../src/providers/osu-api-provider.js';
import {
  parseLazerRuleset,
  RulesetWatcher,
  rulesetIdToMode,
} from '../src/providers/ruleset-watcher.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olt-mode-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function writeGameIni(dataDir: string, ruleset: string): void {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(
    path.join(dataDir, 'game.ini'),
    `BeatmapListingCardSize = Normal\nRuleset = ${ruleset}\nShowFpsDisplay = False\n`,
  );
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('ruleset parsing', () => {
  it('reads the selected ruleset from osu!lazer game.ini', () => {
    assert.equal(parseLazerRuleset('Foo = 1\nRuleset = mania\nBar = 2'), 'mania');
    assert.equal(parseLazerRuleset('Ruleset=taiko\r\n'), 'taiko');
    assert.equal(parseLazerRuleset('Ruleset = fruits'), 'fruits');
    assert.equal(parseLazerRuleset('Ruleset = rush'), null, 'custom rulesets are ignored');
    assert.equal(parseLazerRuleset('LastRuleset = osu'), null);
    assert.equal(parseLazerRuleset(''), null);
  });

  it('maps osu! API ruleset ids to modes', () => {
    assert.equal(rulesetIdToMode(0), 'osu');
    assert.equal(rulesetIdToMode(1), 'taiko');
    assert.equal(rulesetIdToMode(2), 'fruits');
    assert.equal(rulesetIdToMode(3), 'mania');
    assert.equal(rulesetIdToMode(7), null);
    assert.equal(rulesetIdToMode(undefined), null);
  });
});

describe('RulesetWatcher', () => {
  it('reports the initial ruleset and subsequent changes only', () => {
    const dir = makeTempDir();
    writeGameIni(dir, 'osu');
    const seen: GameMode[] = [];
    const watcher = new RulesetWatcher({
      dataDir: dir,
      pollIntervalMs: 0,
      onRuleset: (m) => seen.push(m),
    });
    watcher.start();
    watcher.pollNow(); // unchanged file → no event

    writeGameIni(dir, 'mania\nPadding = 1'); // size change guarantees a new signature
    watcher.pollNow();
    writeGameIni(dir, 'rush\nPadding = 12'); // custom ruleset → ignored
    watcher.pollNow();
    watcher.stop();

    assert.deepEqual(seen, ['osu', 'mania']);
    assert.equal(watcher.getCurrent(), 'mania');
  });

  it('stays quiet when game.ini does not exist', () => {
    const watcher = new RulesetWatcher({
      dataDir: path.join(makeTempDir(), 'missing'),
      pollIntervalMs: 0,
      onRuleset: () => assert.fail('should not fire'),
    });
    watcher.start();
    assert.equal(watcher.getCurrent(), null);
  });
});

describe('StateStore.switchGameMode', () => {
  it('caches per-mode stats and restores them when switching back', () => {
    const store = new StateStore(getDefaultConfig().overlay, 'osu');
    store.replaceState((prev) => ({
      ...prev,
      profile: { ...prev.profile, userId: 1, username: 'MockPlayer', globalRank: 50_000, pp: 4000 },
      rankHistory: {
        ...prev.rankHistory,
        delta: 120,
        bars: [{ date: '2026-12-05', label: 'Sat', rank: 50_000, heightPct: 100, isToday: true }],
      },
      currentMap: {
        beatmapId: 9,
        beatmapSetId: 8,
        title: 'Map',
        artist: 'A',
        mapper: 'M',
        difficulty: 'Hard',
        coverUrl: null,
        mods: [],
        modRate: 1,
        stars: 5.2,
        baseStars: 4.1,
        bpm: 180,
        ar: 9,
        od: 8,
        cs: 4,
        hp: 6,
        lengthSeconds: 120,
        status: 'ranked',
        whatIf: { acc95: 100, acc98: 120, acc99: 130, acc100: 150, source: 'calc' },
        source: 'api',
      },
    }));

    assert.equal(store.switchGameMode('mania', 'lazer'), true);
    let state = store.getState();
    assert.equal(state.gameMode, 'mania');
    assert.equal(state.gameModeSource, 'lazer');
    assert.equal(state.profile.username, 'MockPlayer', 'identity is kept');
    assert.equal(state.profile.globalRank, null, 'per-mode rank is cleared for an unseen mode');
    assert.deepEqual(state.rankHistory.bars, []);
    assert.equal(state.currentMap?.whatIf, null, 'what-if PP is recomputed per ruleset');
    // ruleset-specific: unknown until the map is re-resolved for the new mode
    assert.equal(state.currentMap?.stars, null);

    store.replaceState((prev) => ({ ...prev, profile: { ...prev.profile, globalRank: 9000 } }));
    assert.equal(store.switchGameMode('osu', 'manual'), true);
    state = store.getState();
    assert.equal(state.profile.globalRank, 50_000, 'osu stats restored instantly');
    assert.equal(state.rankHistory.bars.length, 1);

    assert.equal(store.switchGameMode('mania', 'score'), true);
    assert.equal(store.getState().profile.globalRank, 9000, 'mania stats restored instantly');

    assert.equal(store.switchGameMode('mania', 'lazer'), false, 'no-op when already active');
    assert.equal(store.getState().gameModeSource, 'lazer');
  });
});

describe('OsuApiProvider mode switching', () => {
  function makeProvider(options: {
    getMode: () => GameMode;
    onRulesetDetected?: (mode: GameMode) => void;
    delayUserMs?: number;
    delayScoreMs?: number;
  }) {
    const dir = makeTempDir();
    const configStore = new ConfigStore({
      rootDir: dir,
      env: { OSU_CLIENT_ID: '1', OSU_USERNAME: 'MockPlayer', OSU_CLIENT_SECRET: 'mock-secret' },
    });
    const historyStore = new HistoryStore({ filePath: path.join(dir, 'history.json') });
    const stateStore = new StateStore(configStore.getDisplayConfig(), options.getMode());
    const requested: string[] = [];
    const rankByMode: Record<GameMode, number> = {
      osu: 111_111,
      taiko: 2222,
      fruits: 3333,
      mania: 44_444,
    };

    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/oauth/token')) {
        return jsonResponse({ access_token: 'tok', expires_in: 3600 });
      }
      const pathPart = url.replace('https://osu.ppy.sh/api/v2', '');
      requested.push(pathPart);
      const userMatch = /^\/users\/MockPlayer\/(\w+)$/.exec(pathPart);
      if (userMatch) {
        if (options.delayUserMs) await new Promise((r) => setTimeout(r, options.delayUserMs));
        const mode = userMatch[1] as GameMode;
        return jsonResponse({
          id: 77,
          username: 'MockPlayer',
          rank_history: { data: [] },
          statistics: { global_rank: rankByMode[mode], pp: 1000 },
        });
      }
      const mapMatch = /^\/beatmaps\/(600|601)$/.exec(pathPart);
      if (mapMatch) {
        const id = Number(mapMatch[1]);
        return jsonResponse({
          id,
          beatmapset_id: 60,
          version: id === 600 ? '[4K] Hard' : '[7K] Hard',
          mode: 'mania',
          beatmapset: { id: 60, title: 'Song', artist: 'Artist', creator: 'Mapper' },
          difficulty_rating: 3.1,
          bpm: 170,
          ar: 0,
          accuracy: 8,
          cs: 4,
          drain: 8,
          total_length: 120,
          status: 'ranked',
        });
      }
      if (pathPart === '/beatmaps/600/attributes' || pathPart === '/beatmaps/601/attributes') {
        return jsonResponse({ attributes: { star_rating: 3.1, max_combo: 900 } });
      }
      if (pathPart.startsWith('/scores/')) {
        if (options.delayScoreMs) await new Promise((r) => setTimeout(r, options.delayScoreMs));
        return jsonResponse({ id: 5, ruleset_id: 1 });
      }
      return jsonResponse([]);
    }) as typeof fetch;

    const provider = new OsuApiProvider({
      historyStore,
      getClientSecret: () => configStore.getClientSecret(),
      fetchImpl,
      postSubmitDelaysMs: [60_000, 60_000],
      onRulesetDetected: options.onRulesetDetected,
    });
    const ctx = {
      getConfig: (): PublicConfig => {
        const cfg = configStore.getPublicConfig();
        cfg.osu.mode = options.getMode();
        return cfg;
      },
      stateStore,
    };
    return { provider, ctx, stateStore, requested, rankByMode };
  }

  it('discards in-flight results for the old mode and fetches the new mode immediately', async () => {
    let mode: GameMode = 'osu';
    const { provider, ctx, stateStore, requested, rankByMode } = makeProvider({
      getMode: () => mode,
      delayUserMs: 30,
    });
    await provider.start(ctx);
    assert.equal(stateStore.getState().profile.globalRank, rankByMode.osu);

    const inFlight = provider.refresh(); // osu request in flight…
    mode = 'mania'; // …when the player switches rulesets
    stateStore.switchGameMode('mania', 'lazer');
    provider.onGameModeChanged();
    await inFlight;
    assert.notEqual(
      stateStore.getState().profile.globalRank,
      rankByMode.osu,
      'stale osu result must not overwrite mania state',
    );

    await new Promise((r) => setTimeout(r, 120));
    const state = stateStore.getState();
    assert.equal(state.gameMode, 'mania');
    assert.equal(state.profile.globalRank, rankByMode.mania);
    assert.ok(requested.some((p) => p.includes('/scores/best?mode=mania')));
    await provider.stop();
  });

  it('shows no what-if PP for a map that cannot be converted to the active mode', async () => {
    let mode: GameMode = 'osu';
    const { provider, ctx, stateStore, requested } = makeProvider({ getMode: () => mode });
    await provider.start(ctx);

    await provider.resolveBeatmap(600);
    let map = stateStore.getState().currentMap;
    assert.equal(map?.title !== undefined, true);
    assert.equal(map?.whatIf, null, 'mania map in osu! mode has no what-if');
    assert.equal(map?.stars, null, 'nor a star rating for the wrong ruleset');
    assert.equal(requested.includes('/beatmaps/600/attributes'), false);

    mode = 'mania';
    await provider.resolveBeatmap(600);
    map = stateStore.getState().currentMap;
    assert.ok(map?.whatIf && map.whatIf.acc100 > 0, 'native mode gets what-if PP');
    await provider.stop();
  });

  it('re-selecting a known map from its log name shows cached API data without refetching', async () => {
    const { provider, ctx, stateStore, requested } = makeProvider({ getMode: () => 'mania' });
    await provider.start(ctx);
    assert.equal(
      beatmapIdentityKey('Artist', 'Song', '[4K] Hard'),
      beatmapIdentityKey('artist', 'Song ', 'Hard'),
      'mania key-count prefix from the API is ignored',
    );
    assert.equal(
      provider.tryResolveFromLogName({ artist: 'Artist', title: 'Song', difficulty: 'Hard' }),
      false,
    );

    await provider.resolveBeatmap(600);
    stateStore.setCurrentMap(null);
    const before = requested.length;
    assert.equal(
      provider.tryResolveFromLogName({ artist: 'Artist', title: 'Song', difficulty: 'Hard' }),
      true,
    );
    await new Promise((r) => setTimeout(r, 10));
    const map = stateStore.getState().currentMap;
    assert.equal(map?.beatmapId, 600);
    assert.ok(map?.whatIf, 'full data, not the bare log fallback');
    assert.equal(requested.length, before, 'served from cache');
    await provider.stop();
  });

  it('looks up the ruleset of a submitted score', async () => {
    const detected: GameMode[] = [];
    const { provider, ctx, requested } = makeProvider({
      getMode: () => 'osu',
      onRulesetDetected: (m) => detected.push(m),
    });
    await provider.start(ctx);
    provider.onScoreSubmitted(5);
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(requested.includes('/scores/5'));
    assert.deepEqual(detected, ['taiko']);
    await provider.stop();
  });

  it("ignores a score's ruleset when the player switched rulesets after submitting", async () => {
    const detected: GameMode[] = [];
    const { provider, ctx } = makeProvider({
      getMode: () => 'osu',
      onRulesetDetected: (m) => detected.push(m),
      delayScoreMs: 30,
    });
    await provider.start(ctx);
    provider.onScoreSubmitted(5); // taiko score lookup in flight…
    provider.onGameModeChanged(); // …when game.ini switches the ruleset
    await new Promise((r) => setTimeout(r, 80));
    assert.deepEqual(detected, [], 'the newer game.ini switch wins');
    await provider.stop();
  });

  it('does not bring back the last API map on a mode switch after a local map was selected', async () => {
    let mode: GameMode = 'mania';
    const { provider, ctx, stateStore } = makeProvider({ getMode: () => mode });
    await provider.start(ctx);
    provider.onBeatmapSelected(600);
    provider.cancelPendingBeatmap(); // log fallback for a local map replaced the selection
    stateStore.setCurrentMap(null);
    mode = 'osu';
    stateStore.switchGameMode('osu', 'lazer');
    provider.onGameModeChanged();
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(stateStore.getState().currentMap, null);
    await provider.stop();
  });

  it('does not guess between key modes that share a difficulty name', async () => {
    const { provider, ctx } = makeProvider({ getMode: () => 'mania' });
    await provider.start(ctx);
    const logName = { artist: 'Artist', title: 'Song', difficulty: 'Hard' };
    await provider.resolveBeatmap(600); // [4K] Hard
    assert.equal(provider.isAmbiguousLogName(logName), false);
    await provider.resolveBeatmap(601); // [7K] Hard: same log name
    assert.equal(provider.isAmbiguousLogName(logName), true);
    assert.equal(provider.tryResolveFromLogName(logName), false, 'waits for the real beatmap id');
    await provider.stop();
  });
});

describe('bootstrap game mode', () => {
  function setup(config: Record<string, unknown>, ruleset: string | null) {
    const dir = makeTempDir();
    const dataDir = path.join(dir, 'lazer-data');
    fs.mkdirSync(path.join(dataDir, 'logs'), { recursive: true });
    if (ruleset) writeGameIni(dataDir, ruleset);
    fs.writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({
        lazer: { logsPath: path.join(dataDir, 'logs') },
        server: { host: '127.0.0.1', port: 0 },
        ...config,
      }),
    );
    return { dir, dataDir };
  }

  it('follows osu!lazer, applies live changes, and accepts manual switches', async () => {
    const { dir, dataDir } = setup({ osu: { mode: 'osu' } }, 'taiko');
    const app = await bootstrap(dir);
    try {
      let state = app.stateStore.getState();
      assert.equal(state.gameMode, 'taiko');
      assert.equal(state.gameModeSource, 'lazer');

      writeGameIni(dataDir, 'mania\nPadding = 1');
      await new Promise((r) => setTimeout(r, 1300)); // watcher polls once per second
      state = app.stateStore.getState();
      assert.equal(state.gameMode, 'mania');

      const html = await (await fetch(`http://127.0.0.1:${app.server.port}/`)).text();
      const token = /name="olt-admin-token" content="([^"]+)"/.exec(html)?.[1] ?? '';
      const res = await fetch(`http://127.0.0.1:${app.server.port}/api/mode`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-OLT-Admin-Token': token },
        body: JSON.stringify({ mode: 'fruits' }),
      });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), {
        ok: true,
        gameMode: 'fruits',
        gameModeSource: 'manual',
      });

      const bad = await fetch(`http://127.0.0.1:${app.server.port}/api/mode`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-OLT-Admin-Token': token },
        body: JSON.stringify({ mode: 'rush' }),
      });
      assert.equal(bad.status, 400);

      const health = await (await fetch(`http://127.0.0.1:${app.server.port}/api/health`)).json();
      assert.equal(health.gameMode, 'fruits');
    } finally {
      await app.shutdown();
    }
  });

  it('ignores osu!lazer when autoDetectMode is off', async () => {
    const { dir } = setup({ osu: { mode: 'osu', autoDetectMode: false } }, 'mania');
    const app = await bootstrap(dir);
    try {
      const state = app.stateStore.getState();
      assert.equal(state.gameMode, 'osu');
      assert.equal(state.gameModeSource, 'config');
      assert.equal(app.switchGameMode('taiko', 'lazer'), false);
      assert.equal(app.switchGameMode('taiko', 'manual'), true);
    } finally {
      await app.shutdown();
    }
  });
});
