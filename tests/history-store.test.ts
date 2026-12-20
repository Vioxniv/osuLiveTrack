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

  it('keeps the session at 239 idle minutes and resets it at 240', () => {
    const filePath = makeHistoryPath();
    const store = new HistoryStore({ filePath });
    const start = new Date(2026, 10, 28, 12, 0, 0);
    const play: PlaySummary = {
      scoreId: 9100,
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
      playedAt: start.toISOString(),
      source: 'api',
    };

    store.syncRankHistory({
      userId: 1001,
      mode: 'osu',
      apiRankHistory: [43000],
      currentRank: 42300,
      currentCountryRank: 6500,
      currentPp: 4800,
      days: 7,
      now: start,
      autoResetAfterIdleMinutes: 240,
    });
    store.recordPlay({ userId: 1001, mode: 'osu', play, now: start });

    const kept = store.syncRankHistory({
      userId: 1001,
      mode: 'osu',
      apiRankHistory: [43000, 42100],
      currentRank: 42100,
      currentCountryRank: 6400,
      currentPp: 4818,
      days: 7,
      now: new Date(start.getTime() + 239 * 60_000),
      autoResetAfterIdleMinutes: 240,
    });
    assert.equal(kept.session.bestPlay?.beatmapTitle, 'Map A');
    assert.equal(kept.session.playCount, 1);
    assert.equal(kept.session.startRank, 42300);
    assert.equal(kept.session.rankDelta, 200);

    const reset = store.syncRankHistory({
      userId: 1001,
      mode: 'osu',
      apiRankHistory: [43000, 42050],
      currentRank: 42050,
      currentCountryRank: 6390,
      currentPp: 4820,
      days: 7,
      now: new Date(start.getTime() + 240 * 60_000),
      autoResetAfterIdleMinutes: 240,
    });
    assert.equal(reset.session.bestPlay, null);
    assert.equal(reset.session.playCount, 0);
    assert.equal(reset.session.startRank, 42050);
    assert.equal(reset.session.rankDelta, 0);
  });

  it('keeps a version-1 rank file when play rows are introduced', () => {
    const filePath = makeHistoryPath();
    const startedAt = '2026-12-01T12:00:00.000Z';
    fs.writeFileSync(
      filePath,
      `${JSON.stringify({
        version: 1,
        profiles: {
          '1001:osu': {
            dailyRanks: { '2026-11-30': 1000 },
            session: {
              startedAt,
              lastActivityAt: startedAt,
              startRank: 1000,
              startCountryRank: 50,
              startPp: 4000,
              rankDelta: 0,
              countryRankDelta: 0,
              ppDelta: 0,
              playCount: 2,
              passes: 2,
              fails: 0,
              bestPlay: null,
            },
            seenScoreIds: ['9'],
          },
        },
      })}\n`,
    );

    const store = new HistoryStore({ filePath });
    store.syncRankHistory({
      userId: 1001,
      mode: 'osu',
      apiRankHistory: [1000],
      currentRank: 990,
      currentCountryRank: 50,
      currentPp: 4010,
      days: 7,
      now: new Date('2026-12-01T18:00:00.000Z'),
    });

    const saved = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
      version: number;
      profiles: Record<string, { dailyRanks: Record<string, number>; seenScoreIds: string[]; plays: unknown[] }>;
    };
    assert.equal(saved.version, 1);
    assert.equal(saved.profiles['1001:osu']?.dailyRanks['2026-11-30'], 1000);
    assert.deepEqual(saved.profiles['1001:osu']?.seenScoreIds, ['9']);
    assert.deepEqual(saved.profiles['1001:osu']?.plays, []);
    const sibling = fs.readFileSync(`${filePath}.v1-backup`, 'utf8');
    assert.match(sibling, /"version":1/);
    assert.doesNotMatch(sibling, /"plays"/);
    store.syncRankHistory({
      userId: 1001,
      mode: 'osu',
      apiRankHistory: [1000],
      currentRank: 980,
      currentCountryRank: 50,
      currentPp: 4020,
      days: 7,
      now: new Date('2026-12-01T19:00:00.000Z'),
    });
    assert.equal(fs.readFileSync(`${filePath}.v1-backup`, 'utf8'), sibling);
  });

  it('reloads stored plays beside rank buckets and caps them at 100', () => {
    const filePath = makeHistoryPath();
    const startedAt = '2026-12-01T12:00:00.000Z';
    const plays = Array.from({ length: 2 }, (_, index) => ({
      scoreId: String(index + 1),
      beatmapId: index + 10,
      title: `Map ${index + 1}`,
      difficulty: 'Insane',
      difficultyRating: 5.2,
      approachRate: 9.4,
      aimDifficulty: 2,
      speedDifficulty: 2,
      grade: 'A',
      passed: true,
      accuracy: 95,
      pp: null,
      mods: ['HD'],
      combo: 400,
      hits: { count300: 200, count100: 10, count50: 0, countMiss: 1, countGeki: null, countKatu: null },
      playedAt: startedAt,
    }));
    fs.writeFileSync(
      filePath,
      `${JSON.stringify({
        version: 1,
        profiles: {
          '1001:osu': {
            dailyRanks: { '2026-12-01': 1000 },
            session: {
              startedAt,
              lastActivityAt: startedAt,
              startRank: 1000,
              startCountryRank: null,
              startPp: null,
              rankDelta: 0,
              countryRankDelta: 0,
              ppDelta: 0,
              playCount: 0,
              passes: 0,
              fails: 0,
              bestPlay: null,
            },
            seenScoreIds: [],
            plays,
            lastSentence: 'Practice speed on Map 1.',
          },
        },
      })}\n`,
    );

    const store = new HistoryStore({ filePath });
    store.syncRankHistory({
      userId: 1001,
      mode: 'osu',
      apiRankHistory: [1000],
      currentRank: 1000,
      currentCountryRank: null,
      currentPp: null,
      days: 7,
      now: new Date(startedAt),
    });
    const reloaded = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
      profiles: Record<string, { plays: Array<{ title: string }>; lastSentence: string; dailyRanks: Record<string, number> }>;
    };
    assert.equal(reloaded.profiles['1001:osu']?.plays.length, 2);
    assert.equal(reloaded.profiles['1001:osu']?.plays[0]?.title, 'Map 1');
    assert.equal(reloaded.profiles['1001:osu']?.lastSentence, 'Practice speed on Map 1.');
    assert.equal(reloaded.profiles['1001:osu']?.dailyRanks['2026-12-01'], 1000);

    for (let index = 3; index <= 101; index += 1) {
      store.appendStoredPlay({
        userId: 1001,
        mode: 'osu',
        play: {
          scoreId: String(index),
          beatmapId: index,
          title: `Map ${index}`,
          difficulty: 'Insane',
          difficultyRating: null,
          approachRate: null,
          aimDifficulty: null,
          speedDifficulty: null,
          grade: 'B',
          passed: false,
          accuracy: 80,
          pp: null,
          mods: [],
          combo: 10,
          hits: null,
          playedAt: startedAt,
        },
      });
    }
    const capped = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
      profiles: Record<string, { plays: Array<{ scoreId: string }>; dailyRanks: Record<string, number> }>;
    };
    assert.equal(capped.profiles['1001:osu']?.plays.length, 100);
    assert.equal(capped.profiles['1001:osu']?.plays[0]?.scoreId, '2');
    assert.equal(capped.profiles['1001:osu']?.dailyRanks['2026-12-01'], 1000);
  });

  it('drops a corrupt play list without saving over a file that failed to load', () => {
    const filePath = makeHistoryPath();
    const startedAt = '2026-12-01T12:00:00.000Z';
    const original = `${JSON.stringify({
      version: 1,
      profiles: {
        '1001:osu': {
          dailyRanks: { '2026-12-01': 1000 },
          session: {
            startedAt,
            lastActivityAt: startedAt,
            startRank: 1000,
            startCountryRank: null,
            startPp: null,
            rankDelta: 0,
            countryRankDelta: 0,
            ppDelta: 0,
            playCount: 1,
            passes: 1,
            fails: 0,
            bestPlay: null,
          },
          seenScoreIds: ['4'],
          plays: { not: 'a list' },
        },
      },
    })}\n`;
    fs.writeFileSync(filePath, original);
    const store = new HistoryStore({ filePath });
    store.syncRankHistory({
      userId: 1001,
      mode: 'osu',
      apiRankHistory: [1000],
      currentRank: 900,
      currentCountryRank: null,
      currentPp: null,
      days: 7,
      now: new Date(startedAt),
    });
    const saved = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
      profiles: Record<
        string,
        { plays: unknown[]; dailyRanks: Record<string, number>; seenScoreIds: string[] }
      >;
    };
    assert.deepEqual(saved.profiles['1001:osu']?.plays, []);
    assert.equal(saved.profiles['1001:osu']?.dailyRanks['2026-12-01'], 900);
    assert.deepEqual(saved.profiles['1001:osu']?.seenScoreIds, ['4']);

    const brokenPath = makeHistoryPath();
    fs.writeFileSync(brokenPath, '{');
    const broken = new HistoryStore({ filePath: brokenPath });
    broken.syncRankHistory({
      userId: 1001,
      mode: 'osu',
      apiRankHistory: [50000],
      currentRank: 50000,
      currentCountryRank: null,
      currentPp: null,
      days: 7,
      now: new Date(startedAt),
    });
    assert.equal(fs.readFileSync(brokenPath, 'utf8'), '{');
  });

  it('reset keeps stored plays when the session is cleared', () => {
    const filePath = makeHistoryPath();
    const store = new HistoryStore({ filePath });
    const now = new Date('2026-12-01T12:00:00.000Z');
    store.syncRankHistory({
      userId: 1001,
      mode: 'osu',
      apiRankHistory: [1000],
      currentRank: 1000,
      currentCountryRank: null,
      currentPp: 10,
      days: 7,
      now,
    });
    store.appendStoredPlay({
      userId: 1001,
      mode: 'osu',
      play: {
        scoreId: '55',
        beatmapId: 55,
        title: 'Keep Me',
        difficulty: 'Extra',
        difficultyRating: null,
        approachRate: null,
        aimDifficulty: null,
        speedDifficulty: null,
        grade: 'S',
        passed: true,
        accuracy: 99,
        pp: 10,
        mods: [],
        combo: 100,
        hits: null,
        playedAt: now.toISOString(),
      },
    });
    store.resetSession({
      userId: 1001,
      mode: 'osu',
      currentRank: 900,
      currentCountryRank: null,
      currentPp: 11,
      now,
    });
    const saved = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
      profiles: Record<string, { plays: Array<{ title: string }>; session: { playCount: number } }>;
    };
    assert.equal(saved.profiles['1001:osu']?.plays[0]?.title, 'Keep Me');
    assert.equal(saved.profiles['1001:osu']?.session.playCount, 0);
  });

  it('setLastSentence persists the sentence and idle reset leaves it in place', () => {
    const filePath = makeHistoryPath();
    const store = new HistoryStore({ filePath });
    const start = new Date(2026, 10, 28, 12, 0, 0);
    store.syncRankHistory({
      userId: 1001,
      mode: 'osu',
      apiRankHistory: [43000],
      currentRank: 42300,
      currentCountryRank: 6500,
      currentPp: 4800,
      days: 7,
      now: start,
      autoResetAfterIdleMinutes: 240,
    });
    store.appendStoredPlay({
      userId: 1001,
      mode: 'osu',
      play: {
        scoreId: '77',
        beatmapId: 77,
        title: 'Keep Sentence',
        difficulty: 'Extra',
        difficultyRating: null,
        approachRate: null,
        aimDifficulty: null,
        speedDifficulty: null,
        grade: 'S',
        passed: true,
        accuracy: 99,
        pp: 10,
        mods: [],
        combo: 100,
        hits: null,
        playedAt: start.toISOString(),
      },
    });
    store.setLastSentence(1001, 'osu', 'Practice speed on Keep Sentence.');
    const plays = store.getStoredPlays(1001, 'osu');
    assert.equal(plays[0]?.title, 'Keep Sentence');
    if (plays[0]) plays[0].title = 'mutated';
    assert.equal(store.getStoredPlays(1001, 'osu')[0]?.title, 'Keep Sentence');

    const reset = store.syncRankHistory({
      userId: 1001,
      mode: 'osu',
      apiRankHistory: [43000, 42050],
      currentRank: 42050,
      currentCountryRank: 6390,
      currentPp: 4820,
      days: 7,
      now: new Date(start.getTime() + 240 * 60_000),
      autoResetAfterIdleMinutes: 240,
    });
    assert.equal(reset.session.playCount, 0);
    assert.equal(store.getLastSentence(1001, 'osu'), 'Practice speed on Keep Sentence.');
    assert.equal(store.getStoredPlays(1001, 'osu')[0]?.title, 'Keep Sentence');

    const reloaded = new HistoryStore({ filePath });
    assert.equal(reloaded.getLastSentence(1001, 'osu'), 'Practice speed on Keep Sentence.');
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
