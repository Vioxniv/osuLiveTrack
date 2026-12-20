import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  COACH_HARD_STOP_MS,
  COACH_MAX_NEW_TOKENS,
  COACH_THREADS,
  type CoachInferenceInput,
  CoachRunner,
  coachContextOptions,
  coachLlamaLaunchOptions,
  coachPromptOptions,
} from '../src/core/coach-runner.js';
import { getDefaultConfig } from '../src/core/config-store.js';
import { HistoryStore } from '../src/core/history-store.js';
import { StateStore } from '../src/core/state-store.js';
import type { StoredPlay } from '../src/core/types.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olt-coach-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makePlay(
  overrides: Partial<StoredPlay> & Pick<StoredPlay, 'scoreId' | 'title'>,
): StoredPlay {
  return {
    beatmapId: 1,
    difficulty: 'Insane',
    difficultyRating: 5.2,
    approachRate: 9.4,
    aimDifficulty: null,
    speedDifficulty: null,
    grade: 'B',
    passed: false,
    accuracy: 91.2,
    pp: null,
    mods: ['HD'],
    combo: 40,
    hits: {
      count300: 100,
      count100: 10,
      count50: 2,
      countMiss: 4,
      countGeki: 0,
      countKatu: 1,
    },
    playedAt: '2026-12-18T00:00:00.000Z',
    ...overrides,
  };
}

interface Harness {
  runner: CoachRunner;
  history: HistoryStore;
  state: StateStore;
  filePath: string;
  calls: CoachInferenceInput[];
  stop: () => void;
  setClock: (value: number) => void;
}

function createHarness(options: {
  infer?: (input: CoachInferenceInput) => Promise<unknown>;
  loadInference?: (modelPath: string) => Promise<(input: CoachInferenceInput) => Promise<unknown>>;
  hasClientSecret?: boolean;
  mode?: 'live' | 'demo';
  screen?: 'IDLE' | 'BROWSING' | 'PLAYING' | 'RESULTS';
  modelsDir?: string;
  hardStopMs?: number;
  now?: () => number;
}): Harness {
  const dir = makeTempDir();
  const filePath = path.join(dir, 'history.json');
  const history = new HistoryStore({ filePath });
  const config = getDefaultConfig();
  const state = new StateStore(config.overlay, 'osu');
  const profile = state.getState().profile;
  state.patchState({
    mode: options.mode ?? 'live',
    screenState: options.screen ?? 'RESULTS',
    profile: { ...profile, userId: 1001, username: 'player' },
  });

  const calls: CoachInferenceInput[] = [];
  let clock = 1_000_000;
  const runner = new CoachRunner({
    historyStore: history,
    stateStore: state,
    hasClientSecret: () => options.hasClientSecret ?? true,
    modelsDir: options.modelsDir ?? path.join(dir, 'models'),
    now: options.now ?? (() => clock),
    hardStopMs: options.hardStopMs,
    infer: options.infer
      ? async (input) => {
          calls.push(input);
          return options.infer?.(input);
        }
      : undefined,
    loadInference: options.loadInference,
  });
  const stop = runner.start();
  return {
    runner,
    history,
    state,
    filePath,
    calls,
    stop,
    setClock: (value) => {
      clock = value;
    },
  };
}

function storeMaps(history: HistoryStore, titles: string[], extras?: Partial<StoredPlay>): void {
  titles.forEach((title, index) => {
    history.appendStoredPlay({
      userId: 1001,
      mode: 'osu',
      play: makePlay({
        scoreId: String(index + 1),
        title,
        combo: 10 + index,
        accuracy: 90 + index,
        ...extras,
      }),
    });
  });
}

