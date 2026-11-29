import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { LazerLogWatcher } from '../src/providers/lazer-log-watcher.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olt-logs-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('LazerLogWatcher', () => {
  it('handles missing logs directory cleanly without throwing', () => {
    const missing = path.join(os.tmpdir(), 'olt-does-not-exist-xyz');
    const statuses: string[] = [];

    const watcher = new LazerLogWatcher({
      logsDir: missing,
      pollIntervalMs: 0,
      callbacks: {
        onScreenState: () => {},
        onBeatmapId: () => {},
        onBeatmapFallback: () => {},
        onScoreSubmitted: () => {},
        onStatus: (s) => statuses.push(s),
      },
    });

    watcher.pollNow(true);
    assert.deepEqual(statuses, ['not-found']);
    watcher.stop();
  });

  it('parses screen transitions, beatmap IDs, fallback names, partial lines, and log rotation', () => {
    const dir = makeTempDir();
    const runtime1 = path.join(dir, '1795900000.runtime.log');
    const network1 = path.join(dir, '1795900000.network.log');
    fs.writeFileSync(runtime1, '');
    fs.writeFileSync(network1, '');

    const screens: Array<[string, boolean]> = [];
    const beatmapIds: number[] = [];
    const fallbacks: string[] = [];
    const scores: number[] = [];
    const statuses: string[] = [];

    const watcher = new LazerLogWatcher({
      logsDir: dir,
      pollIntervalMs: 0,
      readFromEnd: false,
      callbacks: {
        onScreenState: (s, running) => screens.push([s, running]),
        onBeatmapId: (id) => beatmapIds.push(id),
        onBeatmapFallback: (info) =>
          fallbacks.push(`${info.artist} - ${info.title} [${info.difficulty}]`),
        onScoreSubmitted: (id) => scores.push(id),
        onStatus: (s) => statuses.push(s),
      },
    });

    watcher.pollNow(true);
    assert.deepEqual(statuses, ['watching']);

    // Write partial line first, then finish it on next poll
    fs.appendFileSync(
      runtime1,
      '2026-11-28 23:18:35 [verbose]: 📺 OsuScreenStack#499(depth:6) entered ',
    );
    watcher.pollNow(false);
    assert.equal(screens.length, 0);

    fs.appendFileSync(
      runtime1,
      'SoloPlayer#302\n' +
        '2026-11-28 23:19:00 [verbose]: Invalidating working beatmap cache for Ardolf - Split EX (Ixcors) [Normal]\n' +
        '2026-11-28 23:20:39 [verbose]: Score submission completed! (token:2168946969 id:7980841257)\n' +
        '2026-11-28 23:20:39 [verbose]: 📺 OsuScreenStack#499(depth:6) suspended SoloPlayer#302 (waiting on SoloResultsScreen#101)\n' +
        '2026-11-28 23:20:40 [verbose]: Unrecognized noisy line that should be counted\n',
    );
    fs.appendFileSync(
      network1,
      '2026-11-28 23:18:35 [verbose]: Request to https://osu.ppy.sh/api/v2/beatmaps/4767840/solo/scores successfully completed!\n',
    );

    watcher.pollNow(false);
    assert.deepEqual(screens, [
      ['PLAYING', true],
      ['RESULTS', true],
    ]);
    assert.deepEqual(fallbacks, ['Ardolf - Split EX [Normal]']);
    assert.deepEqual(scores, [7980841257]);
    assert.deepEqual(beatmapIds, [4767840]);
    assert.equal(watcher.getUnrecognizedCount(), 1);

    // Rotate to newer epoch log file
    const runtime2 = path.join(dir, '1795909999.runtime.log');
    fs.writeFileSync(
      runtime2,
      '2026-11-28 23:30:00 [verbose]: 📺 OsuScreenStack#1(depth:3) entered MainMenu#12\n' +
        '2026-11-28 23:31:00 [verbose]: Host execution state changed to Stopped\n',
    );
    watcher.pollNow(false);
    assert.deepEqual(screens.slice(2), [
      ['IDLE', true],
      ['IDLE', false],
    ]);
    watcher.stop();
  });
});
