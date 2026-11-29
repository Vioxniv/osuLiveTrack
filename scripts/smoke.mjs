import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDoctor } from './doctor.mjs';
import { ensureDistBuilt } from './lib/ensure-dist.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE_SECRET = 'test-secret-not-real';

function rawHttpRequest({ host, port, method = 'GET', reqPath, headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host,
        port,
        method,
        path: reqPath,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.setTimeout(5_000, () => {
      req.destroy(new Error(`Request timeout on ${method} ${reqPath}`));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function readSseEvents(port) {
  return new Promise((resolve, reject) => {
    let seenState = false;
    let seenPing = false;
    let rawStream = '';
    const startMs = Date.now();

    const req = http.get(
      {
        host: '127.0.0.1',
        port,
        path: '/api/stream',
      },
      (res) => {
        if (res.statusCode !== 200) {
          reject(new Error(`Expected SSE 200, got ${res.statusCode}`));
          return;
        }
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          rawStream += chunk;
          if (rawStream.includes(FAKE_SECRET)) {
            req.destroy();
            reject(new Error('Secret leaked in SSE stream'));
            return;
          }
          if (!seenState && rawStream.includes('event: state\n')) {
            seenState = true;
            const elapsedState = Date.now() - startMs;
            if (elapsedState > 2_000) {
              req.destroy();
              reject(new Error(`SSE state arrived too slowly (${elapsedState}ms > 2000ms)`));
              return;
            }
          }
          if (!seenPing && rawStream.includes('event: ping\n')) {
            seenPing = true;
          }
          if (seenState && seenPing) {
            clearTimeout(timer);
            req.destroy();
            resolve({ rawStream });
          }
        });
        res.on('error', (err) => {
          if (!(seenState && seenPing)) reject(err);
        });
      },
    );

    const timer = setTimeout(() => {
      req.destroy();
      reject(
        new Error(
          `Timed out waiting for SSE events (seenState=${seenState}, seenPing=${seenPing})`,
        ),
      );
    }, 20_000);

    req.on('error', (err) => {
      if (!(seenState && seenPing)) {
        clearTimeout(timer);
        reject(err);
      }
    });
  });
}

async function runSmoke({ freshStart = false } = {}) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'olt-smoke-'));
  let child = null;

  try {
    const targetRoot = tempRoot;
    let entryScript = path.join(REPO_ROOT, 'dist', 'index.js');

    if (freshStart) {
      for (const file of ['package.json', 'tsconfig.json']) {
        fs.copyFileSync(path.join(REPO_ROOT, file), path.join(tempRoot, file));
      }
      for (const dir of ['src', 'web', 'scripts']) {
        fs.cpSync(path.join(REPO_ROOT, dir), path.join(tempRoot, dir), { recursive: true });
      }
      const symlinkType = process.platform === 'win32' ? 'junction' : 'dir';
      fs.symlinkSync(
        path.join(REPO_ROOT, 'node_modules'),
        path.join(tempRoot, 'node_modules'),
        symlinkType,
      );
      entryScript = path.join(tempRoot, 'scripts', 'start.mjs');
    } else {
      ensureDistBuilt(REPO_ROOT, { quiet: true });
      fs.copyFileSync(path.join(REPO_ROOT, 'package.json'), path.join(tempRoot, 'package.json'));
      fs.cpSync(path.join(REPO_ROOT, 'web'), path.join(tempRoot, 'web'), { recursive: true });
    }

    fs.writeFileSync(
      path.join(targetRoot, 'config.json'),
      JSON.stringify({ server: { host: '127.0.0.1', port: 0 } }),
    );

    child = spawn(process.execPath, [entryScript], {
      cwd: targetRoot,
      env: {
        ...process.env,
        OSU_CLIENT_SECRET: FAKE_SECRET,
        OLT_KEEPALIVE_MS: '600',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    const port = await new Promise((resolve, reject) => {
      const deadline = setTimeout(() => {
        reject(
          new Error(`Timed out waiting for startup banner. stdout=${stdout} stderr=${stderr}`),
        );
      }, 25_000);

      const onOutput = () => {
        const match = stdout.match(/Dashboard:\s+http:\/\/127\.0\.0\.1:(\d+)\//);
        if (match?.[1]) {
          clearTimeout(deadline);
          resolve(Number(match[1]));
        }
      };

      child.stdout.on('data', onOutput);
      child.once('exit', (code) => {
        clearTimeout(deadline);
        reject(new Error(`Server exited early (${code}). stdout=${stdout} stderr=${stderr}`));
      });
    });

    if (freshStart) {
      assert.equal(fs.existsSync(path.join(targetRoot, 'dist', 'index.js')), true);
    }

    // Core HTTP endpoints & both Streamlabs slot routes
    const routes = [
      '/api/health',
      '/api/urls',
      '/api/state?demo=1',
      '/overlay/tracker?layout=slot&w=462&h=540',
      '/overlay/tracker?layout=slot-compact&w=462&h=256',
    ];
    for (const reqPath of routes) {
      const res = await rawHttpRequest({ host: '127.0.0.1', port, reqPath });
      assert.equal(res.status, 200, `Expected 200 on ${reqPath}, got ${res.status}`);
      assert.equal(res.body.includes(FAKE_SECRET), false, `Secret leaked in ${reqPath}`);
      if (reqPath.startsWith('/overlay/tracker')) {
        assert.equal(
          res.body.includes('overlay-client.js'),
          true,
          `Expected real overlay assets on ${reqPath}`,
        );
      }
    }

    const urlsRes = await rawHttpRequest({ host: '127.0.0.1', port, reqPath: '/api/urls' });
    const urlsJson = JSON.parse(urlsRes.body);
    assert.equal(
      urlsJson.noHandcam,
      `http://127.0.0.1:${port}/overlay/tracker?layout=slot&w=462&h=540`,
    );
    assert.equal(
      urlsJson.handcam,
      `http://127.0.0.1:${port}/overlay/tracker?layout=slot-compact&w=462&h=256`,
    );

    // SSE state (<2s) & named keepalive ping (<20s)
    await readSseEvents(port);

    // Security checks
    const badHost = await rawHttpRequest({
      host: '127.0.0.1',
      port,
      reqPath: '/api/state',
      headers: { Host: 'evil.example:3727' },
    });
    assert.equal(badHost.status, 403, 'Expected 403 on bad Host');

    const badOrigin = await rawHttpRequest({
      host: '127.0.0.1',
      port,
      reqPath: '/api/state',
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(badOrigin.status, 403, 'Expected 403 on foreign Origin');

    const noTokenPost = await rawHttpRequest({
      host: '127.0.0.1',
      port,
      method: 'POST',
      reqPath: '/api/config',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(noTokenPost.status, 403, 'Expected 403 on POST without admin token');

    const dashRes = await rawHttpRequest({ host: '127.0.0.1', port, reqPath: '/' });
    assert.equal(dashRes.status, 200, 'Expected 200 on dashboard HTML');
    assert.equal(
      dashRes.body.includes('dashboard.js'),
      true,
      'Expected real dashboard assets on /',
    );
    const tokenMatch = dashRes.body.match(/meta name="olt-admin-token" content="([^"]+)"/);
    const adminToken = tokenMatch?.[1] ?? '';
    assert.ok(adminToken.length > 0, 'Expected admin token meta tag in dashboard HTML');

    const badContentType = await rawHttpRequest({
      host: '127.0.0.1',
      port,
      method: 'POST',
      reqPath: '/api/config',
      headers: {
        'Content-Type': 'text/plain',
        'X-OLT-Admin-Token': adminToken,
        Origin: `http://127.0.0.1:${port}`,
      },
      body: 'hello',
    });
    assert.equal(badContentType.status, 415, 'Expected 415 on text/plain POST');

    // Doctor must never leak the planted secret
    const doctorDir = fs.mkdtempSync(path.join(os.tmpdir(), 'olt-smoke-doc-'));
    try {
      fs.writeFileSync(
        path.join(doctorDir, 'config.json'),
        JSON.stringify({ server: { host: '127.0.0.1', port } }),
      );
      const docRes = await runDoctor({
        rootDir: doctorDir,
        distSourceRoot: REPO_ROOT,
        env: { OSU_CLIENT_SECRET: FAKE_SECRET },
        offline: true,
      });
      const docOut = docRes.lines.join('\n');
      assert.equal(docRes.exitCode, 0);
      assert.equal(docOut.includes(FAKE_SECRET), false, 'Secret leaked in doctor output');
      assert.match(docOut, /Server: running/);
    } finally {
      fs.rmSync(doctorDir, { recursive: true, force: true });
    }

    assert.equal(stdout.includes(FAKE_SECRET), false, 'Secret leaked in server stdout');
    assert.equal(stderr.includes(FAKE_SECRET), false, 'Secret leaked in server stderr');

    // Clean shutdown
    const exitResult = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Timed out waiting for SIGTERM exit')), 5_000);
      child.once('exit', (code, signal) => {
        clearTimeout(t);
        resolve({ code, signal });
      });
      child.kill('SIGTERM');
    });

    if (process.platform === 'win32') {
      assert.ok(exitResult.code === 0 || exitResult.signal === 'SIGTERM');
    } else {
      assert.equal(exitResult.code, 0);
    }

    console.log(
      `Smoke OK (${freshStart ? 'fresh-start' : 'dist'}): all endpoints, SSE, security & shutdown verified.`,
    );
  } finally {
    if (child && child.exitCode === null) {
      child.kill('SIGKILL');
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

const freshStart = process.argv.includes('--fresh-start');
await runSmoke({ freshStart });
