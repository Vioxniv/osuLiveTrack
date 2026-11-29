import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { calculateWhatIfPp } from '../src/providers/what-if.js';

describe('calculateWhatIfPp', () => {
  it('computes monotonically increasing what-if PP from 95% to 100%', () => {
    const result = calculateWhatIfPp(
      {
        starRating: 5.5,
        maxCombo: 650,
        aimDifficulty: 2.75,
        speedDifficulty: 2.6,
        overallDifficulty: 8.5,
        approachRate: 9.2,
        hitObjectCount: 450,
      },
      'osu',
    );

    assert.equal(result.source, 'calc');
    assert.ok(result.acc95 > 0);
    assert.ok(result.acc98 >= result.acc95);
    assert.ok(result.acc99 >= result.acc98);
    assert.ok(result.acc100 >= result.acc99);
  });

  it('supports non-standard modes without returning NaN', () => {
    for (const mode of ['taiko', 'fruits', 'mania'] as const) {
      const res = calculateWhatIfPp({ starRating: 4.5, maxCombo: 400 }, mode);
      assert.ok(Number.isFinite(res.acc98) && res.acc98 > 0);
    }
  });
});
