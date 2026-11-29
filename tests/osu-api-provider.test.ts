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
      postSubmitDelaysMs: [30, 80],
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
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(beatmapHits, 1);
      assert.equal(stateStore.getState().currentMap?.title, 'Test Song');
      assert.ok((stateStore.getState().currentMap?.whatIf?.acc98 ?? 0) > 0);

      // Selecting cached map again should not hit /beatmaps/1234 again
      await provider.resolveBeatmap(1234);
      assert.equal(beatmapHits, 1);

      // Score submit triggers scheduled refreshes
      const beforeUserHits = userHits;
      provider.onScoreSubmitted();
      await new Promise((r) => setTimeout(r, 140));
      assert.ok(userHits >= beforeUserHits + 2);
      assert.equal(tokenHits, 1);
    } finally {
      await provider.stop();
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    }
  });
});
