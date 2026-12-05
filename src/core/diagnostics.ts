import fs from 'node:fs';
import path from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';

/**
 * Lightweight performance/diagnostics recorder.
 *
 * Every `intervalSeconds` it appends one JSON line ("kind":"metrics") to
 * `data/logs/metrics.jsonl` with process cost (CPU %, memory, event-loop lag), per-interval
 * counters (API requests by endpoint, SSE bytes, log bytes read, state emits, ...) and timing
 * summaries. Notable events (mode switches, score submissions, API errors) are appended
 * immediately as "kind":"event". `npm run diag` summarizes the file.
 *
 * Privacy: only counts, durations and normalized endpoint shapes are recorded: no usernames,
 * ids, tokens, secrets or file paths.
 */

export interface TimingSummary {
  count: number;
  avgMs: number;
  p95Ms: number;
  maxMs: number;
}

export interface MetricsSnapshot {
  kind: 'metrics';
  ts: string;
  uptimeS: number;
  intervalS: number;
  process: {
    cpuPct: number;
    rssMB: number;
    heapUsedMB: number;
    eventLoopLagMs: { p50: number; p99: number; max: number };
  };
  counters: Record<string, number>;
  timings: Record<string, TimingSummary>;
  gauges: Record<string, number | string | boolean>;
}

const MAX_TIMING_SAMPLES = 500;
const LOOP_RESOLUTION_MS = 10;
const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

/** Collapse ids/names out of API paths: `/users/123/scores/best?mode=x` → `/users/:id/scores/best`. */
export function normalizeEndpoint(endpoint: string): string {
  const [pathname = ''] = endpoint.split('?');
  return pathname
    .split('/')
    .map((seg, i, all) => {
      if (/^\d+$/.test(seg)) return ':id';
      // `/users/<username>/<mode>`: the username segment
      if (all[i - 1] === 'users' && seg !== 'lookup' && seg !== '') return ':user';
      return seg;
    })
    .join('/');
}

export class Diagnostics {
  private counters = new Map<string, number>();
  private totals = new Map<string, number>();
  private timings = new Map<string, number[]>();
  private gaugeProviders = new Map<string, () => number | string | boolean>();
  private readonly startedAt = Date.now();
  private lastFlushAt = Date.now();
  private lastCpu = process.cpuUsage();
  private loopDelay: ReturnType<typeof monitorEventLoopDelay> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private filePath: string | null = null;
  private maxFileBytes = 5 * 1024 * 1024;
  private lastSnapshot: MetricsSnapshot | null = null;

  count(name: string, by = 1): void {
    this.counters.set(name, (this.counters.get(name) ?? 0) + by);
    this.totals.set(name, (this.totals.get(name) ?? 0) + by);
  }

  timing(name: string, ms: number): void {
    let list = this.timings.get(name);
    if (!list) {
      list = [];
      this.timings.set(name, list);
    }
    if (list.length < MAX_TIMING_SAMPLES) list.push(ms);
    else list[Math.floor(Math.random() * MAX_TIMING_SAMPLES)] = ms; // reservoir-ish sampling
    this.count(`${name}.count`);
  }

  /** Measure a sync or async function under `name`. */
  time<T>(name: string, fn: () => T): T {
    const start = performance.now();
    const done = () => this.timing(name, performance.now() - start);
    const result = fn();
    if (result instanceof Promise) {
      return result.finally(done) as T;
    }
    done();
    return result;
  }

  gauge(name: string, provider: () => number | string | boolean): void {
    this.gaugeProviders.set(name, provider);
  }

  event(type: string, data: Record<string, unknown> = {}): void {
    this.count(`event.${type}`);
    this.append({ kind: 'event', ts: new Date().toISOString(), type, ...data });
  }

  /** Totals since start (counters only), for `/api/diagnostics`. */
  getTotals(): Record<string, number> {
    return Object.fromEntries([...this.totals.entries()].sort(([a], [b]) => a.localeCompare(b)));
  }

  getLastSnapshot(): MetricsSnapshot | null {
    return this.lastSnapshot;
  }

