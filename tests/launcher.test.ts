import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  autostartCommand,
  buildLaunchAgentPlist,
  buildSystemdUnit,
  buildWindowsStartupVbs,
  getAutostartPaths,
} from '../scripts/autostart.mjs';
import { needsDependencyInstall } from '../scripts/launch.mjs';
import { probeInstance, readServerAddress } from '../scripts/lib/instance.mjs';
import { startCommand } from '../scripts/start.mjs';
import { bootstrap } from '../src/index.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olt-launch-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function getFreePort(): Promise<number> {
  const srv = http.createServer();
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const addr = srv.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  await new Promise<void>((r) => srv.close(() => r()));
  return port;
}

function captureConsole() {
  const lines: string[] = [];
  const origLog = console.log;
  const origErr = console.error;
  console.log = (...args: unknown[]) => lines.push(args.join(' '));
  console.error = (...args: unknown[]) => lines.push(args.join(' '));
  return {
    lines,
    restore: () => {
      console.log = origLog;
      console.error = origErr;
    },
  };
}

describe('instance detection', () => {
  it('reads host/port from config.json with safe defaults', () => {
    const dir = makeTempDir();
    assert.deepEqual(readServerAddress(dir), { host: '127.0.0.1', port: 3727 });
    fs.writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({ server: { host: 'localhost', port: 4000 } }),
    );
    assert.deepEqual(readServerAddress(dir), { host: 'localhost', port: 4000 });
    fs.writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({ server: { host: '0.0.0.0', port: 'x' } }),
    );
    assert.deepEqual(readServerAddress(dir), { host: '127.0.0.1', port: 3727 });
    fs.writeFileSync(path.join(dir, 'config.json'), '{not json');
    assert.deepEqual(readServerAddress(dir), { host: '127.0.0.1', port: 3727 });
  });

  it('second launch reuses a running instance; a foreign process on the port is reported', async () => {
    const port = await getFreePort();
    const appDir = makeTempDir();
    fs.mkdirSync(path.join(appDir, 'lazer', 'logs'), { recursive: true });
    fs.writeFileSync(
      path.join(appDir, 'config.json'),
      JSON.stringify({
        server: { host: '127.0.0.1', port },
        lazer: { logsPath: path.join(appDir, 'lazer', 'logs') },
      }),
    );

    assert.deepEqual(await probeInstance('127.0.0.1', port), { state: 'free' });

    const app = await bootstrap(appDir);
    const cap = captureConsole();
    try {
      const probe = await probeInstance('127.0.0.1', port);
      assert.equal(probe.state, 'running');

      const code = await startCommand([], appDir);
      assert.equal(code, 0);
      assert.ok(cap.lines.some((l) => l.includes('already running')));
    } finally {
      cap.restore();
      await app.shutdown();
    }

    const foreign = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html>someone else</html>');
    });
    await new Promise<void>((r) => foreign.listen(port, '127.0.0.1', r));
    const cap2 = captureConsole();
    try {
      assert.deepEqual(await probeInstance('127.0.0.1', port), { state: 'busy' });
      assert.equal(await startCommand([], appDir), 1);
      assert.ok(cap2.lines.some((l) => l.includes('in use by another program')));
    } finally {
      cap2.restore();
      await new Promise<void>((r) => foreign.close(() => r()));
    }
  });
});

describe('launcher dependency check', () => {
  it('requests an install when modules are missing or package-lock is newer', () => {
    const dir = makeTempDir();
    assert.equal(needsDependencyInstall(dir), true);

    for (const m of ['ws', 'zod', 'typescript']) {
      fs.mkdirSync(path.join(dir, 'node_modules', m), { recursive: true });
      fs.writeFileSync(path.join(dir, 'node_modules', m, 'package.json'), '{}');
    }
    const lock = path.join(dir, 'package-lock.json');
    const installed = path.join(dir, 'node_modules', '.package-lock.json');
    fs.writeFileSync(lock, '{}');
    fs.writeFileSync(installed, '{}');
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(lock, past, past);
    assert.equal(needsDependencyInstall(dir), false);

    fs.utimesSync(installed, past, past);
    fs.utimesSync(lock, new Date(), new Date());
    assert.equal(needsDependencyInstall(dir), true);
  });
});

