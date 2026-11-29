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
