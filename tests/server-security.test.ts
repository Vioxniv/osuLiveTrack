import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { ConfigStore } from '../src/core/config-store.js';
import { HistoryStore } from '../src/core/history-store.js';
import { StateStore } from '../src/core/state-store.js';
import { DemoProvider } from '../src/providers/demo-provider.js';
import { startHttpServer } from '../src/server/http-server.js';
import { sanitizeError } from '../src/server/security.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olt-server-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function rawRequest(options: {
  port: number;
  method?: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: options.port,
        method: options.method ?? 'GET',
        path: options.path,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

describe('HTTP Server & Security Hardening', () => {
  it('allows no-Origin GET /api/state, /api/health, /api/capabilities and blocks foreign Host/Origin', async () => {
    const dir = makeTempDir();
    const secret = 'super_secret_never_expose_12345';
    fs.writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({
        osu: { username: 'TestUser', mode: 'osu', clientId: '100' },
        server: { host: '127.0.0.1', port: 0, pollIntervalSeconds: 60 },
      }),
    );

    const configStore = new ConfigStore({
      rootDir: dir,
      env: { OSU_CLIENT_SECRET: secret },
    });
    const historyStore = new HistoryStore({ filePath: path.join(dir, 'history.json') });
    const stateStore = new StateStore(configStore.getDisplayConfig(), 'osu');
    const demo = new DemoProvider({ tickMs: 0 });
    await demo.start({ getConfig: () => configStore.getPublicConfig(), stateStore });

    const server = await startHttpServer({ configStore, historyStore, stateStore });

    try {
      // Streamlabs / OBS browser sources send no Origin
      const stateRes = await rawRequest({
        port: server.port,
        path: '/api/state',
        headers: { Host: `127.0.0.1:${server.port}` },
      });
      assert.equal(stateRes.status, 200);
      assert.equal(stateRes.headers['access-control-allow-origin'], undefined);
      assert.equal(stateRes.body.includes(secret), false);
      assert.equal(stateRes.body.includes(server.adminToken), false);

      const healthRes = await rawRequest({
        port: server.port,
        path: '/api/health',
        headers: { Host: `localhost:${server.port}` },
      });
      assert.equal(healthRes.status, 200);
      assert.equal(JSON.parse(healthRes.body).ok, true);

      const capRes = await rawRequest({
        port: server.port,
        path: '/api/capabilities',
        headers: { Host: `127.0.0.1:${server.port}` },
      });
      assert.equal(capRes.status, 200);

      // Serves dashboard with injected admin token and overlay routes + static fonts/css
      const dashRes = await rawRequest({
        port: server.port,
        path: '/',
        headers: { Host: `127.0.0.1:${server.port}` },
      });
      assert.equal(dashRes.status, 200);
      assert.equal(dashRes.body.includes(server.adminToken), true);

      const overlayRes = await rawRequest({
        port: server.port,
        path: '/overlay/tracker?layout=slot&w=462&h=540',
        headers: { Host: `127.0.0.1:${server.port}` },
      });
      assert.equal(overlayRes.status, 200);
      assert.equal(overlayRes.body.includes('/overlay-client.js'), true);

      const demoApiRes = await rawRequest({
        port: server.port,
        path: '/api/state?demo=1',
        headers: { Host: `127.0.0.1:${server.port}` },
      });
      assert.equal(demoApiRes.status, 200);
      assert.equal(JSON.parse(demoApiRes.body).mode, 'demo');

      // DNS rebinding / foreign Host header must be rejected
      const badHost = await rawRequest({
        port: server.port,
        path: '/api/state',
        headers: { Host: `attacker.example:${server.port}` },
      });
      assert.equal(badHost.status, 403);

      // Foreign Origin must be rejected
      const badOrigin = await rawRequest({
        port: server.port,
        path: '/api/state',
        headers: {
          Host: `127.0.0.1:${server.port}`,
          Origin: 'https://evil.example',
        },
      });
      assert.equal(badOrigin.status, 403);

      // Missing admin token on POST must be rejected
      const noTokenPost = await rawRequest({
        port: server.port,
        method: 'POST',
        path: '/api/config',
        headers: {
          Host: `127.0.0.1:${server.port}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ overlay: { days: 14 } }),
      });
      assert.equal(noTokenPost.status, 403);

      // Wrong Content-Type with valid token must be rejected (415)
      const badContentType = await rawRequest({
        port: server.port,
        method: 'POST',
        path: '/api/config',
        headers: {
          Host: `127.0.0.1:${server.port}`,
          'X-OLT-Admin-Token': server.adminToken,
          'Content-Type': 'text/plain',
        },
        body: '{}',
      });
      assert.equal(badContentType.status, 415);

      // Valid POST /api/config updates config and never echoes secret
      const validPost = await rawRequest({
        port: server.port,
        method: 'POST',
        path: '/api/config',
        headers: {
          Host: `127.0.0.1:${server.port}`,
          Origin: `http://127.0.0.1:${server.port}`,
          'X-OLT-Admin-Token': server.adminToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          osu: { clientSecret: 'updated_secret_999' },
          overlay: { days: 14 },
        }),
      });
      assert.equal(validPost.status, 200);
      assert.equal(validPost.body.includes('updated_secret_999'), false);
      assert.equal(validPost.body.includes(secret), false);
      assert.equal(JSON.parse(validPost.body).hasClientSecret, true);
      assert.equal(JSON.parse(validPost.body).overlay.days, 14);
    } finally {
      await server.close();
      await demo.stop();
    }
  });

  it('streams initial snapshot and live updates over SSE without exposing secrets', async () => {
    const dir = makeTempDir();
    fs.writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({ server: { host: '127.0.0.1', port: 0 } }),
    );
    const secret = 'sse_hidden_secret_abc';
    const configStore = new ConfigStore({ rootDir: dir, env: { OSU_CLIENT_SECRET: secret } });
    const historyStore = new HistoryStore({ filePath: path.join(dir, 'history.json') });
    const stateStore = new StateStore(configStore.getDisplayConfig(), 'osu');
    const server = await startHttpServer({ configStore, historyStore, stateStore });

    try {
      const received = await new Promise<string>((resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port: server.port,
            path: '/api/stream',
            headers: { Host: `127.0.0.1:${server.port}` },
          },
          (res) => {
            assert.equal(res.statusCode, 200);
            let buffer = '';
            let pushed = false;
            res.on('data', (chunk: Buffer) => {
              buffer += chunk.toString('utf8');
              if (!pushed && buffer.includes('event: state')) {
                pushed = true;
                stateStore.setScreenState('PLAYING', true);
              }
              if (buffer.includes('"screenState":"PLAYING"')) {
                req.destroy();
                resolve(buffer);
              }
            });
          },
        );
        req.on('error', reject);
        req.end();
      });

      assert.equal(received.includes('event: state'), true);
      assert.equal(received.includes('"screenState":"PLAYING"'), true);
      assert.equal(received.includes(secret), false);
    } finally {
      await server.close();
    }
  });

  it('sanitizes secrets and bearer tokens from error messages', () => {
    const sanitized = sanitizeError(
      new Error('Auth failed with secret_xyz and Bearer abcdefghijklmnop123456'),
      ['secret_xyz'],
    );
    assert.equal(sanitized.includes('secret_xyz'), false);
    assert.equal(sanitized.includes('abcdefghijklmnop123456'), false);
    assert.equal(sanitized.includes('[REDACTED]'), true);
  });

  it('emits named SSE ping events so idle overlays stay alive', async () => {
    const dir = makeTempDir();
    fs.writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({ server: { host: '127.0.0.1', port: 0 } }),
    );
    const configStore = new ConfigStore({ rootDir: dir, env: {} });
    const historyStore = new HistoryStore({ filePath: path.join(dir, 'history.json') });
    const stateStore = new StateStore(configStore.getDisplayConfig(), 'osu');
    const server = await startHttpServer({
      configStore,
      historyStore,
      stateStore,
      keepaliveMs: 60,
    });

    try {
      const received = await new Promise<string>((resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port: server.port,
            path: '/api/stream',
            headers: { Host: `127.0.0.1:${server.port}` },
          },
          (res) => {
            let buffer = '';
            res.on('data', (chunk: Buffer) => {
              buffer += chunk.toString('utf8');
              if (buffer.includes('event: ping')) {
                req.destroy();
                resolve(buffer);
              }
            });
          },
        );
        req.on('error', reject);
        req.end();
      });
      assert.equal(received.includes('event: ping'), true);
    } finally {
      await server.close();
    }
  });

  it('catches handler rejections and file stream errors without crashing the server', async () => {
    const dir = makeTempDir();
    const webDir = path.join(dir, 'web');
    fs.mkdirSync(webDir, { recursive: true });
    const unreadable = path.join(webDir, 'secret.txt');
    fs.writeFileSync(unreadable, 'hello');
    fs.chmodSync(unreadable, 0o000);

    const secret = 'test-secret-not-real';
    fs.writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({ server: { host: '127.0.0.1', port: 0 } }),
    );
    const configStore = new ConfigStore({ rootDir: dir, env: { OSU_CLIENT_SECRET: secret } });
    const historyStore = new HistoryStore({ filePath: path.join(dir, 'history.json') });
    historyStore.resetSession = () => {
      throw new Error(`Boom with ${secret}`);
    };
    const stateStore = new StateStore(configStore.getDisplayConfig(), 'osu');
    const server = await startHttpServer({
      configStore,
      historyStore,
      stateStore,
      webDir,
      onRefresh: async () => {
        throw new Error(`Refresh boom ${secret}`);
      },
    });

    try {
      const resetErr = await rawRequest({
        port: server.port,
        method: 'POST',
        path: '/api/session/reset',
        headers: {
          Host: `127.0.0.1:${server.port}`,
          'X-OLT-Admin-Token': server.adminToken,
          'Content-Type': 'application/json',
        },
        body: '{}',
      });
      assert.equal(resetErr.status, 500);
      assert.equal(resetErr.body.includes(secret), false);
      assert.equal(resetErr.body.includes('[REDACTED]'), true);

      const refreshErr = await rawRequest({
        port: server.port,
        method: 'POST',
        path: '/api/refresh',
        headers: {
          Host: `127.0.0.1:${server.port}`,
          'X-OLT-Admin-Token': server.adminToken,
          'Content-Type': 'application/json',
        },
        body: '{}',
      });
      assert.equal(refreshErr.status, 500);
      assert.equal(refreshErr.body.includes(secret), false);

      // Broken static file (if non-root) or health check proves server stays alive
      await rawRequest({
        port: server.port,
        path: '/secret.txt',
        headers: { Host: `127.0.0.1:${server.port}` },
      });
      const stillAlive = await rawRequest({
        port: server.port,
        path: '/api/health',
        headers: { Host: `127.0.0.1:${server.port}` },
      });
      assert.equal(stillAlive.status, 200);
    } finally {
      try {
        fs.chmodSync(unreadable, 0o644);
      } catch {
        // Ignore cleanup permission reset
      }
      await server.close();
    }
  });
});

