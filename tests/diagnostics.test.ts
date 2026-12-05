import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { diagCommand, readRecords, summarize } from '../scripts/diag.mjs';
import { Diagnostics, normalizeEndpoint } from '../src/core/diagnostics.js';

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olt-diag-'));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('Diagnostics', () => {
  it('normalizes endpoints so no ids or usernames reach the log', () => {
    assert.equal(normalizeEndpoint('/users/SomePlayer/mania'), '/users/:user/mania');
    assert.equal(
      normalizeEndpoint('/users/123/scores/recent?include_fails=1&mode=osu'),
      '/users/:id/scores/recent',
    );
    assert.equal(normalizeEndpoint('/beatmaps/4242/attributes'), '/beatmaps/:id/attributes');
    assert.equal(normalizeEndpoint('/scores/99'), '/scores/:id');
  });

  it('keeps recording across repeated rotations (existing .1 file is replaced)', () => {
    const dir = makeTempDir();
    const file = path.join(dir, 'logs', 'metrics.jsonl');
    const d = new Diagnostics();
    d.start({ filePath: file, intervalSeconds: 3600, maxFileBytes: 1024 });
    for (let i = 0; i < 200; i += 1) d.event('filler', { i, pad: 'x'.repeat(40) });
    d.event('last-one');
    const current = fs.readFileSync(file, 'utf8');
    assert.ok(current.includes('"last-one"'), 'newest event still appended after rotations');
    assert.ok(fs.statSync(file).size <= 1024 + 200, 'current file stays bounded');
    d.stop();
  });

  it('writes interval snapshots and events as JSONL, resets interval counters, and rotates', () => {
    const dir = makeTempDir();
    const file = path.join(dir, 'logs', 'metrics.jsonl');
    const d = new Diagnostics();
    d.start({ filePath: file, intervalSeconds: 3600, maxFileBytes: 4096 });
    d.count('api.requests', 3);
    d.timing('api.latencyMs', 10);
    d.timing('api.latencyMs', 30);
    d.gauge('gameMode', () => 'mania');
    d.event('mode-switch', { from: 'osu', to: 'mania', source: 'lazer' });
    const snap = d.flush();
    assert.equal(snap.counters['api.requests'], 3);
    assert.equal(snap.timings['api.latencyMs']?.count, 2);
    assert.equal(snap.timings['api.latencyMs']?.avgMs, 20);
    assert.equal(snap.gauges.gameMode, 'mania');
    assert.ok(snap.process.rssMB > 0);
    assert.equal(d.flush().counters['api.requests'], undefined, 'interval counters reset');
    assert.equal(d.getTotals()['api.requests'], 3, 'totals persist');

    for (let i = 0; i < 60; i += 1) d.event('filler', { i });
    d.stop();
    assert.ok(
      fs.existsSync(path.join(dir, 'logs', 'metrics.1.jsonl')),
      'rotated past maxFileBytes',
    );

    const records = readRecords(path.join(dir, 'logs'));
    const summary = summarize(records);
    assert.equal(summary.events['mode-switch'], 1);
    assert.equal(summary.totals['api.requests'], 3);
    const text = fs.readFileSync(path.join(dir, 'logs', 'metrics.1.jsonl'), 'utf8');
    assert.equal(text.includes('SomePlayer'), false);
  });

  it('npm run diag prints a report (or a hint when empty)', () => {
    const root = makeTempDir();
    const lines: string[] = [];
    assert.equal(
      diagCommand([], root, (l: string) => lines.push(l)),
      0,
    );
    assert.match(lines[0] ?? '', /No diagnostics yet/);

    const d = new Diagnostics();
    d.start({ filePath: path.join(root, 'data', 'logs', 'metrics.jsonl'), intervalSeconds: 3600 });
    d.count('sse.bytes', 2048);
    d.flush();
    d.stop();
    lines.length = 0;
    diagCommand([], root, (l: string) => lines.push(l));
    assert.match(lines[0] ?? '', /CPU:/);
    assert.match(lines[0] ?? '', /sse\.bytes/);
  });
});