  start(options: { filePath: string; intervalSeconds?: number; maxFileBytes?: number }): void {
    this.stop();
    this.filePath = options.filePath;
    if (options.maxFileBytes) this.maxFileBytes = options.maxFileBytes;
    try {
      this.loopDelay = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS });
      this.loopDelay.enable();
    } catch {
      this.loopDelay = null;
    }
    this.lastFlushAt = Date.now();
    this.lastCpu = process.cpuUsage();
    const intervalMs = Math.max(5, options.intervalSeconds ?? 60) * 1000;
    this.timer = setInterval(() => this.flush(), intervalMs);
    this.timer.unref?.();
    this.event('start', { node: process.versions.node, platform: process.platform });
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      this.flush();
      this.event('stop');
    }
    this.loopDelay?.disable();
    this.loopDelay = null;
    this.filePath = null;
  }

  /** Build the interval snapshot, reset interval counters, and append it. */
  flush(): MetricsSnapshot {
    const now = Date.now();
    const intervalS = Math.max(0.001, (now - this.lastFlushAt) / 1000);
    const cpu = process.cpuUsage(this.lastCpu);
    const mem = process.memoryUsage();
    // The histogram measures time between samples, which includes the sampling interval
    // itself, so subtract it to report actual lag.
    const lagMs = (v: number) => round(Math.max(0, v / 1e6 - LOOP_RESOLUTION_MS));

    const timings: Record<string, TimingSummary> = {};
    for (const [name, samples] of this.timings) {
      if (samples.length === 0) continue;
      const sorted = [...samples].sort((a, b) => a - b);
      timings[name] = {
        count: this.counters.get(`${name}.count`) ?? sorted.length,
        avgMs: round(sorted.reduce((s, v) => s + v, 0) / sorted.length),
        p95Ms: round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0),
        maxMs: round(sorted[sorted.length - 1] ?? 0),
      };
    }

    const counters: Record<string, number> = {};
    for (const [name, value] of this.counters) {
      if (!name.endsWith('.count')) counters[name] = value;
    }

    const gauges: Record<string, number | string | boolean> = {};
    for (const [name, provider] of this.gaugeProviders) {
      try {
        gauges[name] = provider();
      } catch {
        // ignore failing gauges
      }
    }

    const snapshot: MetricsSnapshot = {
      kind: 'metrics',
      ts: new Date(now).toISOString(),
      uptimeS: Math.round((now - this.startedAt) / 1000),
      intervalS: round(intervalS, 1),
      process: {
        cpuPct: round(((cpu.user + cpu.system) / 1000 / (intervalS * 1000)) * 100, 3),
        rssMB: round(mem.rss / 1048576, 1),
        heapUsedMB: round(mem.heapUsed / 1048576, 1),
        eventLoopLagMs: this.loopDelay
          ? {
              p50: lagMs(this.loopDelay.percentile(50)),
              p99: lagMs(this.loopDelay.percentile(99)),
              max: lagMs(this.loopDelay.max),
            }
          : { p50: 0, p99: 0, max: 0 },
      },
      counters,
      timings,
      gauges,
    };

    this.counters.clear();
    this.timings.clear();
    this.loopDelay?.reset();
    this.lastFlushAt = now;
    this.lastCpu = process.cpuUsage();
    this.lastSnapshot = snapshot;
    this.append(snapshot);
    return snapshot;
  }

  private append(record: object): void {
    if (!this.filePath) return;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      try {
        if (fs.statSync(this.filePath).size > this.maxFileBytes) {
          const rotated = this.filePath.replace(/\.jsonl$/, '.1.jsonl');
          // Windows can't rename onto an existing file: drop the old rotation first.
          fs.rmSync(rotated, { force: true });
          fs.renameSync(this.filePath, rotated);
        }
      } catch {
        // file does not exist yet, or rotation failed: keep appending to the current file
      }
      fs.appendFileSync(this.filePath, `${JSON.stringify(record)}\n`, 'utf8');
    } catch {
      // Diagnostics must never break the tracker.
    }
  }
}

/** Process-wide recorder; inert (in-memory only) until `start()` is called. */
export const diagnostics = new Diagnostics();