function writeHistory(
  filePath: string,
  profiles: Record<string, { plays: unknown[]; lastSentence: string | null }>,
): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify({ version: 1, profiles }, null, 2)}\n`);
}

function playRow(input: {
  title: string;
  difficulty: string;
  grade: string;
  accuracy: number;
  mods: string[];
  passed: boolean;
  playedAt: string;
}): Record<string, unknown> {
  return {
    scoreId: input.title,
    beatmapId: 1,
    title: input.title,
    difficulty: input.difficulty,
    difficultyRating: 4,
    approachRate: 9,
    aimDifficulty: null,
    speedDifficulty: null,
    grade: input.grade,
    passed: input.passed,
    accuracy: input.accuracy,
    pp: null,
    mods: input.mods,
    combo: 100,
    hits: null,
    playedAt: input.playedAt,
  };
}

async function startCoachServer(options: {
  dir: string;
  secret?: string;
  userId?: number | null;
  mode?: 'live' | 'demo';
  apiStatus?: 'ok' | 'unconfigured' | 'error' | 'demo';
  webDir?: string;
}): Promise<{
  server: Awaited<ReturnType<typeof startHttpServer>>;
  stateStore: StateStore;
  historyStore: HistoryStore;
  dataDir: string;
}> {
  const dataDir = path.join(options.dir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(
    path.join(options.dir, 'config.json'),
    JSON.stringify({
      osu: { username: 'TestUser', mode: 'osu', clientId: '100' },
      server: { host: '127.0.0.1', port: 0, pollIntervalSeconds: 60 },
    }),
  );
  const configStore = new ConfigStore({
    rootDir: options.dir,
    env: options.secret ? { OSU_CLIENT_SECRET: options.secret } : {},
  });
  const historyStore = new HistoryStore({ filePath: path.join(dataDir, 'history.json') });
  const stateStore = new StateStore(configStore.getDisplayConfig(), 'osu');
  const current = stateStore.getState();
  stateStore.patchState({
    mode: options.mode ?? 'live',
    profile: { ...current.profile, userId: options.userId === undefined ? 42 : options.userId },
    connection: {
      ...current.connection,
      apiStatus: options.apiStatus ?? 'ok',
    },
  });
  const server = await startHttpServer({
    configStore,
    historyStore,
    stateStore,
    webDir: options.webDir,
  });
  return { server, stateStore, historyStore, dataDir };
}

function writeWeight(dataDir: string): void {
  const models = path.join(dataDir, 'models');
  fs.mkdirSync(models, { recursive: true });
  fs.writeFileSync(path.join(models, 'coach.gguf'), 'placeholder');
}

describe('Coach pages and skin route', () => {
  it('returns active-mode plays newest first without secrets or selectors', async () => {
    const dir = makeTempDir();
    const secret = 'coach_secret_never_expose_999';
    const historyPath = path.join(dir, 'data', 'history.json');
    writeHistory(historyPath, {
      '42:osu': {
        lastSentence: 'Practice speed on Saved Map.',
        plays: [
          playRow({
            title: 'Older Map',
            difficulty: 'Normal',
            grade: 'B',
            accuracy: 91.2,
            mods: ['HD'],
            passed: true,
            playedAt: '2026-12-18T10:00:00.000Z',
          }),
          playRow({
            title: secret,
            difficulty: 'Hard',
            grade: 'F',
            accuracy: 70.5,
            mods: ['NF'],
            passed: false,
            playedAt: '2026-12-18T11:00:00.000Z',
          }),
        ],
      },
      '42:taiko': {
        lastSentence: 'Practice aim on Taiko Map.',
        plays: [
          playRow({
            title: 'Taiko Map',
            difficulty: 'Oni',
            grade: 'A',
            accuracy: 96,
            mods: [],
            passed: true,
            playedAt: '2026-12-18T12:00:00.000Z',
          }),
        ],
      },
    });
    const { server, stateStore, dataDir } = await startCoachServer({
      dir,
      secret,
      userId: 42,
    });
    writeWeight(dataDir);

    try {
      const res = await rawRequest({
        port: server.port,
        path: '/api/coach?mode=taiko&user=1&file=/etc/passwd',
        headers: { Host: `127.0.0.1:${server.port}` },
      });
      assert.equal(res.status, 200);
      const body = JSON.parse(res.body) as {
        status: string;
        ruleset: string;
        sentence: string;
        accuracy: number;
        focus: string;
        mapTitle: string;
        plays: Array<{
          title: string;
          difficulty: string;
          grade: string;
          accuracy: number;
          mods: string[];
          passed: boolean;
        }>;
      };
      assert.equal(body.status, 'ready');
      assert.equal(body.ruleset, 'osu');
      assert.equal(body.sentence, 'Practice speed on Saved Map.');
      assert.equal(body.focus, 'speed');
      assert.equal(body.mapTitle, 'Saved Map');
      assert.equal(body.plays.length, 2);
      assert.equal(body.plays[0]?.difficulty, 'Hard');
      assert.equal(body.plays[0]?.grade, 'F');
      assert.equal(body.plays[0]?.accuracy, 70.5);
      assert.deepEqual(body.plays[0]?.mods, ['NF']);
      assert.equal(body.plays[0]?.passed, false);
      assert.equal(body.plays[1]?.title, 'Older Map');
      assert.equal(body.plays[1]?.passed, true);
      assert.equal(res.body.includes(secret), false);
      assert.equal(res.body.includes(server.adminToken), false);
      assert.equal(res.body.includes('clientSecret'), false);
      assert.equal(res.body.includes('Bearer '), false);
      assert.equal(res.body.includes(dir), false);

      const stateRes = await rawRequest({
        port: server.port,
        path: '/api/state',
        headers: { Host: `127.0.0.1:${server.port}` },
      });
      const state = JSON.parse(stateRes.body) as Record<string, unknown>;
      assert.equal('lastSentence' in state, false);
      assert.equal('plays' in state, false);
      assert.equal('focus' in state, false);
      assert.equal('mapTitle' in state, false);

      stateStore.switchGameMode('taiko', 'manual');
      const taiko = await rawRequest({
        port: server.port,
        path: '/api/coach',
        headers: { Host: `127.0.0.1:${server.port}` },
      });
      const taikoBody = JSON.parse(taiko.body) as {
        ruleset: string;
        plays: Array<{ title: string }>;
      };
      assert.equal(taikoBody.ruleset, 'taiko');
      assert.equal(taikoBody.plays.length, 1);
      assert.equal(taikoBody.plays[0]?.title, 'Taiko Map');

      const badHost = await rawRequest({
        port: server.port,
        path: '/api/coach',
        headers: { Host: `attacker.example:${server.port}` },
      });
      assert.equal(badHost.status, 403);
    } finally {
      await server.close();
    }
  });

  it('chooses demo, no-credentials, no-model, and no-plays in that order', async () => {
    const dir = makeTempDir();
    const { server, stateStore, dataDir } = await startCoachServer({ dir });
    try {
      const noSecret = await rawRequest({
        port: server.port,
        path: '/api/coach',
        headers: { Host: `127.0.0.1:${server.port}` },
      });
      assert.equal(JSON.parse(noSecret.body).status, 'no-credentials');

      const demoDir = makeTempDir();
      const demo = await startCoachServer({
        dir: demoDir,
        mode: 'demo',
        apiStatus: 'demo',
      });
      try {
        const historyPath = path.join(demo.dataDir, 'history.json');
        const before = fs.existsSync(historyPath) ? fs.readFileSync(historyPath) : null;
        const demoRes = await rawRequest({
          port: demo.server.port,
          path: '/api/coach',
          headers: { Host: `127.0.0.1:${demo.server.port}` },
        });
        const demoBody = JSON.parse(demoRes.body) as {
          status: string;
          sentence: string;
          plays: unknown[];
        };
        assert.equal(demoBody.status, 'demo');
        assert.equal(
          demoBody.sentence,
          'Demo mode shows a sample next step and does not write plays.',
        );
        assert.equal(demoBody.plays.length, 0);
        const after = fs.existsSync(historyPath) ? fs.readFileSync(historyPath) : null;
        assert.deepEqual(after, before);
      } finally {
        await demo.server.close();
      }

      const secretDir = makeTempDir();
      const secretServer = await startCoachServer({
        dir: secretDir,
        secret: 'configured_secret_abc',
        userId: 42,
      });
      try {
        const noModel = await rawRequest({
          port: secretServer.server.port,
          path: '/api/coach',
          headers: { Host: `127.0.0.1:${secretServer.server.port}` },
        });
        assert.equal(JSON.parse(noModel.body).status, 'no-model');

        writeWeight(secretServer.dataDir);
        const noPlays = await rawRequest({
          port: secretServer.server.port,
          path: '/api/coach',
          headers: { Host: `127.0.0.1:${secretServer.server.port}` },
        });
        assert.equal(JSON.parse(noPlays.body).status, 'no-plays');
      } finally {
        await secretServer.server.close();
      }

      stateStore.setScreenState('PLAYING', true);
      assert.equal(dataDir.endsWith('data'), true);
    } finally {
      await server.close();
    }
  });

  it('returns waiting while a map is playing and keeps the stored sentence', async () => {
    const dir = makeTempDir();
    writeHistory(path.join(dir, 'data', 'history.json'), {
      '42:osu': {
        lastSentence: 'Practice reading on Held Map.',
        plays: [
          playRow({
            title: 'Held Map',
            difficulty: 'Insane',
            grade: 'S',
            accuracy: 98.1,
            mods: [],
            passed: true,
            playedAt: '2026-12-18T13:00:00.000Z',
          }),
        ],
      },
    });
    const { server, stateStore, dataDir } = await startCoachServer({
      dir,
      secret: 'waiting_secret_123',
      userId: 42,
    });
    writeWeight(dataDir);
    try {
      stateStore.setScreenState('PLAYING', true);
      const res = await rawRequest({
        port: server.port,
        path: '/api/coach',
        headers: { Host: `127.0.0.1:${server.port}` },
      });
      const body = JSON.parse(res.body) as {
        status: string;
        sentence: string;
        accuracy: number;
      };
      assert.equal(body.status, 'waiting');
      assert.equal(body.sentence, 'Practice reading on Held Map.');
      assert.equal(body.accuracy, 98.1);
    } finally {
      await server.close();
    }
  });

  it('serves breakdown and companion documents without the admin token', async () => {
    const dir = makeTempDir();
    const { server } = await startCoachServer({ dir, secret: 'doc_secret_123' });
    try {
      const breakdown = await rawRequest({
        port: server.port,
        path: '/breakdown.html',
        headers: { Host: `127.0.0.1:${server.port}` },
      });
      assert.equal(breakdown.status, 200);
      assert.equal(breakdown.body.includes('olt-admin-token'), false);
      assert.equal(breakdown.body.includes(server.adminToken), false);

      const companion = await rawRequest({
        port: server.port,
        path: '/companion.html',
        headers: { Host: `127.0.0.1:${server.port}` },
      });
      assert.equal(companion.status, 200);
      assert.equal(companion.body.includes('olt-admin-token'), false);
      assert.equal(companion.body.includes('Exclusive fullscreen covers this window.'), true);
      assert.equal(companion.body.includes('/skins/companion.svg'), true);

      const dash = await rawRequest({
        port: server.port,
        path: '/',
        headers: { Host: `127.0.0.1:${server.port}` },
      });
      assert.equal(dash.body.includes('/breakdown.html'), true);
      assert.equal(dash.body.includes('/companion.html'), true);
      assert.equal(dash.body.includes('.gguf'), false);

      for (const route of [
        '/overlay/tracker',
        '/overlay/full',
        '/overlay/rank-graph',
        '/overlay/now-playing',
        '/overlay/session',
      ]) {
        const overlay = await rawRequest({
          port: server.port,
          path: route,
          headers: { Host: `127.0.0.1:${server.port}` },
        });
        assert.equal(overlay.status, 200);
        assert.equal(overlay.body.includes('companion.js'), false);
        assert.equal(overlay.body.includes('Exclusive fullscreen covers this window.'), false);
      }

      const companionJs = await rawRequest({
        port: server.port,
        path: '/companion.js',
        headers: { Host: `127.0.0.1:${server.port}` },
      });
      assert.equal(companionJs.body.includes('2000'), true);
      assert.equal(companionJs.body.includes('/api/coach'), true);
      assert.equal(companionJs.body.includes('Waiting for the next result.'), true);
      assert.equal(
        companionJs.body.includes('Add an osu! client secret on this machine to store plays.'),
        true,
      );
      assert.equal(
        companionJs.body.includes('Add a model file on this machine to get a next step.'),
        true,
      );
      assert.equal(companionJs.body.includes('No stored plays for this ruleset yet.'), true);
      assert.equal(
        companionJs.body.includes('Demo mode shows a sample next step and does not write plays.'),
        true,
      );
    } finally {
      await server.close();
    }
  });

  it('serves only companion.svg with sandbox headers and rejects other skin paths', async () => {
    const dir = makeTempDir();
    const { server, dataDir } = await startCoachServer({ dir, secret: 'skin_secret_123' });
    const skins = path.join(dataDir, 'skins');
    fs.mkdirSync(skins, { recursive: true });
    fs.writeFileSync(
      path.join(skins, 'companion.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" id="olt-user-skin"></svg>',
    );

    try {
      const skin = await rawRequest({
        port: server.port,
        path: '/skins/companion.svg?file=/etc/passwd',
        headers: { Host: `127.0.0.1:${server.port}` },
      });
      assert.equal(skin.status, 200);
      assert.equal(String(skin.headers['content-type']).startsWith('image/svg+xml'), true);
      assert.equal(skin.headers['x-content-type-options'], 'nosniff');
      const csp = String(skin.headers['content-security-policy'] ?? '');
      assert.equal(csp.includes('sandbox'), true);
      assert.equal(csp.includes('allow-scripts'), false);
      assert.equal(csp.includes('allow-same-origin'), false);
      assert.equal(skin.body.includes('olt-user-skin'), true);
      assert.equal(skin.body.includes(dir), false);

      const other = await rawRequest({
        port: server.port,
        path: '/skins/other.svg',
        headers: { Host: `127.0.0.1:${server.port}` },
      });
      assert.equal(other.status, 404);
      assert.equal(other.body.includes(dir), false);
      assert.equal(other.body.includes('/Users/'), false);

      const escaped = await rawRequest({
        port: server.port,
        path: '/skins/../history.json',
        headers: { Host: `127.0.0.1:${server.port}` },
      });
      assert.equal(escaped.status, 404);
      assert.equal(escaped.body.includes(dir), false);
      assert.equal(escaped.body.includes('history.json'), false);

      fs.rmSync(path.join(skins, 'companion.svg'));
      const missing = await rawRequest({
        port: server.port,
        path: '/skins/companion.svg',
        headers: { Host: `127.0.0.1:${server.port}` },
      });
      assert.equal(missing.status, 200);
      assert.equal(missing.body.includes('olt-companion-art'), true);
      assert.equal(String(missing.headers['content-security-policy']).includes('sandbox'), true);

      const companion = await rawRequest({
        port: server.port,
        path: '/companion.html',
        headers: { Host: `127.0.0.1:${server.port}` },
      });
      assert.equal(companion.status, 200);
      assert.equal(companion.body.includes('Waiting for the next result.'), true);

      const outside = path.join(dir, 'outside.svg');
      fs.writeFileSync(outside, '<svg xmlns="http://www.w3.org/2000/svg" id="outside-skin"></svg>');
      fs.symlinkSync(outside, path.join(skins, 'companion.svg'));
      const linked = await rawRequest({
        port: server.port,
        path: '/skins/companion.svg',
        headers: { Host: `127.0.0.1:${server.port}` },
      });
      assert.equal(linked.body.includes('outside-skin'), false);
      assert.equal(linked.body.includes('olt-companion-art'), true);
      assert.equal(linked.body.includes(dir), false);
    } finally {
      await server.close();
    }
  });

  it('redacts a skin read failure and omits the filesystem path', async () => {
    const dir = makeTempDir();
    const { server, dataDir } = await startCoachServer({ dir, secret: 'fail_secret_123' });
    const skin = path.join(dataDir, 'skins', 'companion.svg');
    fs.mkdirSync(path.dirname(skin), { recursive: true });
    fs.writeFileSync(skin, '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    fs.chmodSync(skin, 0o000);
    try {
      const res = await rawRequest({
        port: server.port,
        path: '/skins/companion.svg',
        headers: { Host: `127.0.0.1:${server.port}` },
      });
      assert.equal(res.status, 500);
      assert.equal(res.body.includes(dir), false);
      assert.equal(res.body.includes(skin), false);
      assert.equal(res.body.includes('/var/'), false);
      assert.equal(res.body.includes('[LOCAL_PATH]'), true);
    } finally {
      try {
        fs.chmodSync(skin, 0o644);
      } catch {
        // Ignore cleanup permission reset
      }
      await server.close();
    }
  });
});
