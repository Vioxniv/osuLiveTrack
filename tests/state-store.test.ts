import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { getDefaultConfig } from '../src/core/config-store.js';
import { buildCapabilitiesMatrix, StateStore } from '../src/core/state-store.js';

describe('StateStore', () => {
  it('initializes with schemaVersion 2 and emits updates to subscribers', () => {
    const config = getDefaultConfig();
    const store = new StateStore(config.overlay, 'osu');
    const seenStates: string[] = [];

    const unsub = store.subscribe((next) => {
      seenStates.push(next.screenState);
    });

    store.setScreenState('BROWSING', true);
    store.setScreenState('PLAYING', true);
    store.setScreenState('PLAYING', true); // no-op duplicate should not emit
    store.setScreenState('RESULTS', true);
    unsub();
    store.setScreenState('IDLE', false);

    assert.equal(store.getState().schemaVersion, 2);
    assert.deepEqual(seenStates, ['BROWSING', 'PLAYING', 'RESULTS']);
  });

  it('builds OS capability matrix accurately for macOS vs Windows', () => {
    const mac = buildCapabilitiesMatrix({
      platform: 'darwin',
      tosuEnabled: true,
      tosuConnected: true,
    });
    assert.equal(mac.baselineLogsApi.available, true);
    assert.equal(mac.whatIfPp.available, true);
    assert.equal(mac.liveInPlay.available, false);
    assert.equal(
      mac.liveInPlay.reason,
      'live in-play: unavailable on macOS (what-if shown instead)',
    );

    const win = buildCapabilitiesMatrix({
      platform: 'win32',
      tosuEnabled: true,
      tosuConnected: true,
    });
    assert.equal(win.liveInPlay.available, true);
    assert.equal(win.liveInPlay.provider, 'tosu');
  });
});
