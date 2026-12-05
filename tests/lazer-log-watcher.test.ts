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
      dirScanIntervalMs: 0, // rescan every poll so the rotation below is seen immediately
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

  it('does not flicker watching <-> waiting when stale unknown lines keep arriving', async () => {
    const dir = makeTempDir();
    const runtime = path.join(dir, '1795900001.runtime.log');
    fs.writeFileSync(runtime, '2026-11-28 23:00:00 [verbose]: Unrecognized line 1\n');

    const statuses: string[] = [];
    const watcher = new LazerLogWatcher({
      logsDir: dir,
      pollIntervalMs: 0,
      readFromEnd: false,
      staleSignatureMs: 15,
      callbacks: {
        onScreenState: () => {},
        onBeatmapId: () => {},
        onBeatmapFallback: () => {},
        onScoreSubmitted: () => {},
        onStatus: (s) => statuses.push(s),
      },
    });

    watcher.pollNow(true);
    await new Promise((r) => setTimeout(r, 30));
    fs.appendFileSync(runtime, '2026-11-28 23:00:01 [verbose]: Unrecognized line 2\n');
    watcher.pollNow(false);
    fs.appendFileSync(runtime, '2026-11-28 23:00:02 [verbose]: Unrecognized line 3\n');
    watcher.pollNow(false);

    // Must transition watching -> waiting once without oscillating back to watching
    assert.deepEqual(statuses, ['watching', 'waiting']);
    watcher.stop();
  });

  it('caps oversized lines (16 KB) & chunk reads (256 KB), supports CRLF & plain filenames, and recovers missing dirs', () => {
    const dir = makeTempDir();
    const missing = path.join(dir, 'nested-missing');
    const screens: Array<[string, boolean]> = [];
    const beatmapIds: number[] = [];
    const scores: number[] = [];
    const statuses: string[] = [];

    const watcher = new LazerLogWatcher({
      logsDir: missing,
      pollIntervalMs: 0,
      readFromEnd: false,
      callbacks: {
        onScreenState: (s, running) => screens.push([s, running]),
        onBeatmapId: (id) => beatmapIds.push(id),
        onBeatmapFallback: () => {},
        onScoreSubmitted: (id) => scores.push(id),
        onStatus: (s) => statuses.push(s),
      },
    });

    watcher.pollNow(true);
    assert.deepEqual(statuses, ['not-found']);

    // Directory appears later with plain runtime.log / network.log
    fs.mkdirSync(missing, { recursive: true });
    const runtime = path.join(missing, 'runtime.log');
    const network = path.join(missing, 'network.log');

    const giantLine = `2026-11-28 23:00:00 [verbose]: ${'X'.repeat(20 * 1024)}`;
    fs.writeFileSync(
      runtime,
      `${giantLine}\r\n2026-11-28 23:00:01 [verbose]: OsuScreenStack#1(depth:2) entered SoloSongSelect#5\r\n`,
    );

    // Burst > 256 KB into network.log so it spans 2 bounded polls
    const netFiller = `2026-11-28 23:00:02 [verbose]: filler ${'Y'.repeat(120)}\r\n`;
    const fillerCount = Math.ceil((270 * 1024) / Buffer.byteLength(netFiller, 'utf8'));
    const burst =
      netFiller.repeat(fillerCount) +
      '2026-11-28 23:00:03 [verbose]: Request to https://osu.ppy.sh/api/v2/beatmaps/5512345/scores completed\r\n';
    fs.writeFileSync(network, burst);

    // Poll 1: reads first <=256 KB chunk (beatmap ID at tail not yet reached)
    watcher.pollNow(false);
    assert.deepEqual(screens, [['BROWSING', true]]);
    assert.equal(beatmapIds.length, 0);

    // Poll 2: drains remainder and parses tail beatmap ID
    watcher.pollNow(false);
    assert.deepEqual(beatmapIds, [5512345]);

    const counts = watcher.getSignatureCounts();
    assert.equal(counts.screen, 1);
    assert.equal(counts.beatmapId, 1);
    assert.ok(counts.unrecognized > fillerCount);
    assert.equal(counts.unrecognized, watcher.getUnrecognizedCount());

    watcher.stop();
  });

  it('preserves multi-byte UTF-8 characters split across maxChunkBytes boundaries', () => {
    const dir = makeTempDir();
    const runtime = path.join(dir, 'runtime.log');
    const line =
      '2026-11-28 23:00:00 [verbose]: Invalidating working beatmap cache for アーティスト - 曲名 (Mapper) [Insane]\n';
    const rawBytes = Buffer.from(line, 'utf8');
    // Split directly inside the first multi-byte UTF-8 character ('ア', 3 bytes)
    const splitInsideUtf8 = rawBytes.indexOf(Buffer.from('ア', 'utf8')) + 1;
    fs.writeFileSync(runtime, rawBytes);

    const fallbacks: Array<{ artist: string; title: string }> = [];
    const watcher = new LazerLogWatcher({
      logsDir: dir,
      pollIntervalMs: 0,
      readFromEnd: false,
      maxChunkBytes: splitInsideUtf8,
      callbacks: {
        onScreenState: () => {},
        onBeatmapId: () => {},
        onBeatmapFallback: (info) => fallbacks.push({ artist: info.artist, title: info.title }),
        onScoreSubmitted: () => {},
        onStatus: () => {},
      },
    });

    watcher.pollNow(true);
    watcher.pollNow(false);
    watcher.pollNow(false);

    assert.deepEqual(fallbacks, [{ artist: 'アーティスト', title: '曲名' }]);
    watcher.stop();
  });
  it('re-lists the logs folder only every dirScanIntervalMs, tailing the active file in between', () => {
    const dir = makeTempDir();
    fs.writeFileSync(
      path.join(dir, '1000.runtime.log'),
      '2026-11-28 23:00:00 [verbose]: 📺 OsuScreenStack#1(depth:1) entered MainMenu#2\n',
    );
    const screens: string[] = [];
    const watcher = new LazerLogWatcher({
      logsDir: dir,
      pollIntervalMs: 0,
      readFromEnd: false,
      dirScanIntervalMs: 60_000,
      callbacks: {
        onScreenState: (s) => screens.push(s),
        onBeatmapId: () => {},
        onBeatmapFallback: () => {},
        onScoreSubmitted: () => {},
        onStatus: () => {},
      },
    });
    watcher.pollNow(true);
    // Appends to the active file are still read on every poll…
    fs.appendFileSync(
      path.join(dir, '1000.runtime.log'),
      '2026-11-28 23:00:01 [verbose]: 📺 OsuScreenStack#1(depth:2) entered SoloSongSelect#3\n',
    );
    // …while a newer file is not picked up until the next folder scan.
    fs.writeFileSync(
      path.join(dir, '2000.runtime.log'),
      '2026-11-28 23:05:00 [verbose]: 📺 OsuScreenStack#1(depth:3) entered SoloPlayer#4\n',
    );
    watcher.pollNow();
    assert.deepEqual(screens, ['IDLE', 'BROWSING']);

    // If the active file disappears (osu!lazer restarted and cleaned up), rescan at once.
    fs.rmSync(path.join(dir, '1000.runtime.log'));
    watcher.pollNow();
    assert.deepEqual(screens, ['IDLE', 'BROWSING', 'PLAYING']);
  });
});
