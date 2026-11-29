import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('leak-scan fail-closed behavior', () => {
  it('exits non-zero when run outside a git repository', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olt-nogit-'));
    tempDirs.push(dir);
    const scriptPath = path.resolve(process.cwd(), 'scripts', 'leak-scan.mjs');

    const res = spawnSync(process.execPath, [scriptPath], {
      cwd: dir,
      encoding: 'utf8',
    });

    assert.notEqual(res.status, 0);
  });
});
