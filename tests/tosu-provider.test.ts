import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { WebSocketServer } from 'ws';
import { ConfigStore } from '../src/core/config-store.js';
import { StateStore } from '../src/core/state-store.js';
import { TosuProvider } from '../src/providers/tosu-provider.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olt-tosu-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((r) => setTimeout(r, 15));
  }
}

describe('TosuProvider', () => {
  it('maps tosu v2 payload into live state and reconnects cleanly on Windows/Linux', async () => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => wss.once('listening', () => resolve()));
    const addr = wss.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    const dir = makeTempDir();
    fs.writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({
        tosu: { enabled: true, url: `ws://127.0.0.1:${port}/websocket/v2` },
      }),
    );

    const configStore = new ConfigStore({ rootDir: dir, env: {} });
    const stateStore = new StateStore(configStore.getDisplayConfig(), 'osu');
    const provider = new TosuProvider({
      platform: 'win32',
      reconnectBaseMs: 25,
      reconnectMaxMs: 100,
    });

    let connections = 0;
    wss.on('connection', (socket) => {
      connections += 1;
      socket.send(
        JSON.stringify({
          state: { number: 2, name: 'play' },
          beatmap: {
            time: { live: 45000, lastObject: 90000 },
            stats: { stars: { total: 5.84 } },
          },
          play: {
            accuracy: 98.76,
            combo: { current: 312, max: 540 },
            pp: { current: 144.2, fc: 210.8, maxAchievable: 235.1 },
            hits: { '300': 290, '100': 6, '50': 0, '0': 1 },
            rank: { current: 'A' },
            unstableRate: 78.4,
            mods: { name: 'HDDT' },
          },
        }),
      );
      if (connections === 1) {
        setTimeout(() => socket.close(), 40);
      }
    });

    try {
      await provider.start({
        getConfig: () => configStore.getPublicConfig(),
        stateStore,
      });

      await waitFor(
        () =>
          connections >= 2 &&
          stateStore.getState().live.active &&
          stateStore.getState().capabilities.liveInPlay.available,
      );

      const snap = stateStore.getState();
      assert.equal(snap.live.active, true);
      assert.equal(snap.live.source, 'tosu');
      assert.equal(snap.live.combo, 312);
      assert.equal(snap.live.currentPp, 144);
      assert.equal(snap.live.ppIfFc, 211);
      assert.equal(snap.live.progressPct, 50);
      assert.deepEqual(snap.live.mods, ['HD', 'DT']);
      assert.equal(snap.capabilities.liveInPlay.available, true);
      assert.ok(connections >= 2);
    } finally {
      await provider.stop();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
  });

  it('degrades gracefully on macOS and when tosu server is absent', async () => {
    const dir = makeTempDir();
    fs.writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({
        tosu: { enabled: true, url: 'ws://127.0.0.1:59999/websocket/v2' },
      }),
    );

    const configStore = new ConfigStore({ rootDir: dir, env: {} });
    const stateStore = new StateStore(configStore.getDisplayConfig(), 'osu');

    const macProvider = new TosuProvider({ platform: 'darwin' });
    await macProvider.start({
      getConfig: () => configStore.getPublicConfig(),
      stateStore,
    });
    assert.equal(stateStore.getState().connection.tosuStatus, 'unsupported');
    assert.equal(stateStore.getState().capabilities.liveInPlay.available, false);
    await macProvider.stop();

    const linuxProvider = new TosuProvider({
      platform: 'linux',
      reconnectBaseMs: 5000,
    });
    await linuxProvider.start({
      getConfig: () => configStore.getPublicConfig(),
      stateStore,
    });
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(stateStore.getState().capabilities.liveInPlay.available, false);
    await linuxProvider.stop();
  });

  it('clears live state on disconnect/stop, clears mods on NM, and safely stops while CONNECTING', async () => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => wss.once('listening', () => resolve()));
    const addr = wss.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    const dir = makeTempDir();
    fs.writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({
        tosu: { enabled: true, url: `ws://127.0.0.1:${port}/websocket/v2` },
      }),
    );

    const configStore = new ConfigStore({ rootDir: dir, env: {} });
    const stateStore = new StateStore(configStore.getDisplayConfig(), 'osu');
    stateStore.setCurrentMap({
      beatmapId: 1,
      beatmapSetId: 1,
      title: 'Test',
      artist: 'A',
      mapper: 'M',
      difficulty: 'Diff',
      coverUrl: null,
      mods: ['HD', 'DT'],
      modRate: 1,
      stars: 5.5,
      baseStars: 5.5,
      bpm: 180,
      ar: 9,
      od: 8,
      cs: 4,
      hp: 5,
      lengthSeconds: 100,
      status: 'ranked',
      whatIf: null,
      source: 'api',
    });

    const provider = new TosuProvider({
      platform: 'win32',
      reconnectBaseMs: 5000,
    });

    wss.on('connection', (socket) => {
      socket.send(
        JSON.stringify({
          state: { number: 2, name: 'play' },
          beatmap: { time: { live: 1000, lastObject: 2000 }, stats: { stars: { total: 4.5 } } },
          play: {
            accuracy: 99,
            combo: { current: 100, max: 100 },
            pp: { current: 50, fc: 100 },
            mods: { name: 'HD' },
          },
        }),
      );
      setTimeout(() => {
        // Non-play idle frame must NOT wipe existing currentMap.mods
        socket.send(
          JSON.stringify({
            state: { number: 5, name: 'select-song' },
            play: { mods: { name: '' } },
          }),
        );
      }, 25);
      setTimeout(() => {
        // Active NM frame MUST clear currentMap.mods
        socket.send(
          JSON.stringify({
            state: { number: 2, name: 'play' },
            beatmap: { time: { live: 1000, lastObject: 2000 }, stats: { stars: { total: 4.5 } } },
            play: {
              accuracy: 99,
              combo: { current: 100, max: 100 },
              pp: { current: 50, fc: 100 },
              mods: { name: 'NM' },
            },
          }),
        );
      }, 45);
      setTimeout(() => socket.close(), 75);
    });

    try {
      await provider.start({ getConfig: () => configStore.getPublicConfig(), stateStore });
      await waitFor(() => stateStore.getState().live.active);
      assert.deepEqual(stateStore.getState().currentMap?.mods, ['HD']);
      await waitFor(() => !stateStore.getState().live.active);
      assert.deepEqual(stateStore.getState().currentMap?.mods, ['HD']);
      await waitFor(() => stateStore.getState().live.active);
      assert.deepEqual(stateStore.getState().currentMap?.mods, []);

      // On disconnect, live must clear back to inactive
      await waitFor(() => !stateStore.getState().live.active);
      assert.equal(stateStore.getState().live.combo, null);

      // Stopping while CONNECTING against a closed port must not crash
      const connectAbortProvider = new TosuProvider({ platform: 'linux', reconnectBaseMs: 5000 });
      await connectAbortProvider.start({
        getConfig: () => configStore.getPublicConfig(),
        stateStore,
      });
      await connectAbortProvider.stop();
    } finally {
      await provider.stop();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
  });
});
