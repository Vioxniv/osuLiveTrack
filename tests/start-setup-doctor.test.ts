import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { runDoctor } from '../scripts/doctor.mjs';
import { runSetup } from '../scripts/setup.mjs';
import { bootstrap } from '../src/index.ts';
import { buildOverlayUrls } from '../src/server/http-server.ts';

const REPO_ROOT = path.resolve(process.cwd());

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createBufferWritable() {
  let buf = '';
  const stream = new PassThrough();
  stream.on('data', (chunk) => {
    buf += chunk.toString('utf8');
  });
  return {
    stream,
    read: () => buf,
  };
}

test('GET /api/urls returns dashboard and preset Streamlabs URLs', async () => {
  const dir = makeTempDir('olt-urls-');
  try {
    fs.writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({ server: { host: '127.0.0.1', port: 0 } }),
    );
    const app = await bootstrap(dir);
    try {
      const res = await fetch(`http://127.0.0.1:${app.server.port}/api/urls`);
      assert.equal(res.status, 200);
      const urls = (await res.json()) as Record<string, string>;
      assert.equal(urls.dashboard, `http://127.0.0.1:${app.server.port}/`);
      assert.equal(
        urls.noHandcam,
        `http://127.0.0.1:${app.server.port}/overlay/tracker?layout=slot&w=462&h=540`,
      );
      assert.equal(
        urls.handcam,
        `http://127.0.0.1:${app.server.port}/overlay/tracker?layout=slot-compact&w=462&h=256`,
      );
      assert.ok(urls.wide.includes('layout=wide'));
      assert.ok(urls.compact.includes('layout=compact'));
      assert.ok(urls.minimal.includes('layout=minimal'));
      assert.equal(buildOverlayUrls('::1', 3721).dashboard, 'http://[::1]:3721/');
      assert.equal(
        buildOverlayUrls('::1', 3721).noHandcam,
        'http://[::1]:3721/overlay/tracker?layout=slot&w=462&h=540',
      );
    } finally {
      await app.shutdown();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runSetup rejects non-TTY without prompt injection and creates no files', async () => {
  const dir = makeTempDir('olt-setup-nontty-');
  try {
    const out = createBufferWritable();
    const err = createBufferWritable();
    const code = await runSetup({
      rootDir: dir,
      distSourceRoot: REPO_ROOT,
      isTTY: false,
      output: out.stream,
      errorOutput: err.stream,
    });
    assert.equal(code, 1);
    assert.match(err.read(), /interactive terminal/i);
    assert.equal(fs.existsSync(path.join(dir, 'config.json')), false);
    assert.equal(fs.existsSync(path.join(dir, 'config.local.json')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runSetup interactive flow writes config.local.json (0600) and never prints secret', async () => {
  const dir = makeTempDir('olt-setup-tty-');
  try {
    const answers = ['Vioxniv', 'osu', '99999', 'auto', '1', 'y'];
    let idx = 0;
    const out = createBufferWritable();
    const err = createBufferWritable();
    let apiCalls = 0;

    const code = await runSetup({
      rootDir: dir,
      distSourceRoot: REPO_ROOT,
      env: {},
      homeDir: dir,
      isTTY: true,
      output: out.stream,
      errorOutput: err.stream,
      promptFn: async () => answers[idx++] ?? '',
      secretPromptFn: async () => 'test-secret-not-real',
      fetchImpl: async (url: string) => {
        apiCalls += 1;
        if (url.includes('/oauth/token')) {
          return new Response(JSON.stringify({ access_token: 'fake-token' }), { status: 200 });
        }
        return new Response(JSON.stringify({ username: 'Vioxniv' }), { status: 200 });
      },
    });

    assert.equal(code, 0);
    assert.equal(apiCalls, 2);

    const outputText = out.read() + err.read();
    assert.equal(outputText.includes('test-secret-not-real'), false);
    assert.match(outputText, /PASS/i);

    const cfgRaw = fs.readFileSync(path.join(dir, 'config.json'), 'utf8');
    assert.equal(cfgRaw.includes('test-secret-not-real'), false);

    const secretPath = path.join(dir, 'config.local.json');
    assert.equal(fs.existsSync(secretPath), true);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(secretPath).mode & 0o777, 0o600);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runDoctor is read-only, redacts paths & secrets by default, and probes live server', async () => {
  const dir = makeTempDir('olt-doctor-');
  const fakeHome = path.join(dir, 'fake-home-user');
  const logsDir = path.join(fakeHome, 'osu-lazer', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  fs.writeFileSync(
    path.join(logsDir, 'runtime.log'),
    [
      '2026-11-28 19:00:00 [verbose]: OsuScreenStack#1(MainMenu#1) entered SoloSongSelect#1',
      '2026-11-28 19:01:00 [verbose]: Score submission completed! (token:111 id:222)',
    ].join('\n'),
  );
  fs.writeFileSync(
    path.join(logsDir, 'network.log'),
    '2026-11-28 19:00:10 [verbose]: Requesting https://osu.ppy.sh/api/v2/beatmaps/4123456/solo/scores\n',
  );

  try {
    // 1. Read-only check when no config.json exists yet
    const emptyRes = await runDoctor({
      rootDir: path.join(dir, 'empty-app'),
      distSourceRoot: REPO_ROOT,
      env: {},
      homeDir: fakeHome,
      offline: true,
    });
    assert.equal(emptyRes.exitCode, 0);
    assert.equal(fs.existsSync(path.join(dir, 'empty-app', 'config.json')), false);

    // 2. Configured check with live server + secret + log parsing
    const appDir = path.join(dir, 'app');
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(
      path.join(appDir, 'config.json'),
      JSON.stringify({
        osu: { username: 'Vioxniv', mode: 'osu', clientId: '12345' },
        lazer: { logsPath: logsDir },
        server: { host: '127.0.0.1', port: 0 },
      }),
    );

    const running = await bootstrap(appDir);
    try {
      // Rewrite config port to active ephemeral port for probe test without mutating files in runDoctor
      fs.writeFileSync(
        path.join(appDir, 'config.json'),
        JSON.stringify({
          osu: { username: 'Vioxniv', mode: 'osu', clientId: '12345' },
          lazer: { logsPath: logsDir },
          server: { host: '127.0.0.1', port: running.server.port },
        }),
      );

      const redacted = await runDoctor({
        rootDir: appDir,
        distSourceRoot: REPO_ROOT,
        env: { OSU_CLIENT_SECRET: 'test-secret-not-real' },
        homeDir: fakeHome,
        offline: true,
      });
      const redactedOut = redacted.lines.join('\n');
      assert.equal(redacted.exitCode, 0);
      assert.equal(redactedOut.includes('test-secret-not-real'), false);
      assert.equal(redactedOut.includes('fake-home-user'), false);
      assert.match(redactedOut, /~\/osu-lazer\/logs/);
      assert.match(redactedOut, /screen=1, beatmapId=1, beatmapFallback=0, scoreSubmitted=1/);
      assert.match(redactedOut, /Server: running at http:\/\/127\.0\.0\.1:/);

      const verboseRes = await runDoctor({
        rootDir: appDir,
        distSourceRoot: REPO_ROOT,
        env: { OSU_CLIENT_SECRET: 'test-secret-not-real' },
        homeDir: fakeHome,
        verbose: true,
        offline: true,
      });
      assert.equal(verboseRes.lines.join('\n').includes('fake-home-user'), true);
      assert.equal(verboseRes.lines.join('\n').includes('test-secret-not-real'), false);
    } finally {
      await running.shutdown();
    }

    // 3. Alternate secret file .secrets/osu.json detection (and never leaks secret)
    const altDir = path.join(dir, 'alt-secret');
    fs.mkdirSync(path.join(altDir, '.secrets'), { recursive: true });
    fs.writeFileSync(
      path.join(altDir, 'config.json'),
      JSON.stringify({ osu: { username: 'Vioxniv', mode: 'osu', clientId: '12345' } }),
    );
    fs.writeFileSync(
      path.join(altDir, '.secrets', 'osu.json'),
      JSON.stringify({ clientSecret: 'test-secret-not-real' }),
      { mode: 0o600 },
    );
    const altRes = await runDoctor({
      rootDir: altDir,
      distSourceRoot: REPO_ROOT,
      env: {},
      homeDir: fakeHome,
      offline: true,
    });
    const altOut = altRes.lines.join('\n');
    assert.match(altOut, /secret=\.secrets\/osu\.json/);
    assert.equal(altOut.includes('test-secret-not-real'), false);

    // 4. Invalid config produces non-zero exit code
    const badDir = path.join(dir, 'bad');
    fs.mkdirSync(badDir, { recursive: true });
    fs.writeFileSync(path.join(badDir, 'config.json'), '{not-valid-json');
    const badRes = await runDoctor({
      rootDir: badDir,
      distSourceRoot: REPO_ROOT,
      env: {},
      homeDir: fakeHome,
      offline: true,
    });
    assert.equal(badRes.exitCode, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('scripts/start.mjs auto-builds dist/ from clean state, prints clean banner, and exits 0 cleanly', async () => {
  const dir = makeTempDir('olt-start-');
  try {
    for (const item of ['package.json', 'tsconfig.json']) {
      fs.copyFileSync(path.join(REPO_ROOT, item), path.join(dir, item));
    }
    for (const folder of ['src', 'web', 'scripts']) {
      fs.cpSync(path.join(REPO_ROOT, folder), path.join(dir, folder), { recursive: true });
    }
    const symlinkType = process.platform === 'win32' ? 'junction' : 'dir';
    fs.symlinkSync(
      path.join(REPO_ROOT, 'node_modules'),
      path.join(dir, 'node_modules'),
      symlinkType,
    );

    fs.writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({ server: { host: '127.0.0.1', port: 0 } }),
    );

    const child = spawn(process.execPath, [path.join(dir, 'scripts', 'start.mjs')], {
      cwd: dir,
      env: { ...process.env, OSU_CLIENT_SECRET: 'test-secret-not-real' },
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

    const urlMatch = await new Promise<RegExpMatchArray>((resolve, reject) => {
      const timeout = setTimeout(() => {
        child.kill('SIGKILL');
        reject(
          new Error(`Timed out waiting for startup banner. stdout=${stdout} stderr=${stderr}`),
        );
      }, 20_000);

      const check = () => {
        const match = stdout.match(/Dashboard:\s+(http:\/\/127\.0\.0\.1:\d+\/)/);
        if (match) {
          clearTimeout(timeout);
          resolve(match);
        }
      };
      child.stdout.on('data', check);
      child.once('exit', (code) => {
        clearTimeout(timeout);
        reject(new Error(`Exited prematurely with ${code}. stdout=${stdout} stderr=${stderr}`));
      });
    });

    assert.equal(fs.existsSync(path.join(dir, 'dist', 'index.js')), true);
    assert.equal(stdout.includes('test-secret-not-real'), false);
    assert.equal(stdout.includes('/Users/'), false);
    assert.match(stdout, /No handcam \(462x540\):/);
    assert.match(stdout, /Handcam \(462x256\):/);

    const baseUrl = urlMatch[1];
    const healthRes = await fetch(`${baseUrl}api/health`);
    assert.equal(healthRes.status, 200);
    const urlsRes = await fetch(`${baseUrl}api/urls`);
    assert.equal(urlsRes.status, 200);

    const exitResult = await new Promise<{ code: number | null; signal: string | null }>(
      (resolve, reject) => {
        const t = setTimeout(() => reject(new Error('Timed out waiting for exit')), 5_000);
        child.once('exit', (code, signal) => {
          clearTimeout(t);
          resolve({ code, signal });
        });
        child.kill(process.platform === 'win32' ? 'SIGTERM' : 'SIGINT');
      },
    );

    if (process.platform === 'win32') {
      assert.ok(exitResult.code === 0 || exitResult.signal === 'SIGTERM');
    } else {
      assert.equal(exitResult.code, 0);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
