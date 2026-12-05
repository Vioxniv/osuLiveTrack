import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  calculateWhatIfPp,
  catchPp,
  maniaCustomAccuracy,
  maniaPp,
  taikoPp,
} from '../src/providers/what-if.js';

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

// Golden values: real scores whose pp osu! awarded is known (inputs = API attributes + judgements).
describe('official-formula ports match awarded pp', () => {
  it('mania: exact from judgements', () => {
    const judgements = { perfect: 1276, great: 563, good: 72, ok: 7, meh: 1, miss: 1 };
    const total = Object.values(judgements).reduce((a, b) => a + b, 0);
    const customAcc =
      (judgements.perfect * 320 +
        judgements.great * 300 +
        judgements.good * 200 +
        judgements.ok * 100 +
        judgements.meh * 50) /
      (total * 320);
    assert.ok(Math.abs(maniaPp(3.2429399490356445, customAcc, total) - 86.5954) < 0.01);
  });

  it('mania: displayed accuracy maps to custom accuracy sensibly', () => {
    assert.equal(maniaCustomAccuracy(1), 1);
    assert.ok(maniaCustomAccuracy(0.98) < 0.98, 'custom accuracy runs below displayed');
    assert.ok(Math.abs(maniaCustomAccuracy(0.9789) - 0.9641) < 0.004);
  });

  it('catch: exact', () => {
    const pp = catchPp({
      starRating: 1.3315199613571167,
      maxCombo: 308,
      combo: 113,
      approachRate: 5,
      accuracy: (298 + 4 + 291) / (298 + 4 + 291 + 6 + 9),
      misses: 6,
    });
    assert.ok(Math.abs(pp - 9.9526) < 0.01, `got ${pp}`);
  });

  it('taiko: within 1%', () => {
    const pp = taikoPp({
      starRating: 1.347409963607788,
      monoStaminaFactor: 1.2392900039515098e-8,
      overallDifficulty: 4,
      greats: 159,
      oks: 15,
      misses: 1,
    });
    assert.ok(Math.abs(pp - 27.2583) / 27.2583 < 0.01, `got ${pp}`);
  });

  it('mania what-if is in the right range (not the old ~4x overestimate)', () => {
    const w = calculateWhatIfPp(
      { starRating: 3.24, maxCombo: 2000, hitObjectCount: 1752 },
      'mania',
    );
    assert.ok(w.acc100 > 90 && w.acc100 < 110, `SS ${w.acc100}`);
    assert.ok(w.acc95 < w.acc98 && w.acc98 < w.acc99 && w.acc99 < w.acc100);
  });
});
