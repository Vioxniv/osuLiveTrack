import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { ConfigStore } from '../src/core/config-store.js';
import { StateStore } from '../src/core/state-store.js';
import { DemoProvider } from '../src/providers/demo-provider.js';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('DemoProvider', () => {
  it('runs deterministic browsing -> playing -> results loop without network or credentials', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olt-demo-'));
    tempDirs.push(dir);
    const configStore = new ConfigStore({ rootDir: dir, env: {} });
    const stateStore = new StateStore(configStore.getDisplayConfig(), 'osu');
    const demo = new DemoProvider({ tickMs: 0 });

    await demo.start({
      getConfig: () => configStore.getPublicConfig(),
      stateStore,
    });

    assert.equal(stateStore.getState().mode, 'demo');
    assert.equal(stateStore.getState().screenState, 'BROWSING');
    assert.equal(stateStore.getState().rankHistory.bars.length, 7);

    // Advance into PLAYING
    demo.step();
    demo.step();
    const playing = stateStore.getState();
    assert.equal(playing.screenState, 'PLAYING');
    assert.equal(playing.live.active, true);
    assert.ok((playing.live.combo ?? 0) > 0);
    assert.ok((playing.live.currentPp ?? 0) > 0);

    // Advance into RESULTS (tick 11)
    for (let i = 0; i < 9; i += 1) {
      demo.step();
    }
    const results = stateStore.getState();
    assert.equal(results.screenState, 'RESULTS');
    assert.equal(results.live.active, false);
    assert.equal(results.session.playCount, 7);

    await demo.stop();
  });
});