describe('autostart', () => {
  const opts = {
    nodePath: '/opt/node/v24/bin/node',
    rootDir: '/srv/stream tools/osuLiveTrack & co',
    logPath: '/srv/stream tools/osuLiveTrack & co/data/logs/osulivetrack.log',
  };

  it('builds a LaunchAgent plist with escaped paths and restart-on-crash only', () => {
    const plist = buildLaunchAgentPlist(opts);
    assert.ok(plist.includes('<string>com.vioxniv.osulivetrack</string>'));
    assert.ok(plist.includes('osuLiveTrack &amp; co/scripts/start.mjs</string>'));
    assert.ok(!plist.includes('osuLiveTrack & co'), 'raw & must be escaped');
    assert.match(plist, /<key>SuccessfulExit<\/key>\s*<false\/>/);
    assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/);
  });

  it('builds a systemd unit and a quoting-safe Windows startup script', () => {
    const unit = buildSystemdUnit(opts);
    assert.ok(unit.includes(`ExecStart="${opts.nodePath}" "${opts.rootDir}/scripts/start.mjs"`));
    assert.ok(unit.includes('Restart=on-failure'));

    const tricky = buildSystemdUnit({
      nodePath: '/usr/bin/node',
      rootDir: '/srv/My Stream 100%/osuLiveTrack',
      logPath: '/srv/My Stream 100%/osuLiveTrack/data/logs/autostart.log',
    });
    assert.ok(tricky.includes('WorkingDirectory=/srv/My Stream 100%%/osuLiveTrack\n'));
    assert.ok(
      tricky.includes(
        'ExecStart="/usr/bin/node" "/srv/My Stream 100%%/osuLiveTrack/scripts/start.mjs"',
      ),
    );
    assert.ok(
      tricky.includes('StandardOutput=append:/srv/My Stream 100%%/osuLiveTrack/data/logs/'),
    );

    const vbs = buildWindowsStartupVbs({
      nodePath: 'C:\\Program Files\\nodejs\\node.exe',
      rootDir: 'D:\\Stream\\osuLiveTrack',
      logPath: 'D:\\Stream\\osuLiveTrack\\data\\logs\\osulivetrack.log',
    });
    assert.ok(
      vbs.includes('shell.Run "cmd.exe /d /s /c """"C:\\Program Files\\nodejs\\node.exe""'),
    );
    assert.ok(vbs.includes(', 0, False'), 'runs hidden without waiting');
    assert.ok(vbs.includes('\r\n'));
  });

  it('resolves per-OS registration paths and reports status without touching the system', async () => {
    assert.equal(getAutostartPaths('darwin', '/h').kind, 'launchd');
    assert.equal(
      getAutostartPaths('darwin', '/h').file,
      path.join('/h', 'Library', 'LaunchAgents', 'com.vioxniv.osulivetrack.plist'),
    );
    assert.equal(getAutostartPaths('linux', '/h', {}).kind, 'systemd');
    assert.ok(
      getAutostartPaths('win32', '/h', { APPDATA: 'C:\\AppData' }).file.endsWith(
        'osuLiveTrack.vbs',
      ),
    );

    const home = makeTempDir();
    const root = makeTempDir();
    fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ server: { port: 0 } }));
    const lines: string[] = [];
    const code = await autostartCommand(['status'], {
      rootDir: root,
      homeDir: home,
      platform: 'darwin',
      log: (l: string) => lines.push(l),
    });
    assert.equal(code, 0);
    assert.ok(lines[0]?.includes('not installed'));
    assert.equal(
      await autostartCommand(['bogus'], { rootDir: root, homeDir: home, log: () => {} }),
      1,
    );
  });
});
