import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { ConfigStore } from '../src/core/config-store.js';
import { HistoryStore } from '../src/core/history-store.js';
import { StateStore } from '../src/core/state-store.js';
import type { GameMode, PlaySummary, StoredPlay } from '../src/core/types.js';
import { OsuApiProvider } from '../src/providers/osu-api-provider.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olt-api-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

interface HistoryFile {
  version: number;
  profiles: Record<
    string,
    {
      seenScoreIds: string[];
      plays: StoredPlay[];
      lastSentence: string | null;
      session: { playCount: number; passes: number; fails: number };
      dailyRanks: Record<string, number>;
    }
  >;
}

function readHistory(filePath: string): HistoryFile {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as HistoryFile;
}

function demoLastPlay(): PlaySummary {
  return {
    scoreId: 'demo-6',
    beatmapTitle: 'Demo Map',
    difficulty: 'Insane',
    grade: 'S',
    passed: true,
    accuracy: 98,
    pp: 140,
    ppIfFc: 150,
    score: 900000,
    combo: 400,
    maxCombo: 400,
    mods: [],
    hits: null,
    isPersonalBest: false,
    playedAt: '2026-12-18T00:00:00.000Z',
    source: 'demo',
  };
}

function writeApiConfig(dir: string, mode: GameMode = 'osu'): void {
  fs.writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify({
      osu: { username: 'MockPlayer', mode, clientId: '999' },
      server: { host: '127.0.0.1', port: 0, pollIntervalSeconds: 60 },
    }),
  );
}

function rawScore(input: {
  id: number;
  pp?: number | null;
  passed?: boolean;
  accuracy?: number;
  maxCombo?: number;
  rank?: string;
  mods?: Array<string | { acronym: string }>;
  statistics?: Record<string, number>;
  beatmap?: Record<string, unknown>;
  title?: string;
  mode?: string;
  rulesetId?: number;
  source?: string;
  endedAt?: string;
}): Record<string, unknown> {
  const score: Record<string, unknown> = {
    id: input.id,
    accuracy: input.accuracy ?? 0.91,
    pp: input.pp === undefined ? 100 : input.pp,
    max_combo: input.maxCombo ?? 100,
    mods: input.mods ?? [],
    rank: input.rank ?? (input.passed === false ? 'F' : 'S'),
    passed: input.passed ?? true,
    ended_at: input.endedAt ?? '2026-12-18T12:00:00.000Z',
    beatmap: input.beatmap ?? { id: input.id, version: 'Normal' },
    beatmapset: { title: input.title ?? `Map ${input.id}` },
  };
  if (input.mode !== undefined) score.mode = input.mode;
  if (input.rulesetId !== undefined) score.ruleset_id = input.rulesetId;
  if (input.source !== undefined) score.source = input.source;
  if (input.statistics !== undefined) score.statistics = input.statistics;
  return score;
}

interface ApiHarness {
  baseUrl: string;
  oauthUrl: string;
  urls: string[];
  counts: { recent: number; attributes: number; beatmaps: number };
  close: () => Promise<void>;
}

async function serveApi(options: {
  pages: unknown[][];
  best?: unknown[];
  onRecent?: (index: number) => void;
  beatmaps?: Record<number, Record<string, unknown>>;
  attributes?: Record<number, Record<string, unknown>>;
}): Promise<ApiHarness> {
  const urls: string[] = [];
  const counts = { recent: 0, attributes: 0, beatmaps: 0 };
  const mockServer = http.createServer((req, res) => {
    const url = req.url ?? '/';
    urls.push(url);
    if (req.method === 'POST' && url === '/oauth/token') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ access_token: 'mock_tok_play', expires_in: 3600 }));
      return;
    }
    if (url.startsWith('/api/v2/users/MockPlayer/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 4242,
          username: 'MockPlayer',
          rank_history: { data: [1000, 990] },
          statistics: {
            global_rank: 990,
            country_rank: 10,
            pp: 100,
            hit_accuracy: 99,
            play_count: 10,
          },
        }),
      );
      return;
    }
    if (url.includes('/scores/recent')) {
      const index = counts.recent;
      counts.recent += 1;
      options.onRecent?.(index);
      const page = options.pages[index] ?? options.pages[options.pages.length - 1] ?? [];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(page));
      return;
    }
    if (url.includes('/scores/best')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(options.best ?? []));
      return;
    }
    if (url.startsWith('/api/v2/beatmaps/') && url.endsWith('/attributes')) {
      counts.attributes += 1;
      const id = Number(url.split('/')[4]);
      const attributes = options.attributes?.[id];
      if (!attributes) {
        res.writeHead(404);
        res.end('{}');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ attributes }));
      return;
    }
    if (url.startsWith('/api/v2/beatmaps/')) {
      counts.beatmaps += 1;
      const id = Number(url.split('/')[4]);
      const beatmap = options.beatmaps?.[id];
      if (!beatmap) {
        res.writeHead(404);
        res.end('{}');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(beatmap));
      return;
    }
    res.writeHead(404);
    res.end('{}');
  });

  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = mockServer.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}/api/v2`,
    oauthUrl: `http://127.0.0.1:${port}/oauth/token`,
    urls,
    counts,
    close: () => new Promise((resolve) => mockServer.close(() => resolve())),
  };
}

