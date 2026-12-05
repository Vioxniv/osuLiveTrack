import fs from 'node:fs';
import path from 'node:path';
import { type GameMode, isGameMode } from '../core/types.js';

/**
 * osu!lazer persists the selected ruleset to `<data dir>/game.ini` as `Ruleset = <shortName>`
 * shortly after it changes (osu-framework saves config in the background on every change).
 * Its logs never mention ruleset switches, so this file is the cheapest reliable signal.
 */
const RULESET_LINE_RE = /^\s*Ruleset\s*=\s*([A-Za-z0-9_.-]+)\s*$/m;

/** osu! API v2 `ruleset_id` → ruleset short name. */
const RULESET_IDS: Record<number, GameMode> = { 0: 'osu', 1: 'taiko', 2: 'fruits', 3: 'mania' };

export function parseLazerRuleset(iniText: string): GameMode | null {
  const match = RULESET_LINE_RE.exec(iniText);
  const value = match?.[1]?.toLowerCase();
  // Custom (third-party) rulesets have no osu! API ranking, so they are ignored.
  return isGameMode(value) ? value : null;
}

export function rulesetIdToMode(id: unknown): GameMode | null {
  return typeof id === 'number' ? (RULESET_IDS[id] ?? null) : null;
}

export function readLazerRuleset(gameIniPath: string): GameMode | null {
  try {
    return parseLazerRuleset(fs.readFileSync(gameIniPath, 'utf8'));
  } catch {
    return null;
  }
}

export interface RulesetWatcherOptions {
  /** osu!lazer data directory (the folder containing `game.ini` and `logs/`). */
  dataDir: string;
  onRuleset: (mode: GameMode) => void;
  pollIntervalMs?: number;
}

/** Polls `game.ini` (a cheap `stat` per tick) and reports ruleset changes. */
export class RulesetWatcher {
  readonly gameIniPath: string;
  private readonly onRuleset: (mode: GameMode) => void;
  private readonly pollIntervalMs: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastSignature = '';
  private lastMode: GameMode | null = null;

  constructor(options: RulesetWatcherOptions) {
    this.gameIniPath = path.join(options.dataDir, 'game.ini');
    this.onRuleset = options.onRuleset;
    this.pollIntervalMs = options.pollIntervalMs ?? 1000;
  }

  /** Last ruleset read from game.ini, or null if unknown. */
  getCurrent(): GameMode | null {
    return this.lastMode;
  }

  start(): void {
    this.pollNow();
    if (this.pollIntervalMs > 0 && !this.timer) {
      this.timer = setInterval(() => this.pollNow(), this.pollIntervalMs);
      this.timer.unref?.();
    }
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  pollNow(): void {
    let signature: string;
    try {
      const stat = fs.statSync(this.gameIniPath);
      signature = `${stat.mtimeMs}:${stat.size}`;
    } catch {
      return;
    }
    if (signature === this.lastSignature) return;
    this.lastSignature = signature;

    const mode = readLazerRuleset(this.gameIniPath);
    if (!mode) {
      // Possibly caught mid-save; re-read on the next tick.
      this.lastSignature = '';
      return;
    }
    if (mode === this.lastMode) return;
    this.lastMode = mode;
    this.onRuleset(mode);
  }
}
