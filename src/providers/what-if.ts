import type { GameMode, WhatIfPp } from '../core/types.js';

export interface DifficultyAttributes {
  starRating: number;
  maxCombo: number;
  aimDifficulty?: number;
  speedDifficulty?: number;
  flashlightDifficulty?: number;
  sliderFactor?: number;
  overallDifficulty?: number;
  approachRate?: number;
  hitObjectCount?: number;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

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
  return Math.round(total);
}

function computeModeGenericPp(
  attrs: DifficultyAttributes,
  accuracyPct: number,
  mode: GameMode,
): number {
  const acc = clamp(accuracyPct, 0, 100) / 100;
  const star = Math.max(0.1, attrs.starRating);
  const modeScale = mode === 'mania' ? 28 : mode === 'taiko' ? 25 : 23;
  const base = star ** 2.3 * modeScale * (0.35 + 0.65 * acc ** 5);
  return Math.round(base);
}

export function calculateWhatIfPp(attrs: DifficultyAttributes, mode: GameMode): WhatIfPp {
  const calc = (acc: number) =>
    mode === 'osu' ? computeOsuStandardPp(attrs, acc) : computeModeGenericPp(attrs, acc, mode);

  return {
    acc95: calc(95),
    acc98: calc(98),
    acc99: calc(99),
    acc100: calc(100),
    source: 'calc',
  };
}