describe('OsuApiProvider', () => {
  it('caches OAuth token, handles 429 retry, debounces beatmap selection, and refreshes after submit', async () => {
    const dir = makeTempDir();
    fs.writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({
        osu: { username: 'MockPlayer', mode: 'osu', clientId: '999' },
        server: { host: '127.0.0.1', port: 0, pollIntervalSeconds: 60 },
      }),
    );

    const configStore = new ConfigStore({
      rootDir: dir,
      env: { OSU_CLIENT_SECRET: 'YOUR_MOCK_SECRET_VAL' },
    });
    const historyStore = new HistoryStore({ filePath: path.join(dir, 'history.json') });
    const stateStore = new StateStore(configStore.getDisplayConfig(), 'osu');

    let tokenHits = 0;
    let userHits = 0;
    let beatmapHits = 0;
    let rateLimitedOnce = false;
    let seenUserAgent = '';

    const mockServer = http.createServer((req, res) => {
      seenUserAgent = String(req.headers['user-agent'] ?? '');
      const url = req.url ?? '/';

      if (req.method === 'POST' && url === '/oauth/token') {
        tokenHits += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ access_token: 'mock_tok_1', expires_in: 3600 }));
        return;
      }

      if (url.startsWith('/api/v2/users/MockPlayer/osu')) {
        userHits += 1;
        if (!rateLimitedOnce) {
          rateLimitedOnce = true;
          res.writeHead(429, { 'Retry-After': '0' });
          res.end('rate limited');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 4242,
            username: 'MockPlayer',
            country_code: 'US',
            rank_history: { data: [43000, 42800, 42500] },
            statistics: {
              global_rank: 42100,
              country_rank: 6100,
              pp: 4900.5,
              hit_accuracy: 98.4,
              play_count: 15000,
            },
          }),
        );
        return;
      }

      if (url.includes('/scores/recent')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify([
            {
              id: 88001,
              accuracy: 0.985,
              pp: 195.2,
              total_score: 940000,
              max_combo: 600,
              mods: [{ acronym: 'HD' }],
              rank: 'S',
              passed: true,
              beatmap: { id: 1234, version: 'Insane', max_combo: 600 },
              beatmapset: { title: 'Test Song' },
            },
          ]),
        );
        return;
      }

      if (url.includes('/scores/best')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify([]));
        return;
      }

      if (url === '/api/v2/beatmaps/1234') {
        beatmapHits += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 1234,
            beatmapset_id: 567,
            version: 'Insane',
            difficulty_rating: 5.2,
            bpm: 180,
            ar: 9.2,
            accuracy: 8.4,
            cs: 4.0,
            drain: 6.0,
            total_length: 140,
            max_combo: 600,
            status: 'ranked',
            beatmapset: {
              id: 567,
              title: 'Test Song',
              artist: 'Test Artist',
              creator: 'Mapper',
              covers: { 'cover@2x': 'https://assets.ppy.sh/beatmaps/567/covers/cover@2x.jpg' },
            },
          }),
        );
        return;
      }

      if (url === '/api/v2/beatmaps/1234/attributes') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            attributes: {
              star_rating: 5.2,
              max_combo: 600,
              aim_difficulty: 2.6,
              speed_difficulty: 2.5,
            },
          }),
        );
        return;
      }

      res.writeHead(404);
      res.end('not found');
    });

    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    const provider = new OsuApiProvider({
      historyStore,
      getClientSecret: () => configStore.getClientSecret(),
      baseUrl: `http://127.0.0.1:${port}/api/v2`,
      oauthUrl: `http://127.0.0.1:${port}/oauth/token`,
      selectDebounceMs: 30,
      postSubmitDelaysMs: [30, 220],
    });

    try {
      await provider.start({
        getConfig: () => configStore.getPublicConfig(),
        stateStore,
      });

      const snap = stateStore.getState();
      assert.equal(snap.mode, 'live');
      assert.equal(snap.profile.username, 'MockPlayer');
      assert.equal(snap.profile.globalRank, 42100);
      assert.equal(snap.connection.apiStatus, 'ok');
      assert.equal(tokenHits, 1);
      assert.equal(userHits, 2); // 1st 429, 2nd 200
      assert.equal(seenUserAgent.startsWith('osuLiveTrack/'), true);

      // Debounced beatmap selection + cache reuse
      provider.onBeatmapSelected(9999);
      provider.onBeatmapSelected(1234);
      const debounceDeadline = Date.now() + 1000;
      while (
        stateStore.getState().currentMap?.title !== 'Test Song' &&
        Date.now() < debounceDeadline
      ) {
        await new Promise((r) => setTimeout(r, 15));
      }
      assert.equal(beatmapHits, 1);
      assert.equal(stateStore.getState().currentMap?.title, 'Test Song');
      assert.ok((stateStore.getState().currentMap?.whatIf?.acc98 ?? 0) > 0);

      // Selecting cached map again should not hit /beatmaps/1234 again
      await provider.resolveBeatmap(1234);
      assert.equal(beatmapHits, 1);

      // Score submit triggers scheduled refreshes
      const beforeUserHits = userHits;
      provider.onScoreSubmitted();
      const refreshDeadline = Date.now() + 1500;
      while (userHits < beforeUserHits + 2 && Date.now() < refreshDeadline) {
        await new Promise((r) => setTimeout(r, 15));
      }
      assert.ok(userHits >= beforeUserHits + 2);
      assert.equal(tokenHits, 1);
    } finally {
      await provider.stop();
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    }
  });

  it('handles stop() mid-request, demo->live hydration without inflating plays, multi-score polls, and stale beatmaps', async () => {
    const dir = makeTempDir();
    fs.writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({
        osu: { username: 'MockPlayer', mode: 'osu', clientId: '999' },
        server: { host: '127.0.0.1', port: 0, pollIntervalSeconds: 60 },
      }),
    );

    const configStore = new ConfigStore({
      rootDir: dir,
      env: { OSU_CLIENT_SECRET: 'test-secret-not-real' },
    });
    const historyStore = new HistoryStore({ filePath: path.join(dir, 'history.json') });
    const stateStore = new StateStore(configStore.getDisplayConfig(), 'osu');
    // Pre-populate state as DemoProvider would before switching to live
    stateStore.setConnection({ lastSyncedAt: new Date().toISOString(), apiStatus: 'demo' });
    stateStore.setLastPlay({
      scoreId: 'demo-6',
      beatmapTitle: 'Demo Map',
      difficulty: 'Insane',
      grade: 'S',
      passed: true,
      accuracy: 98,
      pp: 140,
      ppIfFc: 150,
      score: 900000,
      combo: 400,
      maxCombo: 400,
      mods: [],
      hits: null,
      isPersonalBest: false,
      playedAt: new Date().toISOString(),
      source: 'demo',
    });

    let pollNum = 0;
    const mockServer = http.createServer((req, res) => {
      const url = req.url ?? '/';
      if (req.method === 'POST' && url === '/oauth/token') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ access_token: 'mock_tok_2', expires_in: 3600 }));
        return;
      }
      if (url.startsWith('/api/v2/users/MockPlayer/osu')) {
        pollNum += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 4242,
            username: 'MockPlayer',
            rank_history: { data: [43000, 42900] },
            statistics: {
              global_rank: 42800,
              country_rank: 6000,
              pp: 4900,
              hit_accuracy: 98.4,
              play_count: 15000,
            },
          }),
        );
        return;
      }
      if (url.includes('/scores/recent')) {
        if (pollNum === 1) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end('{}');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (pollNum === 2) {
          res.end(
            JSON.stringify([
              {
                id: 1001,
                accuracy: 0.98,
                pp: 150,
                max_combo: 400,
                mods: [],
                rank: 'S',
                passed: true,
                beatmap: { id: 1, version: 'Hard' },
                beatmapset: { title: 'Old Score' },
              },
            ]),
          );
        } else {
          res.end(
            JSON.stringify([
              {
                id: 1003,
                accuracy: 0.99,
                pp: 190,
                max_combo: 500,
                mods: [],
                rank: 'S',
                passed: true,
                beatmap: { id: 2, version: 'Insane' },
                beatmapset: { title: 'New 2' },
              },
              {
                id: 1002,
                accuracy: 0.92,
                pp: null,
                max_combo: 200,
                mods: [],
                rank: 'F',
                passed: false,
                beatmap: { id: 2, version: 'Insane' },
                beatmapset: { title: 'New 1 Fail' },
              },
              {
                id: 1001,
                accuracy: 0.98,
                pp: 150,
                max_combo: 400,
                mods: [],
                rank: 'S',
                passed: true,
                beatmap: { id: 1, version: 'Hard' },
                beatmapset: { title: 'Old Score' },
              },
            ]),
          );
        }
        return;
      }
      if (url.includes('/scores/best')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify([]));
        return;
      }
      if (url === '/api/v2/beatmaps/111') {
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 111,
              beatmapset_id: 1,
              version: 'Slow',
              difficulty_rating: 4,
              bpm: 150,
              ar: 8,
              accuracy: 8,
              cs: 4,
              drain: 5,
              total_length: 90,
              status: 'ranked',
              beatmapset: { id: 1, title: 'Slow Stale Map', artist: 'A', creator: 'M' },
            }),
          );
        }, 80);
        return;
      }
      if (url === '/api/v2/beatmaps/222') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 222,
            beatmapset_id: 2,
            version: 'Fast',
            difficulty_rating: 5,
            bpm: 180,
            ar: 9,
            accuracy: 8,
            cs: 4,
            drain: 6,
            total_length: 120,
            status: 'ranked',
            beatmapset: { id: 2, title: 'New Map', artist: 'B', creator: 'M' },
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end('{}');
    });

    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    const provider = new OsuApiProvider({
      historyStore,
      getClientSecret: () => configStore.getClientSecret(),
      baseUrl: `http://127.0.0.1:${port}/api/v2`,
      oauthUrl: `http://127.0.0.1:${port}/oauth/token`,
      selectDebounceMs: 5,
    });

    try {
      // Poll 1: /scores/recent returns 500 -> must NOT mark hydrated
      await provider.start({ getConfig: () => configStore.getPublicConfig(), stateStore });
      assert.equal(stateStore.getState().session.playCount, 0);

      // Poll 2: first successful /scores/recent must hydrate without counting the historical play
      await provider.refresh();
      assert.equal(stateStore.getState().session.playCount, 0);

      // Poll 3: 2 unseen plays (1 fail + 1 pass) must record both
      await provider.refresh();
      assert.equal(stateStore.getState().session.playCount, 2);
      assert.equal(stateStore.getState().session.passes, 1);
      assert.equal(stateStore.getState().session.fails, 1);

      // Slow earlier beatmap (111) must not overwrite newer beatmap (222)
      const slowPromise = provider.resolveBeatmap(111, 10);
      provider.onBeatmapSelected(222);
      await new Promise((r) => setTimeout(r, 120));
      await slowPromise;
      assert.equal(stateStore.getState().currentMap?.title, 'New Map');

      // Cancelling pending lookup for local fallback prevents API overwrite
      provider.cancelPendingBeatmap();
      // stop() while a request is in flight must not throw
      const pending = provider.refresh();
      await provider.stop();
      await pending;
    } finally {
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    }
  });

  it('enforces 40 req/min sliding-window cap with fake clock and requestTimeoutMs abort', async () => {
    const dir = makeTempDir();
    fs.writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({ osu: { username: 'MockPlayer', mode: 'osu', clientId: '999' } }),
    );
    const configStore = new ConfigStore({
      rootDir: dir,
      env: { OSU_CLIENT_SECRET: 'test-secret-not-real' },
    });
    const historyStore = new HistoryStore({ filePath: path.join(dir, 'history.json') });
    const stateStore = new StateStore(configStore.getDisplayConfig(), 'osu');

    let nowMs = 1_000_000;
    const sleepCalls: number[] = [];
    let fetchCount = 0;

    const provider = new OsuApiProvider({
      historyStore,
      getClientSecret: () => configStore.getClientSecret(),
      now: () => nowMs,
      sleep: async (ms) => {
        sleepCalls.push(ms);
        nowMs += ms;
      },
      requestTimeoutMs: 35,
      fetchImpl: async (url, init) => {
        fetchCount += 1;
        const urlStr = String(url);
        if (urlStr.includes('/oauth/token')) {
          return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), {
            status: 200,
          });
        }
        if (urlStr.includes('/beatmaps/7777')) {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new Error('Aborted by request timeout'));
            });
          });
        }
        return new Response(
          JSON.stringify({
            id: Number(urlStr.match(/\/beatmaps\/(\d+)/)?.[1] ?? 1),
            beatmapset_id: 1,
            version: 'Insane',
            difficulty_rating: 5,
            bpm: 180,
            ar: 9,
            accuracy: 8,
            cs: 4,
            drain: 5,
            total_length: 120,
            status: 'ranked',
            beatmapset: { id: 1, title: 'Burst Map', artist: 'Art', creator: 'Map' },
          }),
          { status: 200 },
        );
      },
    });

    try {
      await provider.start({ getConfig: () => configStore.getPublicConfig(), stateStore });
      const initialRequests = fetchCount; // token + user + scores + bests

      // Issue enough unique beatmap + attribute lookups to cross the 40 req/min limit
      const extraNeeded = 42 - initialRequests;
      for (let i = 1; i <= extraNeeded; i += 1) {
        nowMs += 10;
        await provider.resolveBeatmap(2000 + i);
      }

      assert.ok(fetchCount > 40);
      assert.ok(sleepCalls.length >= 1, 'Expected sliding window sleep after 40 requests in 60s');
      assert.ok(sleepCalls[0] >= 50_000, `Expected remaining window wait, got ${sleepCalls[0]}`);

      // Hanging request must abort on requestTimeoutMs and not leave beatmap resolved
      await provider.resolveBeatmap(7777);
      assert.notEqual(stateStore.getState().currentMap?.beatmapId, 7777);
    } finally {
      await provider.stop();
    }
  });

  it('hydrates seen score ids on the first recent page without counting them as session plays', async () => {
    const dir = makeTempDir();
    const historyPath = path.join(dir, 'history.json');
    fs.writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({
        osu: { username: 'MockPlayer', mode: 'osu', clientId: '999' },
        server: { host: '127.0.0.1', port: 0, pollIntervalSeconds: 60 },
      }),
    );
    const configStore = new ConfigStore({
      rootDir: dir,
      env: { OSU_CLIENT_SECRET: 'test-secret-not-real' },
    });
    const historyStore = new HistoryStore({ filePath: historyPath });
    const stateStore = new StateStore(configStore.getDisplayConfig(), 'osu');

    const pages: unknown[][] = [
      [
        {
          id: 501,
          accuracy: 0.99,
          pp: 100,
          max_combo: 300,
          mods: [],
          rank: 'S',
          passed: true,
          beatmap: { id: 11, version: 'Hard' },
          beatmapset: { title: 'Seen Pass' },
        },
        {
          id: 502,
          accuracy: 0.8,
          pp: null,
          max_combo: 40,
          mods: [],
          rank: 'F',
          passed: false,
          beatmap: { id: 12, version: 'Insane' },
          beatmapset: { title: 'Seen Fail' },
        },
      ],
      [
        {
          id: 501,
          accuracy: 0.99,
          pp: 100,
          max_combo: 300,
          mods: [],
          rank: 'S',
          passed: true,
          beatmap: { id: 11, version: 'Hard' },
          beatmapset: { title: 'Seen Pass' },
        },
        {
          id: 502,
          accuracy: 0.8,
          pp: null,
          max_combo: 40,
          mods: [],
          rank: 'F',
          passed: false,
          beatmap: { id: 12, version: 'Insane' },
          beatmapset: { title: 'Seen Fail' },
        },
      ],
      [
        {
          id: 503,
          accuracy: 0.97,
          pp: 120,
          max_combo: 250,
          mods: [],
          rank: 'A',
          passed: true,
          beatmap: { id: 13, version: 'Another' },
          beatmapset: { title: 'New Pass' },
        },
        {
          id: 501,
          accuracy: 0.99,
          pp: 100,
          max_combo: 300,
          mods: [],
          rank: 'S',
          passed: true,
          beatmap: { id: 11, version: 'Hard' },
          beatmapset: { title: 'Seen Pass' },
        },
        {
          id: 502,
          accuracy: 0.8,
          pp: null,
          max_combo: 40,
          mods: [],
          rank: 'F',
          passed: false,
          beatmap: { id: 12, version: 'Insane' },
          beatmapset: { title: 'Seen Fail' },
        },
      ],
    ];
    let pageIndex = 0;

    const mockServer = http.createServer((req, res) => {
      const url = req.url ?? '/';
      if (req.method === 'POST' && url === '/oauth/token') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ access_token: 'mock_tok_seen', expires_in: 3600 }));
        return;
      }
      if (url.startsWith('/api/v2/users/MockPlayer/osu')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 4242,
            username: 'MockPlayer',
            rank_history: { data: [1000] },
            statistics: { global_rank: 1000, country_rank: 10, pp: 100, hit_accuracy: 99, play_count: 10 },
          }),
        );
        return;
      }
      if (url.includes('/scores/recent')) {
        const page = pages[Math.min(pageIndex, pages.length - 1)] ?? [];
        pageIndex += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(page));
        return;
      }
      if (url.includes('/scores/best')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify([]));
        return;
      }
      res.writeHead(404);
      res.end('{}');
    });

    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const provider = new OsuApiProvider({
      historyStore,
      getClientSecret: () => configStore.getClientSecret(),
      baseUrl: `http://127.0.0.1:${port}/api/v2`,
      oauthUrl: `http://127.0.0.1:${port}/oauth/token`,
    });

    try {
      await provider.start({ getConfig: () => configStore.getPublicConfig(), stateStore });
      const hydrated = readHistory(historyPath).profiles['4242:osu'];
      assert.ok(hydrated);
      assert.deepEqual(hydrated.seenScoreIds, ['501', '502']);
      assert.equal(hydrated.session.playCount, 0);
      assert.equal(stateStore.getState().session.playCount, 0);
      assert.equal(readHistory(historyPath).version, 1);

      await provider.refresh();
      const repeated = readHistory(historyPath).profiles['4242:osu'];
      assert.ok(repeated);
      assert.deepEqual(repeated.seenScoreIds, ['501', '502']);
      assert.equal(repeated.session.playCount, 0);
      assert.equal(stateStore.getState().session.playCount, 0);

      await provider.refresh();
      const afterNew = readHistory(historyPath).profiles['4242:osu'];
      assert.ok(afterNew);
      assert.deepEqual(afterNew.seenScoreIds, ['501', '502', '503']);
      assert.equal(afterNew.session.playCount, 1);
      assert.equal(afterNew.session.passes, 1);
      assert.equal(afterNew.session.fails, 0);
      assert.equal(stateStore.getState().session.playCount, 1);
    } finally {
      await provider.stop();
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    }
  });

  it('stores a failed recent score once and patches pp on the same score id', async () => {
    const dir = makeTempDir();
    const historyPath = path.join(dir, 'history.json');
    writeApiConfig(dir);
    const configStore = new ConfigStore({
      rootDir: dir,
      env: { OSU_CLIENT_SECRET: 'test-secret-not-real' },
    });
    const historyStore = new HistoryStore({ filePath: historyPath });
    const stateStore = new StateStore(configStore.getDisplayConfig(), 'osu');
    const fail = rawScore({
      id: 11,
      pp: null,
      passed: false,
      accuracy: 0.91,
      maxCombo: 222,
      mods: ['HD', { acronym: 'CL' }, { acronym: 'HR' }],
      title: 'Rock &amp; Roll',
      endedAt: '2026-12-18T15:04:00.000Z',
      statistics: {
        count_300: 100,
        count_100: 12,
        count_50: 3,
        count_miss: 4,
        count_geki: 1,
        count_katu: 2,
      },
      beatmap: {
        id: 555,
        version: '[4K] Advanced',
        difficulty_rating: 6.32,
        ar: 9.4,
        max_combo: 800,
      },
    });
    const seen = rawScore({ id: 10, pp: 80, passed: true, title: 'Already Seen' });
    const api = await serveApi({
      pages: [[seen], [fail, seen], [{ ...fail, pp: 44.44 }, seen]],
    });
    const provider = new OsuApiProvider({
      historyStore,
      getClientSecret: () => configStore.getClientSecret(),
      baseUrl: api.baseUrl,
      oauthUrl: api.oauthUrl,
    });

    try {
      await provider.start({ getConfig: () => configStore.getPublicConfig(), stateStore });
      await provider.refresh();
      const stored = readHistory(historyPath).profiles['4242:osu'];
      assert.ok(stored);
      const fails = stored.plays.filter((play) => play.scoreId === '11');
      assert.equal(fails.length, 1);
      assert.equal(stored.session.playCount, 1);
      assert.equal(stored.session.fails, 1);
      assert.equal(stateStore.getState().session.playCount, 1);
      const row = fails[0];
      assert.ok(row);
      assert.equal(row.beatmapId, 555);
      assert.equal(row.title, 'Rock & Roll');
      assert.equal(row.difficulty, '[4K] Advanced');
      assert.equal(row.difficultyRating, 6.32);
      assert.equal(row.approachRate, 9.4);
      assert.equal(row.combo, 222);
      assert.equal(row.pp, null);
      assert.equal(row.passed, false);
      assert.equal(row.grade, 'F');
      assert.equal(row.accuracy, 91);
      assert.deepEqual(row.mods, ['HD', 'HR']);
      assert.equal(row.playedAt, '2026-12-18T15:04:00.000Z');
      assert.deepEqual(row.hits, {
        count300: 100,
        count100: 12,
        count50: 3,
        countMiss: 4,
        countGeki: 1,
        countKatu: 2,
      });

      await provider.refresh();
      const patched = readHistory(historyPath).profiles['4242:osu'];
      assert.ok(patched);
      const patchedFails = patched.plays.filter((play) => play.scoreId === '11');
      assert.equal(patchedFails.length, 1);
      assert.equal(patchedFails[0]?.pp, 44.4);
      assert.equal(patched.session.playCount, 1);
      assert.equal(patched.session.fails, 1);
      assert.equal(stateStore.getState().session.playCount, 1);
      assert.equal(readHistory(historyPath).version, 1);
    } finally {
      await provider.stop();
      await api.close();
    }
  });

  it('marks only a new score that arrives after the first recent page', async () => {
    const dir = makeTempDir();
    const historyPath = path.join(dir, 'history.json');
    writeApiConfig(dir);
    const configStore = new ConfigStore({
      rootDir: dir,
      env: { OSU_CLIENT_SECRET: 'test-secret-not-real' },
    });
    const historyStore = new HistoryStore({ filePath: historyPath });
    const stateStore = new StateStore(configStore.getDisplayConfig(), 'osu');
    const marked: number[] = [];
    const api = await serveApi({
      pages: [
        [rawScore({ id: 10, pp: 80, passed: true })],
        [rawScore({ id: 11, pp: 40, passed: false }), rawScore({ id: 10, pp: 80, passed: true })],
      ],
    });
    const provider = new OsuApiProvider({
      historyStore,
      getClientSecret: () => configStore.getClientSecret(),
      baseUrl: api.baseUrl,
      oauthUrl: api.oauthUrl,
      onPostStartScore: (input) => {
        marked.push(input.scoreId);
      },
    });

    try {
      await provider.start({ getConfig: () => configStore.getPublicConfig(), stateStore });
      assert.deepEqual(marked, []);
      await provider.refresh();
      assert.deepEqual(marked, [11]);
      await provider.refresh();
      assert.deepEqual(marked, [11]);
    } finally {
      await provider.stop();
      await api.close();
    }
  });

  it('stores the first recent page, fails included, without marking a post-start score', async () => {
    const dir = makeTempDir();
    const historyPath = path.join(dir, 'history.json');
    writeApiConfig(dir);
    const configStore = new ConfigStore({
      rootDir: dir,
      env: { OSU_CLIENT_SECRET: 'test-secret-not-real' },
    });
    const historyStore = new HistoryStore({ filePath: historyPath });
    const recordPlay = historyStore.recordPlay.bind(historyStore);
    let recordings = 0;
    historyStore.recordPlay = (params) => {
      recordings += 1;
      return recordPlay(params);
    };
    const stateStore = new StateStore(configStore.getDisplayConfig(), 'osu');
    assert.equal(stateStore.getState().mode, 'demo');
    const api = await serveApi({
      pages: [
        [
          rawScore({ id: 5, pp: 10, passed: true }),
          rawScore({ id: 4, pp: 11, passed: true }),
          rawScore({ id: 3, pp: null, passed: false, title: 'Hydrated Fail' }),
          rawScore({
            id: 2,
            pp: 12,
            passed: true,
            beatmap: { id: 2002, version: '[7K] Hard' },
          }),
          rawScore({ id: 1, pp: 13, passed: true }),
        ],
      ],
      best: [rawScore({ id: 9001, pp: 400, passed: true, title: 'Best Only' })],
    });
    const provider = new OsuApiProvider({
      historyStore,
      getClientSecret: () => configStore.getClientSecret(),
      baseUrl: api.baseUrl,
      oauthUrl: api.oauthUrl,
    });

    try {
      await provider.start({ getConfig: () => configStore.getPublicConfig(), stateStore });
      const history = readHistory(historyPath);
      const profile = history.profiles['4242:osu'];
      assert.equal(history.version, 1);
      assert.ok(profile);
      assert.deepEqual(
        profile.plays.map((play) => play.scoreId).sort(),
        ['1', '2', '3', '4', '5'],
      );
      assert.equal(profile.plays.filter((play) => play.passed === false).length, 1);
      const keyed = profile.plays.find((play) => play.scoreId === '2');
      assert.equal(keyed?.difficulty, '[7K] Hard');
      assert.equal(keyed?.difficultyRating, null);
      assert.equal(keyed?.approachRate, null);
      assert.equal(keyed?.beatmapId, 2002);
      assert.equal(profile.plays.some((play) => play.scoreId === '9001'), false);
      assert.equal(profile.session.playCount, 0);
      assert.equal(profile.session.passes, 0);
      assert.equal(profile.session.fails, 0);
      assert.equal(profile.lastSentence, null);
      assert.ok(Object.keys(profile.dailyRanks).length >= 1);
      assert.equal(recordings, 0);
      assert.equal(stateStore.getState().session.playCount, 0);
      assert.equal(stateStore.getState().schemaVersion, 2);
      for (const key of ['coach', 'plays', 'focus', 'sentence', 'lastSentence', 'skill']) {
        assert.equal(Object.hasOwn(stateStore.getState(), key), false);
      }
      assert.equal(api.counts.attributes, 0);
      assert.equal(api.counts.beatmaps, 0);
      assert.ok(
        api.urls.some(
          (url) => url.includes('/scores/recent') && url.includes('include_fails=1') && url.includes('limit=5'),
        ),
      );
    } finally {
      await provider.stop();
      await api.close();
    }
  });

  it('files a score under the ruleset on that score when the UI mode changes mid-refresh', async () => {
    const dir = makeTempDir();
    const historyPath = path.join(dir, 'history.json');
    writeApiConfig(dir, 'osu');
    const configStore = new ConfigStore({
      rootDir: dir,
      env: { OSU_CLIENT_SECRET: 'test-secret-not-real' },
    });
    const historyStore = new HistoryStore({ filePath: historyPath });
    const stateStore = new StateStore(configStore.getDisplayConfig(), 'osu');
    let uiMode: GameMode = 'osu';
    const api = await serveApi({
      pages: [
        [
          rawScore({
            id: 77,
            pp: null,
            passed: false,
            rulesetId: 1,
            mode: 'taiko',
            title: 'Taiko Fail',
            beatmap: { id: 770, version: 'Inner Oni', difficulty_rating: 4.5, ar: 8 },
          }),
        ],
      ],
      onRecent: () => {
        uiMode = 'fruits';
      },
    });
    const provider = new OsuApiProvider({
      historyStore,
      getClientSecret: () => configStore.getClientSecret(),
      baseUrl: api.baseUrl,
      oauthUrl: api.oauthUrl,
    });

    try {
      await provider.start({
        getConfig: () => {
          const config = configStore.getPublicConfig();
          return { ...config, osu: { ...config.osu, mode: uiMode } };
        },
        stateStore,
      });
      const history = readHistory(historyPath);
      assert.equal(history.version, 1);
      assert.deepEqual(
        history.profiles['4242:taiko']?.plays.map((play) => play.scoreId),
        ['77'],
      );
      assert.equal(history.profiles['4242:taiko']?.plays[0]?.beatmapId, 770);
      assert.equal(history.profiles['4242:taiko']?.session.playCount ?? 0, 0);
      assert.equal(
        history.profiles['4242:osu']?.plays.some((play) => play.scoreId === '77') ?? false,
        false,
      );
      assert.equal(history.profiles['4242:fruits'], undefined);
      assert.equal(stateStore.getState().session.playCount, 0);
    } finally {
      await provider.stop();
      await api.close();
    }
  });

  it('does not append demo scores', async () => {
    const dir = makeTempDir();
    const historyPath = path.join(dir, 'history.json');
    writeApiConfig(dir);
    const configStore = new ConfigStore({
      rootDir: dir,
      env: { OSU_CLIENT_SECRET: 'test-secret-not-real' },
    });
    const historyStore = new HistoryStore({ filePath: historyPath });
    const stateStore = new StateStore(configStore.getDisplayConfig(), 'osu');
    stateStore.setLastPlay(demoLastPlay());
    const api = await serveApi({
      pages: [
        [
          rawScore({ id: 30, pp: 50, passed: true, title: 'Real Score', mode: 'osu', rulesetId: 0 }),
          rawScore({ id: 31, pp: 10, passed: true, title: 'Demo Source', source: 'demo', mode: 'osu' }),
          rawScore({ id: 32, pp: 10, passed: true, title: 'Demo Mode', mode: 'demo', rulesetId: 0 }),
        ],
      ],
    });
    const provider = new OsuApiProvider({
      historyStore,
      getClientSecret: () => configStore.getClientSecret(),
      baseUrl: api.baseUrl,
      oauthUrl: api.oauthUrl,
    });

    try {
      assert.equal(stateStore.getState().mode, 'demo');
      await provider.start({ getConfig: () => configStore.getPublicConfig(), stateStore });
      const profile = readHistory(historyPath).profiles['4242:osu'];
      assert.ok(profile);
      assert.deepEqual(
        profile.plays.map((play) => play.scoreId),
        ['30'],
      );
      assert.equal(readHistory(historyPath).version, 1);
    } finally {
      await provider.stop();
      await api.close();
    }
  });

  it('copies cached aim and speed and does not request attributes for a miss', async () => {
    const dir = makeTempDir();
    const historyPath = path.join(dir, 'history.json');
    writeApiConfig(dir);
    const configStore = new ConfigStore({
      rootDir: dir,
      env: { OSU_CLIENT_SECRET: 'test-secret-not-real' },
    });
    const historyStore = new HistoryStore({ filePath: historyPath });
    const stateStore = new StateStore(configStore.getDisplayConfig(), 'osu');
    const api = await serveApi({
      pages: [
        [],
        [
          rawScore({
            id: 61,
            pp: 70,
            passed: true,
            mode: 'osu',
            rulesetId: 0,
            beatmap: { id: 321, version: 'Cached', difficulty_rating: 5.2, ar: 9 },
          }),
          rawScore({
            id: 62,
            pp: null,
            passed: false,
            mode: 'osu',
            rulesetId: 0,
            beatmap: { id: 999, version: 'Uncached', difficulty_rating: 4, ar: 8 },
          }),
        ],
      ],
      beatmaps: {
        321: {
          id: 321,
          beatmapset_id: 1,
          version: 'Cached',
          difficulty_rating: 5.2,
          bpm: 180,
          ar: 9,
          accuracy: 8,
          cs: 4,
          drain: 5,
          total_length: 120,
          status: 'ranked',
          beatmapset: { id: 1, title: 'Cached Map', artist: 'Art', creator: 'Map' },
        },
      },
      attributes: {
        321: { star_rating: 5.2, max_combo: 500, aim_difficulty: 2.4, speed_difficulty: 1.8 },
      },
    });
    const provider = new OsuApiProvider({
      historyStore,
      getClientSecret: () => configStore.getClientSecret(),
      baseUrl: api.baseUrl,
      oauthUrl: api.oauthUrl,
    });

    try {
      await provider.start({ getConfig: () => configStore.getPublicConfig(), stateStore });
      await provider.resolveBeatmap(321);
      assert.equal(api.counts.attributes, 1);
      assert.equal(api.counts.beatmaps, 1);
      await provider.refresh();
      assert.equal(api.counts.attributes, 1);
      assert.equal(api.counts.beatmaps, 1);
      const plays = readHistory(historyPath).profiles['4242:osu']?.plays ?? [];
      const cached = plays.find((play) => play.scoreId === '61');
      const missed = plays.find((play) => play.scoreId === '62');
      assert.ok(cached);
      assert.ok(missed);
      assert.equal(cached.aimDifficulty, 2.4);
      assert.equal(cached.speedDifficulty, 1.8);
      assert.equal(missed.aimDifficulty, null);
      assert.equal(missed.speedDifficulty, null);
    } finally {
      await provider.stop();
      await api.close();
    }
  });
});
