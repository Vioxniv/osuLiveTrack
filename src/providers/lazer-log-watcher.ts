import fs from 'node:fs';
import path from 'node:path';
import type { ScreenState } from '../core/types.js';
import {
  LAZER_LOG_PATTERN_VERSION,
  parseNetworkLine,
  parseRuntimeLine,
} from './lazer-log-patterns.js';

export interface LogWatcherCallbacks {
  onScreenState(screenState: ScreenState, lazerRunning: boolean): void;
  onBeatmapId(beatmapId: number): void;
  onBeatmapFallback(info: {
    artist: string;
    title: string;
    mapper: string;
    difficulty: string;
  }): void;
  onScoreSubmitted(scoreId: number): void;
  onStatus(status: 'watching' | 'waiting' | 'not-found'): void;
}

export interface LazerLogWatcherOptions {
  logsDir: string;
  callbacks: LogWatcherCallbacks;
  pollIntervalMs?: number;
  readFromEnd?: boolean;
  staleSignatureMs?: number;
  debugLog?: (message: string) => void;
}

interface TailFileState {
  filePath: string | null;
  offset: number;
  remainder: string;
}

function findLatestLogFile(dir: string, suffix: '.runtime.log' | '.network.log'): string | null {
  if (!fs.existsSync(dir)) return null;
  const candidates = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(suffix))
    .map((name) => {
      const prefix = Number(name.slice(0, -suffix.length));
      const fullPath = path.join(dir, name);
      let mtime = 0;
      try {
        mtime = fs.statSync(fullPath).mtimeMs;
      } catch {
        mtime = 0;
      }
      return { fullPath, score: Number.isFinite(prefix) ? prefix : mtime };
    })
    .sort((a, b) => b.score - a.score);

  return candidates[0]?.fullPath ?? null;
}

export class LazerLogWatcher {
  private readonly logsDir: string;
  private readonly callbacks: LogWatcherCallbacks;
  private readonly pollIntervalMs: number;
  private readonly readFromEnd: boolean;
  private readonly staleSignatureMs: number;
  private readonly debugLog?: (message: string) => void;

  private runtimeState: TailFileState = { filePath: null, offset: 0, remainder: '' };
  private networkState: TailFileState = { filePath: null, offset: 0, remainder: '' };
  private timer: ReturnType<typeof setInterval> | null = null;
  private unrecognizedLines = 0;
  private lastMatchedAt = 0;
  private firstSeenBytesAt = 0;
  private currentStatus: 'watching' | 'waiting' | 'not-found' = 'waiting';

  constructor(options: LazerLogWatcherOptions) {
    this.logsDir = options.logsDir;
    this.callbacks = options.callbacks;
    this.pollIntervalMs = options.pollIntervalMs ?? 500;
    this.readFromEnd = options.readFromEnd ?? true;
    this.staleSignatureMs = options.staleSignatureMs ?? 5 * 60_000;
    this.debugLog = options.debugLog;
  }

  start(): void {
    this.pollNow(true);
    if (this.pollIntervalMs > 0) {
      this.timer = setInterval(() => {
        this.pollNow(false);
      }, this.pollIntervalMs);
      this.timer.unref?.();
    }
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  getUnrecognizedCount(): number {
    return this.unrecognizedLines;
  }

  pollNow(isInitial = false): void {
    if (!fs.existsSync(this.logsDir)) {
      this.setStatus('not-found');
      return;
    }

    const latestRuntime = findLatestLogFile(this.logsDir, '.runtime.log');
    const latestNetwork = findLatestLogFile(this.logsDir, '.network.log');

    if (!latestRuntime && !latestNetwork) {
      this.setStatus('waiting');
      return;
    }

    this.pollFile(latestRuntime, this.runtimeState, isInitial, (line) => {
      const event = parseRuntimeLine(line);
      if (!event) {
        this.recordUnrecognized();
        return;
      }
      this.lastMatchedAt = Date.now();
      if (event.type === 'screen') {
        this.callbacks.onScreenState(event.screenState, event.lazerRunning);
      } else if (event.type === 'host-stopped') {
        this.callbacks.onScreenState('IDLE', false);
      } else if (event.type === 'score-submitted') {
        this.callbacks.onScoreSubmitted(event.scoreId);
      } else if (event.type === 'beatmap-fallback') {
        this.callbacks.onBeatmapFallback(event);
      }
    });

    this.pollFile(latestNetwork, this.networkState, isInitial, (line) => {
      const event = parseNetworkLine(line);
      if (!event) {
        this.recordUnrecognized();
        return;
      }
      this.lastMatchedAt = Date.now();
      if (event.type === 'beatmap-id') {
        this.callbacks.onBeatmapId(event.beatmapId);
      }
    });

    const isStale =
      this.firstSeenBytesAt > 0 &&
      this.lastMatchedAt === 0 &&
      Date.now() - this.firstSeenBytesAt > this.staleSignatureMs;

    if (isStale) {
      this.debugLog?.(
        `No osu!lazer signatures matched (${LAZER_LOG_PATTERN_VERSION}); degrading to API-only.`,
      );
      this.setStatus('waiting');
    } else {
      this.setStatus('watching');
    }
  }

  private setStatus(next: 'watching' | 'waiting' | 'not-found'): void {
    if (this.currentStatus === next) return;
    this.currentStatus = next;
    this.callbacks.onStatus(next);
  }

  private recordUnrecognized(): void {
    this.unrecognizedLines += 1;
    if (this.unrecognizedLines % 250 === 0) {
      this.debugLog?.(
        `Ignored ${this.unrecognizedLines} unrecognized osu!lazer log lines (${LAZER_LOG_PATTERN_VERSION}).`,
      );
    }
  }

  private pollFile(
    targetPath: string | null,
    state: TailFileState,
    isInitial: boolean,
    onLine: (line: string) => void,
  ): void {
    if (!targetPath) return;

    let size = 0;
    try {
      size = fs.statSync(targetPath).size;
    } catch {
      return;
    }

    // Handle log rotation or truncation
    if (state.filePath !== targetPath || size < state.offset) {
      const rotated = state.filePath !== null && state.filePath !== targetPath;
      state.filePath = targetPath;
      state.remainder = '';
      if (isInitial && this.readFromEnd && !rotated) {
        // Tail from near end (last 32KB) on initial boot to catch current map without reading megabytes
        state.offset = Math.max(0, size - 32 * 1024);
      } else {
        state.offset = 0;
      }
    }

    if (size <= state.offset) return;
    if (this.firstSeenBytesAt === 0) {
      this.firstSeenBytesAt = Date.now();
    }

    const bytesToRead = size - state.offset;
    const fd = fs.openSync(targetPath, 'r');
    try {
      const buf = Buffer.alloc(bytesToRead);
      fs.readSync(fd, buf, 0, bytesToRead, state.offset);
      state.offset = size;

      const text = state.remainder + buf.toString('utf8');
      const parts = text.split(/\r?\n/);
      state.remainder = parts.pop() ?? '';

      for (const rawLine of parts) {
        const line = rawLine.trim();
        if (line.length > 0) {
          onLine(line);
        }
      }
    } finally {
      fs.closeSync(fd);
    }
  }
}
