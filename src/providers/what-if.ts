import type { GameMode, WhatIfPp } from '../core/types.js';

/**
 * What-if PP for a full combo at 95/98/99/100% accuracy, no mods.
 *
 * mania, catch and taiko are ports of the official performance calculators
 * (ppy/osu, MIT; `*PerformanceCalculator.cs`). Validated against real scores' awarded pp:
 *   - mania: exact for given judgements; from displayed accuracy ±~2% (see `maniaCustomAccuracy`)
 *   - catch: exact
 *   - taiko: within ~1–3% (the live API omits rhythm/consistency attributes, which only
 *     matter at low accuracy)
 * osu!standard remains an approximation: its live formula needs attributes the osu! API
 * does not return.
 */
export interface DifficultyAttributes {
  starRating: number;
  maxCombo: number;
  aimDifficulty?: number;
  speedDifficulty?: number;
  flashlightDifficulty?: number;
  sliderFactor?: number;
  /** taiko: share of the map that is single-colour stamina (from the attributes API). */
  monoStaminaFactor?: number;
  overallDifficulty?: number;
  approachRate?: number;
  hitObjectCount?: number;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

/** osu!'s `IBeatmapDifficultyInfo.DifficultyRange`. */
function difficultyRange(difficulty: number, min: number, mid: number, max: number): number {
  if (difficulty > 5) return mid + ((max - mid) * (difficulty - 5)) / 5;
  if (difficulty < 5) return mid + ((mid - min) * (difficulty - 5)) / 5;
  return mid;
}

// ---------------------------------------------------------------- osu!standard (approximate)

function computeOsuStandardPp(attrs: DifficultyAttributes, accuracyPct: number): number {
  const acc = clamp(accuracyPct, 0, 100) / 100;
  const star = Math.max(0.1, attrs.starRating);
  const aim = attrs.aimDifficulty ?? star * 0.48;
  const speed = attrs.speedDifficulty ?? star * 0.48;
  const od = attrs.overallDifficulty ?? 8;
  const ar = attrs.approachRate ?? 9;
  const objects = Math.max(50, attrs.hitObjectCount ?? Math.max(100, attrs.maxCombo));

  const lengthBonus = 0.95 + 0.4 * Math.min(1, objects / 2000);
  const arFactor = ar > 10.33 ? 0.3 * (ar - 10.33) : ar < 8 ? 0.05 * (8 - ar) : 0;
  const arBonus = 1 + Math.min(arFactor, arFactor * (objects / 1000));

  const aimBase = (5 * Math.max(1, aim / 0.0675) - 4) ** 3 / 100000;
  const aimValue = aimBase * lengthBonus * arBonus * (0.5 + acc / 2) * (0.98 + (od * od) / 2500);

  const speedBase = (5 * Math.max(1, speed / 0.0675) - 4) ** 3 / 100000;
  const speedValue = speedBase * lengthBonus * arBonus * (0.5 + acc / 2);

  const accBase = 1.52163 ** od * acc ** 24 * 2.83;
  const accValue = accBase * Math.min(1.15, (objects / 1000) ** 0.3);

  const total = (aimValue ** 1.1 + speedValue ** 1.1 + accValue ** 1.1) ** (1 / 1.1) * 1.14;
  return total;
}

// ---------------------------------------------------------------- osu!mania (official)

/**
 * mania pp uses a "custom accuracy" (Perfect = 320) that runs below the in-game accuracy
 * (Perfect = 305). The in-game number can't be split into judgements exactly, so this maps
 * it with a curve fitted to real lazer plays (custom deficit ≈ 0.779·d + 0.1342·√d, d = 1 − acc),
 * which reproduced awarded pp within ±1.6% in validation. 100% maps to 100%.
 */
export function maniaCustomAccuracy(displayAcc: number): number {
  const deficit = Math.max(0, 1 - clamp(displayAcc, 0, 1));
  return clamp(1 - (0.779 * deficit + 0.1342 * Math.sqrt(deficit)), 0, 1);
}

export function maniaPp(starRating: number, customAccuracy: number, totalHits: number): number {
  return (
    8 *
    Math.max(starRating - 0.15, 0.05) ** 2.2 *
    Math.max(0, 5 * customAccuracy - 4) *
    (1 + 0.1 * Math.min(1, totalHits / 1500))
  );
}

function computeManiaPp(attrs: DifficultyAttributes, accuracyPct: number): number {
  const totalHits = attrs.hitObjectCount ?? attrs.maxCombo;
  return maniaPp(attrs.starRating, maniaCustomAccuracy(accuracyPct / 100), totalHits);
}

// ---------------------------------------------------------------- osu!catch (official)

export function catchPp(params: {
  starRating: number;
  maxCombo: number;
  combo: number;
  approachRate: number;
  accuracy: number;
  misses: number;
  /** Fruits + droplets hit or missed (official `totalComboHits`); equals the map's max combo for a full play. */
  comboHits?: number;
  clockRate?: number;
}): number {
  const { starRating, maxCombo, combo, approachRate, accuracy, misses } = params;
  const clockRate = params.clockRate ?? 1;
  let value = (5 * Math.max(1, starRating / 0.0049) - 4) ** 2 / 100000;

  const comboHits = params.comboHits ?? maxCombo;
  const lengthBonus =
    0.95 +
    0.3 * Math.min(1, comboHits / 2500) +
    (comboHits > 2500 ? Math.log10(comboHits / 2500) * 0.475 : 0);
  value *= lengthBonus;
  value *= 0.97 ** misses;
  if (maxCombo > 0) value *= Math.min(combo ** 0.35 / maxCombo ** 0.35, 1);

  const preempt = difficultyRange(approachRate, 1800, 1200, 450) / clockRate;
  const ar = preempt > 1200 ? -(preempt - 1800) / 120 : -(preempt - 1200) / 150 + 5;
  let arFactor = 1;
  if (ar > 9) arFactor += 0.1 * (ar - 9);
  if (ar > 10) arFactor += 0.1 * (ar - 10);
  else if (ar < 8) arFactor += 0.025 * (8 - ar);
  value *= arFactor;

  return value * clamp(accuracy, 0, 1) ** 5.5;
}

function computeCatchPp(attrs: DifficultyAttributes, accuracyPct: number): number {
  return catchPp({
    starRating: attrs.starRating,
    maxCombo: attrs.maxCombo,
    combo: attrs.maxCombo,
    approachRate: attrs.approachRate ?? 9,
    accuracy: accuracyPct / 100,
    misses: 0,
  });
}

// ---------------------------------------------------------------- osu!taiko (official)

/** Error function (Numerical Recipes erfc approximation, |error| < 1.2e-7). */
function erf(x: number): number {
  const t = 1 / (1 + 0.5 * Math.abs(x));
  const y =
    1 -
    t *
      Math.exp(
        -x * x -
          1.26551223 +
          t *
            (1.00002368 +
              t *
                (0.37409196 +
                  t *
                    (0.09678418 +
                      t *
                        (-0.18628806 +
                          t *
                            (0.27886807 +
                              t *
                                (-1.13520398 +
                                  t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))),
      );
  return x >= 0 ? y : -y;
}

/** Inverse error function (Giles' approximation refined with Newton steps). */
function erfInv(x: number): number {
  if (x <= -1) return Number.NEGATIVE_INFINITY;
  if (x >= 1) return Number.POSITIVE_INFINITY;
  let w = -Math.log((1 - x) * (1 + x));
  let p: number;
  if (w < 5) {
    w -= 2.5;
    p = 2.81022636e-8;
    for (const c of [
      3.43273939e-7, -3.5233877e-6, -4.39150654e-6, 0.00021858087, -0.00125372503, -0.00417768164,
      0.246640727, 1.50140941,
    ]) {
      p = c + p * w;
    }
  } else {
    w = Math.sqrt(w) - 3;
    p = -0.000200214257;
    for (const c of [
      0.000100950558, 0.00134934322, -0.00367342844, 0.00573950773, -0.0076224613, 0.00943887047,
      1.00167406, 2.83297682,
    ]) {
      p = c + p * w;
    }
  }
  let r = p * x;
  for (let i = 0; i < 2; i += 1) {
    r -= (erf(r) - x) / ((2 / Math.sqrt(Math.PI)) * Math.exp(-r * r));
  }
  return r;
}

export function taikoPp(params: {
  starRating: number;
  monoStaminaFactor: number;
  overallDifficulty: number;
  greats: number;
  oks: number;
  misses: number;
  clockRate?: number;
}): number {
  const { starRating, monoStaminaFactor, overallDifficulty, greats, oks, misses } = params;
  const clockRate = params.clockRate ?? 1;
  const totalHits = greats + oks + misses;
  if (greats <= 0 || totalHits <= 0) return 0;

  const greatHitWindow =
    (Math.floor(difficultyRange(overallDifficulty, 50, 35, 20)) - 0.5) / clockRate;
  if (greatHitWindow <= 0) return 0;

  // 99%-confidence upper bound on tap deviation (TaikoPerformanceCalculator.computeDeviationUpperBound)
  const z = 2.32634787404;
  const n = totalHits;
  const p = greats / totalHits;
  const pLower =
    (n * p + (z * z) / 2) / (n + z * z) -
    (z / (n + z * z)) * Math.sqrt(n * p * (1 - p) + (z * z) / 4);
  const unstableRate = (greatHitWindow / (Math.SQRT2 * erfInv(pLower))) * 10;

  // The live attributes API has no consistency factor or rhythm difficulty: use the neutral
  // values (all hits count as difficult; no rhythm penalty, which is ~0 at high accuracy).
  const totalDifficultHits = totalHits;

  const base = 5 * Math.max(1, starRating / 0.11) - 4;
  let difficultyValue = Math.min(base ** 3 / 69052.51, base ** 2.25 / 1250);
  difficultyValue *= 1 + 0.1 * Math.max(0, starRating - 10);
  difficultyValue *= 1 + (0.25 * totalDifficultHits) / (totalDifficultHits + 4000);
  difficultyValue *= (0.97 + (0.03 * totalDifficultHits) / (totalDifficultHits + 1500)) ** misses;
  const monoExponent = 2 + monoStaminaFactor;
  const monoShift = 500 - 100 * (monoStaminaFactor * 3);
  difficultyValue *= erf(monoShift / (Math.SQRT2 * unstableRate)) ** monoExponent;

  let accuracyValue = 470 * 0.9885 ** unstableRate;
  accuracyValue *= 1 + ((50 / unstableRate) ** 2 * starRating ** 2.8) / 600;
  accuracyValue *= 1 + (0.3 * totalDifficultHits) / (totalDifficultHits + 4000);

  return difficultyValue * 1.08 + accuracyValue * 1.1;
}

function computeTaikoPp(attrs: DifficultyAttributes, accuracyPct: number): number {
  // taiko accuracy = (greats + oks/2) / hits; a full combo has no misses.
  const hits = Math.max(1, attrs.maxCombo);
  const acc = clamp(accuracyPct, 0, 100) / 100;
  const greats = Math.round(hits * clamp(2 * acc - 1, 0, 1));
  return taikoPp({
    starRating: attrs.starRating,
    monoStaminaFactor: attrs.monoStaminaFactor ?? 0,
    overallDifficulty: attrs.overallDifficulty ?? 5,
    greats,
    oks: hits - greats,
    misses: 0,
  });
}

// ---------------------------------------------------------------- entry point

export function calculateWhatIfPp(attrs: DifficultyAttributes, mode: GameMode): WhatIfPp {
  const compute = (acc: number): number => {
    switch (mode) {
      case 'mania':
        return computeManiaPp(attrs, acc);
      case 'fruits':
        return computeCatchPp(attrs, acc);
      case 'taiko':
        return computeTaikoPp(attrs, acc);
      default:
        return computeOsuStandardPp(attrs, acc);
    }
  };
  const calc = (acc: number) => {
    const pp = compute(acc);
    return Number.isFinite(pp) ? Math.round(pp) : 0;
  };

  return {
    acc95: calc(95),
    acc98: calc(98),
    acc99: calc(99),
    acc100: calc(100),
    source: 'calc',
  };
}