describe('CoachRunner', () => {
  it('writes the stored map title for a valid skill and index, then ignores the same score', async () => {
    const harness = createHarness({
      infer: async () => ({ skill: 'speed', index: 1 }),
    });
    try {
      storeMaps(harness.history, ['Map A', 'Map B', 'Map C']);
      harness.history.setLastSentence(1001, 'osu', 'Practice aim on Old Map.');
      harness.runner.notePostStartScore({ userId: 1001, mode: 'osu', scoreId: '3' });
      harness.runner.markCoachPoll();
      await harness.runner.whenSettled();

      assert.equal(harness.calls.length, 1);
      assert.equal(harness.history.getLastSentence(1001, 'osu'), 'Practice speed on Map B.');
      const reloaded = new HistoryStore({ filePath: harness.filePath });
      assert.equal(reloaded.getLastSentence(1001, 'osu'), 'Practice speed on Map B.');

      harness.runner.notePostStartScore({ userId: 1001, mode: 'osu', scoreId: '3' });
      harness.runner.markCoachPoll();
      harness.state.setScreenState('PLAYING', true);
      harness.state.setScreenState('BROWSING', true);
      await harness.runner.whenSettled();
      assert.equal(harness.calls.length, 1);
      assert.equal(harness.history.getLastSentence(1001, 'osu'), 'Practice speed on Map B.');
    } finally {
      harness.stop();
    }
  });

  it('keeps the previous sentence when the index is out of range', async () => {
    const harness = createHarness({
      infer: async () => ({ skill: 'speed', index: 9 }),
    });
    try {
      storeMaps(harness.history, ['Map A', 'Map B']);
      harness.history.setLastSentence(1001, 'osu', 'Practice aim on Map A.');
      harness.runner.notePostStartScore({ userId: 1001, mode: 'osu', scoreId: '2' });
      harness.runner.markCoachPoll();
      await harness.runner.whenSettled();

      assert.equal(harness.calls.length, 1);
      assert.equal(harness.history.getLastSentence(1001, 'osu'), 'Practice aim on Map A.');

      harness.state.setScreenState('PLAYING', true);
      harness.state.setScreenState('BROWSING', true);
      harness.runner.markCoachPoll();
      await harness.runner.whenSettled();
      assert.equal(harness.calls.length, 1);
      assert.equal(harness.history.getLastSentence(1001, 'osu'), 'Practice aim on Map A.');
    } finally {
      harness.stop();
    }
  });

  it('does not call the stub or change the sentence while the screen is PLAYING', async () => {
    const harness = createHarness({
      screen: 'PLAYING',
      infer: async () => ({ skill: 'aim', index: 0 }),
    });
    try {
      storeMaps(harness.history, ['Map A', 'Map B']);
      harness.history.setLastSentence(1001, 'osu', 'Practice reading on Map A.');
      harness.runner.notePostStartScore({ userId: 1001, mode: 'osu', scoreId: '2' });
      harness.runner.markCoachPoll();
      await harness.runner.whenSettled();

      assert.equal(harness.calls.length, 0);
      assert.equal(harness.history.getLastSentence(1001, 'osu'), 'Practice reading on Map A.');
    } finally {
      harness.stop();
    }
  });

  it('cancels a run when PLAYING starts and offers the same score on the next BROWSING visit', async () => {
    let release: ((value: unknown) => void) | undefined;
    const harness = createHarness({
      infer: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    });
    try {
      storeMaps(harness.history, ['Map A', 'Map B']);
      harness.history.setLastSentence(1001, 'osu', 'Practice accuracy on Map A.');
      harness.runner.notePostStartScore({ userId: 1001, mode: 'osu', scoreId: '2' });
      harness.runner.markCoachPoll();
      await new Promise((resolve) => {
        setImmediate(resolve);
      });
      assert.equal(harness.calls.length, 1);

      harness.state.setScreenState('PLAYING', true);
      release?.({ skill: 'speed', index: 1 });
      await harness.runner.whenSettled();
      assert.equal(harness.history.getLastSentence(1001, 'osu'), 'Practice accuracy on Map A.');

      harness.state.setScreenState('BROWSING', true);
      harness.runner.markCoachPoll();
      await new Promise((resolve) => {
        setImmediate(resolve);
      });
      assert.equal(harness.calls.length, 2);
      release?.({ skill: 'speed', index: 1 });
      await harness.runner.whenSettled();
      assert.equal(harness.history.getLastSentence(1001, 'osu'), 'Practice speed on Map A.');
    } finally {
      harness.stop();
    }
  });

  it('shows a finished result on RESULTS, BROWSING, or IDLE and drops it for a newer score', async () => {
    for (const screen of ['RESULTS', 'BROWSING', 'IDLE'] as const) {
      const harness = createHarness({
        screen,
        infer: async () => ({ skill: 'reading', index: 0 }),
      });
      try {
        storeMaps(harness.history, ['Map A', 'Map B']);
        harness.runner.notePostStartScore({ userId: 1001, mode: 'osu', scoreId: '2' });
        harness.runner.markCoachPoll();
        await harness.runner.whenSettled();
        assert.equal(harness.history.getLastSentence(1001, 'osu'), 'Practice reading on Map B.');
      } finally {
        harness.stop();
      }
    }

    let release: ((value: unknown) => void) | undefined;
    const harness = createHarness({
      infer: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    });
    try {
      storeMaps(harness.history, ['Map A', 'Map B']);
      harness.history.setLastSentence(1001, 'osu', 'Practice aim on Map A.');
      harness.runner.notePostStartScore({ userId: 1001, mode: 'osu', scoreId: '1' });
      harness.runner.markCoachPoll();
      await new Promise((resolve) => {
        setImmediate(resolve);
      });
      assert.equal(harness.calls.length, 1);

      harness.history.appendStoredPlay({
        userId: 1001,
        mode: 'osu',
        play: makePlay({ scoreId: '3', title: 'Map C', combo: 77 }),
      });
      harness.runner.notePostStartScore({ userId: 1001, mode: 'osu', scoreId: '3' });
      release?.({ skill: 'speed', index: 1 });
      await harness.runner.whenSettled();
      assert.equal(harness.calls.length, 1);
      assert.equal(harness.history.getLastSentence(1001, 'osu'), 'Practice aim on Map A.');

      harness.state.setScreenState('PLAYING', true);
      harness.state.setScreenState('BROWSING', true);
      harness.runner.markCoachPoll();
      await new Promise((resolve) => {
        setImmediate(resolve);
      });
      assert.equal(harness.calls.length, 2);
      assert.match(harness.calls[1]?.brief ?? '', /combo: 77/);
      release?.({ skill: 'aim', index: 0 });
      await harness.runner.whenSettled();
      assert.equal(harness.history.getLastSentence(1001, 'osu'), 'Practice aim on Map C.');
    } finally {
      harness.stop();
    }
  });

  it('generates only for the newest of five post-start score ids', async () => {
    const harness = createHarness({
      infer: async () => ({ skill: 'aim', index: 0 }),
    });
    try {
      storeMaps(harness.history, ['Map 1', 'Map 2', 'Map 3', 'Map 4', 'Map 5']);
      for (const scoreId of ['1', '2', '3', '4', '5']) {
        harness.runner.notePostStartScore({ userId: 1001, mode: 'osu', scoreId });
      }
      harness.runner.markCoachPoll();
      await harness.runner.whenSettled();

      assert.equal(harness.calls.length, 1);
      assert.match(harness.calls[0]?.brief ?? '', /combo: 14/);
      assert.doesNotMatch(harness.calls[0]?.brief ?? '', /combo: 10/);
      assert.equal(harness.history.getLastSentence(1001, 'osu'), 'Practice aim on Map 5.');
    } finally {
      harness.stop();
    }
  });

  it('does not call the stub when GET /api/coach was not requested in the last 15 seconds', async () => {
    const harness = createHarness({
      infer: async () => ({ skill: 'aim', index: 0 }),
    });
    try {
      storeMaps(harness.history, ['Map A']);
      harness.runner.notePostStartScore({ userId: 1001, mode: 'osu', scoreId: '1' });
      await harness.runner.whenSettled();
      assert.equal(harness.calls.length, 0);

      harness.runner.markCoachPoll();
      harness.setClock(1_000_000 + 15_001);
      harness.state.setScreenState('PLAYING', true);
      harness.state.setScreenState('BROWSING', true);
      await harness.runner.whenSettled();
      assert.equal(harness.calls.length, 0);

      harness.runner.markCoachPoll();
      await harness.runner.whenSettled();
      assert.equal(harness.calls.length, 1);
    } finally {
      harness.stop();
    }
  });

  it('passes miss count, combo, and absent aim or speed in the factual brief', async () => {
    const harness = createHarness({
      infer: async () => ({ skill: 'accuracy', index: 0 }),
    });
    try {
      harness.history.appendStoredPlay({
        userId: 1001,
        mode: 'osu',
        play: makePlay({
          scoreId: '9',
          title: 'Brief Map',
          difficulty: 'Extra',
          accuracy: 92.25,
          passed: false,
          combo: 88,
          approachRate: 9.7,
          aimDifficulty: 2.5,
          speedDifficulty: null,
          hits: {
            count300: 200,
            count100: 12,
            count50: 3,
            countMiss: 7,
            countGeki: 1,
            countKatu: 2,
          },
        }),
      });
      harness.runner.notePostStartScore({ userId: 1001, mode: 'osu', scoreId: '9' });
      harness.runner.markCoachPoll();
      await harness.runner.whenSettled();

      const brief = harness.calls[0]?.brief ?? '';
      assert.match(brief, /misses: 7/);
      assert.match(brief, /combo: 88/);
      assert.match(brief, /accuracy: 92.25/);
      assert.match(brief, /result: fail/);
      assert.match(brief, /difficulty: Extra/);
      assert.match(brief, /approach rate: 9.7/);
      assert.match(brief, /hits: 300=200 100=12 50=3 geki=1 katu=2/);
      assert.match(brief, /aim: 2.5/);
      assert.match(brief, /speed: absent/);
      assert.equal(harness.calls[0]?.shortlistLength, 1);
    } finally {
      harness.stop();
    }
  });

  it('omits approach rate when it is absent and says aim is absent', async () => {
    const harness = createHarness({
      infer: async () => ({ skill: 'aim', index: 0 }),
    });
    try {
      harness.history.appendStoredPlay({
        userId: 1001,
        mode: 'osu',
        play: makePlay({
          scoreId: '4',
          title: 'No AR',
          approachRate: null,
          aimDifficulty: null,
          speedDifficulty: 3.1,
        }),
      });
      harness.runner.notePostStartScore({ userId: 1001, mode: 'osu', scoreId: '4' });
      harness.runner.markCoachPoll();
      await harness.runner.whenSettled();
      const brief = harness.calls[0]?.brief ?? '';
      assert.doesNotMatch(brief, /approach rate:/);
      assert.match(brief, /aim: absent/);
      assert.match(brief, /speed: 3.1/);
    } finally {
      harness.stop();
    }
  });

  it('keeps the shortlist to five stored maps', async () => {
    const harness = createHarness({
      infer: async () => ({ skill: 'speed', index: 1 }),
    });
    try {
      storeMaps(harness.history, ['Old', 'One', 'Two', 'Three', 'Four', 'Five']);
      harness.runner.notePostStartScore({ userId: 1001, mode: 'osu', scoreId: '6' });
      harness.runner.markCoachPoll();
      await harness.runner.whenSettled();
      assert.equal(harness.calls[0]?.shortlistLength, 5);
      assert.doesNotMatch(harness.calls[0]?.brief ?? '', /0: Old/);
      assert.equal(harness.history.getLastSentence(1001, 'osu'), 'Practice speed on Four.');
    } finally {
      harness.stop();
    }
  });

  it('does not generate for stored plays that were never marked post-start', async () => {
    const harness = createHarness({
      infer: async () => ({ skill: 'aim', index: 0 }),
    });
    try {
      storeMaps(harness.history, ['Seeded Map']);
      harness.runner.markCoachPoll();
      await harness.runner.whenSettled();
      assert.equal(harness.calls.length, 0);
      assert.equal(harness.history.getLastSentence(1001, 'osu'), null);
    } finally {
      harness.stop();
    }
  });

  it('sets status no-model when the weight file is missing and does not throw', async () => {
    const modelsDir = path.join(makeTempDir(), 'models');
    const harness = createHarness({
      modelsDir,
      infer: undefined,
    });
    try {
      storeMaps(harness.history, ['Map A']);
      assert.doesNotThrow(() => {
        harness.state.setScreenState('BROWSING', true);
      });
      harness.runner.notePostStartScore({ userId: 1001, mode: 'osu', scoreId: '1' });
      harness.runner.markCoachPoll();
      await harness.runner.whenSettled();
      assert.equal(harness.runner.getStatus(), 'no-model');
      assert.equal(harness.history.getLastSentence(1001, 'osu'), null);
    } finally {
      harness.stop();
    }
  });

  it('sets status no-model when the model import fails and does not throw', async () => {
    const modelsDir = path.join(makeTempDir(), 'models');
    fs.mkdirSync(modelsDir, { recursive: true });
    fs.writeFileSync(path.join(modelsDir, 'weights.gguf'), '');
    const harness = createHarness({
      modelsDir,
      loadInference: async () => {
        throw new Error('cannot import node-llama-cpp');
      },
    });
    try {
      storeMaps(harness.history, ['Map A']);
      harness.history.setLastSentence(1001, 'osu', 'Practice aim on Map A.');
      assert.doesNotThrow(() => {
        harness.state.setScreenState('IDLE', true);
      });
      harness.runner.notePostStartScore({ userId: 1001, mode: 'osu', scoreId: '1' });
      harness.runner.markCoachPoll();
      await harness.runner.whenSettled();
      assert.equal(harness.runner.getStatus(), 'no-model');
      assert.equal(harness.history.getLastSentence(1001, 'osu'), 'Practice aim on Map A.');
    } finally {
      harness.stop();
    }
  });

  it('does not call the stub or write a sentence in demo mode', async () => {
    const harness = createHarness({
      mode: 'demo',
      infer: async () => ({ skill: 'aim', index: 0 }),
    });
    try {
      storeMaps(harness.history, ['Map A']);
      harness.history.setLastSentence(1001, 'osu', 'Practice aim on Map A.');
      harness.runner.notePostStartScore({ userId: 1001, mode: 'osu', scoreId: '1' });
      harness.runner.markCoachPoll();
      await harness.runner.whenSettled();
      assert.equal(harness.calls.length, 0);
      assert.equal(harness.runner.getStatus(), 'demo');
      assert.equal(harness.history.getLastSentence(1001, 'osu'), 'Practice aim on Map A.');
    } finally {
      harness.stop();
    }
  });

  it('sets status no-credentials and does not call the model when the client secret is missing', async () => {
    const harness = createHarness({
      hasClientSecret: false,
      infer: async () => ({ skill: 'aim', index: 0 }),
    });
    try {
      storeMaps(harness.history, ['Map A']);
      harness.runner.notePostStartScore({ userId: 1001, mode: 'osu', scoreId: '1' });
      harness.runner.markCoachPoll();
      await harness.runner.whenSettled();
      assert.equal(harness.calls.length, 0);
      assert.equal(harness.runner.getStatus(), 'no-credentials');
      assert.equal(harness.history.getLastSentence(1001, 'osu'), null);
    } finally {
      harness.stop();
    }
  });

  it('keeps secrets out of the brief passed to the stub', async () => {
    const harness = createHarness({
      infer: async () => ({ skill: 'aim', index: 0 }),
    });
    try {
      const state = harness.state.getState();
      harness.state.patchState({
        profile: { ...state.profile, username: 'bearer-token-value' },
        connection: { ...state.connection, lastError: 'client-secret-value' },
        currentMap: {
          beatmapId: 1,
          beatmapSetId: 1,
          title: 'admin-token-value',
          artist: 'Artist',
          mapper: 'Mapper',
          difficulty: 'Insane',
          coverUrl: null,
          mods: [],
          modRate: 1,
          stars: null,
          baseStars: null,
          bpm: null,
          ar: null,
          od: null,
          cs: null,
          hp: null,
          lengthSeconds: null,
          status: null,
          whatIf: null,
          source: 'api',
        },
      });
      storeMaps(harness.history, ['Stored Map']);
      harness.runner.notePostStartScore({ userId: 1001, mode: 'osu', scoreId: '1' });
      harness.runner.markCoachPoll();
      await harness.runner.whenSettled();
      const brief = harness.calls[0]?.brief ?? '';
      assert.match(brief, /Stored Map/);
      assert.doesNotMatch(brief, /client-secret-value/);
      assert.doesNotMatch(brief, /bearer-token-value/);
      assert.doesNotMatch(brief, /admin-token-value/);
    } finally {
      harness.stop();
    }
  });

  it('lets overlay subscribers receive a state event during a generation turn', async () => {
    const harness = createHarness({
      infer: async () => {
        await new Promise((resolve) => {
          setImmediate(resolve);
        });
        harness.state.setConnection({ lastError: 'overlay-during-coach' });
        await new Promise((resolve) => {
          setImmediate(resolve);
        });
        return { skill: 'speed', index: 1 };
      },
    });
    try {
      let overlaySaw = false;
      harness.state.subscribe((next) => {
        if (next.connection.lastError === 'overlay-during-coach') overlaySaw = true;
      });
      storeMaps(harness.history, ['Map A', 'Map B']);
      harness.runner.notePostStartScore({ userId: 1001, mode: 'osu', scoreId: '2' });
      harness.runner.markCoachPoll();
      await harness.runner.whenSettled();
      assert.equal(overlaySaw, true);
      assert.equal(harness.history.getLastSentence(1001, 'osu'), 'Practice speed on Map A.');
    } finally {
      harness.stop();
    }
  });

  it('keeps the previous sentence and the pending score after a hard stop', async () => {
    const harness = createHarness({
      hardStopMs: 30,
      infer: () => new Promise(() => undefined),
    });
    try {
      storeMaps(harness.history, ['Map A', 'Map B']);
      harness.history.setLastSentence(1001, 'osu', 'Practice aim on Map A.');
      harness.runner.notePostStartScore({ userId: 1001, mode: 'osu', scoreId: '2' });
      harness.runner.markCoachPoll();
      await harness.runner.whenSettled();
      assert.equal(harness.calls.length, 1);
      assert.equal(harness.history.getLastSentence(1001, 'osu'), 'Practice aim on Map A.');

      harness.state.setScreenState('PLAYING', true);
      harness.state.setScreenState('BROWSING', true);
      harness.runner.markCoachPoll();
      await new Promise((resolve) => {
        setImmediate(resolve);
      });
      assert.equal(harness.calls.length, 2);
      await harness.runner.whenSettled();
      assert.equal(harness.history.getLastSentence(1001, 'osu'), 'Practice aim on Map A.');
    } finally {
      harness.stop();
    }
  });

  it('uses one thread, at most 32 new tokens, and a 10 second hard stop', () => {
    assert.equal(COACH_THREADS, 1);
    assert.equal(COACH_MAX_NEW_TOKENS, 32);
    assert.equal(COACH_HARD_STOP_MS, 10_000);
    assert.deepEqual(coachLlamaLaunchOptions(), { gpu: false, maxThreads: 1 });
    assert.equal(coachContextOptions().threads, 1);
    const options = coachPromptOptions(new AbortController().signal, { kind: 'grammar' });
    assert.equal(options.maxTokens, 32);
    assert.equal(options.budgets.thoughtTokens, 0);
  });
});
