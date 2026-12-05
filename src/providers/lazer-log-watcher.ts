import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { diagnostics } from '../core/diagnostics.js';
import type { ScreenState } from '../core/types.js';
import {
  LAZER_LOG_PATTERN_VERSION,
  parseNetworkLine,
  parseRuntimeLine,
} from './lazer-log-patterns.js';

export const MAX_LINE_BYTES = 16 * 1024;
export const MAX_CHUNK_BYTES = 256 * 1024;

export interface SignatureCounts {
  screen: number;
  scoreSubmitted: number;
  beatmapId: number;
  beatmapFallback: number;
  unrecognized: number;
}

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
  maxLineBytes?: number;
  maxChunkBytes?: number;
  debugLog?: (message: string) => void;
  /** How often to re-list the logs folder for rotated files (default 5s). Between scans only the active files are stat'ed. */
  dirScanIntervalMs?: number;
}

interface TailFileState {
  filePath: string | null;
  offset: number;
  remainder: string;
  discardingOversized: boolean;
  decoder: StringDecoder;
}

function findLatestLogFile(
  dir: string,
  suffix: '.runtime.log' | '.network.log',
  names: string[],
): string | null {
  const plainName = suffix.slice(1);
  const candidates = names
    .filter((name) => name === plainName || name.endsWith(suffix))
    .map((name) => {
      const fullPath = path.join(dir, name);
      let mtime = 0;
      try {
        mtime = fs.statSync(fullPath).mtimeMs;
      } catch {
        mtime = 0;
      }
      const prefix = name === plainName ? NaN : Number(name.slice(0, -suffix.length));
      const normalizedPrefix = Number.isFinite(prefix) && prefix < 1e11 ? prefix * 1000 : prefix;
      return { fullPath, score: Number.isFinite(normalizedPrefix) ? normalizedPrefix : mtime };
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
  private readonly maxLineBytes: number;
  private readonly maxChunkBytes: number;
  private readonly debugLog?: (message: string) => void;

  private runtimeState: TailFileState = {
    filePath: null,
    offset: 0,
    remainder: '',
    discardingOversized: false,
    decoder: new StringDecoder('utf8'),
  };
  private networkState: TailFileState = {
    filePath: null,
    offset: 0,
    remainder: '',
    discardingOversized: false,
    decoder: new StringDecoder('utf8'),
  };
  private timer: ReturnType<typeof setInterval> | null = null;
  private signatureCounts: SignatureCounts = {
    screen: 0,
    scoreSubmitted: 0,
    beatmapId: 0,
    beatmapFallback: 0,
    unrecognized: 0,
  };
  private lastMatchedAt = 0;
  private firstSeenBytesAt = 0;
  private currentStatus: 'watching' | 'waiting' | 'not-found' = 'waiting';
  private readonly dirScanIntervalMs: number;
  private lastDirScanAt = 0;
  private latestRuntime: string | null = null;
  private latestNetwork: string | null = null;

  constructor(options: LazerLogWatcherOptions) {
    this.logsDir = options.logsDir;
    this.callbacks = options.callbacks;
    this.pollIntervalMs = options.pollIntervalMs ?? 500;
    this.readFromEnd = options.readFromEnd ?? true;
    this.staleSignatureMs = options.staleSignatureMs ?? 5 * 60_000;
    this.maxLineBytes = options.maxLineBytes ?? MAX_LINE_BYTES;
    this.maxChunkBytes = options.maxChunkBytes ?? MAX_CHUNK_BYTES;
    this.debugLog = options.debugLog;
    this.dirScanIntervalMs = options.dirScanIntervalMs ?? 5000;
  }

  /** Re-list the folder only periodically, or when an active file vanished (osu!lazer restarted). */
  private refreshLatestFiles(force: boolean): void {
    const now = Date.now();
    const activeMissing =
      (this.latestRuntime !== null && !fs.existsSync(this.latestRuntime)) ||
      (this.latestNetwork !== null && !fs.existsSync(this.latestNetwork));
    if (!force && !activeMissing && now - this.lastDirScanAt < this.dirScanIntervalMs) return;
    this.lastDirScanAt = now;
    diagnostics.count('logwatch.dirScans');
    let names: string[];
    try {
      names = fs.readdirSync(this.logsDir);
    } catch {
      names = [];
    }
    this.latestRuntime = findLatestLogFile(this.logsDir, '.runtime.log', names);
    this.latestNetwork = findLatestLogFile(this.logsDir, '.network.log', names);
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
    return this.signatureCounts.unrecognized;
  }

  getSignatureCounts(): SignatureCounts {
    return { ...this.signatureCounts };
  }

  pollNow(isInitial = false): void {
    const startedAt = performance.now();
    try {
      this.pollInner(isInitial);
    } finally {
      diagnostics.timing('logwatch.pollMs', performance.now() - startedAt);
    }
  }

  private pollInner(isInitial: boolean): void {
    if (!fs.existsSync(this.logsDir)) {
      this.latestRuntime = null;
      this.latestNetwork = null;
      this.setStatus('not-found');
      return;
    }

    this.refreshLatestFiles(isInitial || this.dirScanIntervalMs <= 0);
    const latestRuntime = this.latestRuntime;
    const latestNetwork = this.latestNetwork;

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
        this.signatureCounts.screen += 1;
        this.callbacks.onScreenState(event.screenState, event.lazerRunning);
      } else if (event.type === 'host-stopped') {
        this.signatureCounts.screen += 1;
        this.callbacks.onScreenState('IDLE', false);
      } else if (event.type === 'score-submitted') {
        this.signatureCounts.scoreSubmitted += 1;
        this.callbacks.onScoreSubmitted(event.scoreId);
      } else if (event.type === 'beatmap-fallback') {
        this.signatureCounts.beatmapFallback += 1;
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
        this.signatureCounts.beatmapId += 1;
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
    this.signatureCounts.unrecognized += 1;
    if (this.signatureCounts.unrecognized % 250 === 0) {
      this.debugLog?.(
        `Ignored ${this.signatureCounts.unrecognized} unrecognized osu!lazer log lines (${LAZER_LOG_PATTERN_VERSION}).`,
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
      state.discardingOversized = false;
      state.decoder = new StringDecoder('utf8');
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

    const bytesToRead = Math.min(size - state.offset, this.maxChunkBytes);
    const fd = fs.openSync(targetPath, 'r');
    try {
      const buf = Buffer.alloc(bytesToRead);
      fs.readSync(fd, buf, 0, bytesToRead, state.offset);
      state.offset += bytesToRead;
      diagnostics.count('logwatch.bytesRead', bytesToRead);

      const chunkText = state.decoder.write(buf);
      const parts = chunkText.split(/\r?\n/);

      if (state.discardingOversized) {
        // Still scanning until the first newline that ends the oversized line
        if (parts.length === 1) {
          return;
        }
        parts.shift();
        state.discardingOversized = false;
        this.recordUnrecognized();
      } else {
        parts[0] = state.remainder + (parts[0] ?? '');
      }

      const trailing = parts.pop() ?? '';
      if (Buffer.byteLength(trailing, 'utf8') > this.maxLineBytes) {
        state.remainder = '';
        state.discardingOversized = true;
      } else {
        state.remainder = trailing;
      }

      for (const rawLine of parts) {
        if (Buffer.byteLength(rawLine, 'utf8') > this.maxLineBytes) {
          this.recordUnrecognized();
          continue;
        }
        const line = rawLine.trim();
        if (line.length > 0) {
          diagnostics.count('logwatch.lines');
          onLine(line);
        }
      }
    } finally {
      fs.closeSync(fd);
    }
  }
}
