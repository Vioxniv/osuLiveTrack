import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  computeInvertedHeights,
  formatLocalDateKey,
  HistoryStore,
} from '../src/core/history-store.js';
import type { PlaySummary } from '../src/core/types.js';

const tempDirs: string[] = [];

function makeHistoryPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olt-history-'));
  tempDirs.push(dir);
  return path.join(dir, 'history.json');
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('HistoryStore', () => {
  it('computes inverted heights and handles flat history without NaN', () => {
    assert.deepEqual(computeInvertedHeights([]), []);
    assert.deepEqual(computeInvertedHeights([42000, 42000, 42000]), [60, 60, 60]);

    const heights = computeInvertedHeights([45000, 43000, 41000]);
    assert.equal(heights[0], 28);
    assert.equal(heights[1], 64);
    assert.equal(heights[2], 100);
  });

  it('seeds from API rank_history using local calendar days and updates today live', () => {
    const filePath = makeHistoryPath();
    const store = new HistoryStore({ filePath });
    const now = new Date(2026, 10, 28, 22, 30, 0); // 2026-11-28 22:30 local

    const result = store.syncRankHistory({
      userId: 1001,
      mode: 'osu',
      apiRankHistory: [43500, 43400, 43200, 43100, 42900, 42600, 42400],
      currentRank: 42180,
      currentCountryRank: 6400,
      currentPp: 4812.5,
      days: 7,
      now,
    });

    assert.equal(result.bars.length, 7);
    assert.equal(result.bars[6]?.date, formatLocalDateKey(now));
    assert.equal(result.bars[6]?.label, 'Today');
    assert.equal(result.bars[6]?.rank, 42180);
    assert.equal(result.delta, 43500 - 42180);
    assert.equal(result.bars[0]?.heightPct, 28);
    assert.equal(result.bars[6]?.heightPct, 100);
  });

  it('deduplicates plays by scoreId across reloads and tracks passes/fails/bestPlay', () => {
    const filePath = makeHistoryPath();
    const store = new HistoryStore({ filePath });
    const now = new Date(2026, 10, 28, 19, 0, 0);

    store.syncRankHistory({
      userId: 1001,
      mode: 'osu',
      apiRankHistory: [42500, 42400],
      currentRank: 42300,
      currentCountryRank: 6500,
      currentPp: 4800,
      days: 7,
      now,
    });

    const play1: PlaySummary = {
      scoreId: 9001,
      beatmapTitle: 'Map A',
      difficulty: 'Insane',
      grade: 'S',
      passed: true,
      accuracy: 98.5,
      pp: 180.2,
      ppIfFc: 180.2,
      score: 950000,
      combo: 500,
      maxCombo: 500,
      mods: ['HD'],
      hits: null,
      isPersonalBest: true,
      playedAt: now.toISOString(),
      source: 'api',
    };

    const failPlay: PlaySummary = {
      ...play1,
      scoreId: 9002,
      beatmapTitle: 'Map B',
      grade: 'F',
      passed: false,
      pp: null,
      accuracy: 91.2,
    };

    store.recordPlay({ userId: 1001, mode: 'osu', play: play1, now });
    store.recordPlay({ userId: 1001, mode: 'osu', play: play1, now });
    const session = store.recordPlay({ userId: 1001, mode: 'osu', play: failPlay, now });

    assert.equal(session.playCount, 2);
    assert.equal(session.passes, 1);
    assert.equal(session.fails, 1);
    assert.equal(session.bestPlay?.beatmapTitle, 'Map A');

    // Reload from disk to verify persistence
    const reloaded = new HistoryStore({ filePath });
    const sessionAfterReload = reloaded.recordPlay({
      userId: 1001,
      mode: 'osu',
      play: play1,
      now,
    });
    assert.equal(sessionAfterReload.playCount, 2);

    const reset = reloaded.resetSession({
      userId: 1001,
      mode: 'osu',
      currentRank: 42200,
      currentCountryRank: 6450,
      currentPp: 4815,
      now,
    });
    assert.equal(reset.playCount, 0);
    assert.equal(reset.startRank, 42200);
  });

  it('bootstrap(rootDir) writes HistoryStore under rootDir/data/history.json rather than cwd', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olt-boot-'));
    tempDirs.push(dir);
    fs.writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({ server: { host: '127.0.0.1', port: 0 } }),
    );
    const { bootstrap } = await import('../src/index.js');
    const app = await bootstrap(dir);
    try {
      app.historyStore.syncRankHistory({
        userId: 55,
        mode: 'osu',
        apiRankHistory: [1000, 990],
        currentRank: 980,
        currentCountryRank: 100,
        currentPp: 5000,
        days: 7,
      });
      assert.equal(fs.existsSync(path.join(dir, 'data', 'history.json')), true);
    } finally {
      await app.shutdown();
    }
  });
});
