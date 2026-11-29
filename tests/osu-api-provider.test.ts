import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { ConfigStore } from '../src/core/config-store.js';
import { HistoryStore } from '../src/core/history-store.js';
import { StateStore } from '../src/core/state-store.js';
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
});
