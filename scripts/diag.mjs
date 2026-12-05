#!/usr/bin/env node
/**
 * Summarize data/logs/metrics.jsonl (written by the running tracker) into a quick efficiency
 * report: CPU, memory, event-loop lag, API usage per endpoint, SSE traffic, log-watcher cost,
 * timings, and notable events.
 *
 *   npm run diag                 # whole log
 *   npm run diag -- --since 2h   # last 2 hours (also 30m, 1d)
 *   npm run diag -- --json       # machine-readable summary
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainModule } from './lib/ensure-dist.mjs';

function parseSince(value) {
  const m = /^(\d+(?:\.\d+)?)(m|h|d)$/.exec(value ?? '');
  if (!m) return null;
  const mult = { m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2]];
  return Date.now() - Number(m[1]) * mult;
}

export function readRecords(logDir, sinceMs = null) {
  const records = [];
  for (const name of ['metrics.1.jsonl', 'metrics.jsonl']) {
    const file = path.join(logDir, name);
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line);
        if (sinceMs && Date.parse(rec.ts) < sinceMs) continue;
        records.push(rec);
      } catch {
        // skip partial lines
      }
    }
  }
  return records;
}

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
const r2 = (n) => Math.round(n * 100) / 100;

export function summarize(records) {
  const metrics = records.filter((r) => r.kind === 'metrics');
  const events = records.filter((r) => r.kind === 'event');
  const hours = metrics.reduce((s, m) => s + (m.intervalS ?? 0), 0) / 3600;

  const cpu = metrics.map((m) => m.process.cpuPct).sort((a, b) => a - b);
  const rss = metrics.map((m) => m.process.rssMB).sort((a, b) => a - b);
  const lag = metrics.map((m) => m.process.eventLoopLagMs.p99).sort((a, b) => a - b);

  const counters = {};
  for (const m of metrics) {
    for (const [k, v] of Object.entries(m.counters ?? {})) counters[k] = (counters[k] ?? 0) + v;
  }

  const timings = {};
  for (const m of metrics) {
    for (const [k, t] of Object.entries(m.timings ?? {})) {
      if (!timings[k]) timings[k] = { count: 0, totalMs: 0, maxMs: 0, p95s: [] };
      const acc = timings[k];
      acc.count += t.count;
      acc.totalMs += t.avgMs * t.count;
      acc.maxMs = Math.max(acc.maxMs, t.maxMs);
      acc.p95s.push(t.p95Ms);
    }
  }

  const eventCounts = {};
  for (const e of events) eventCounts[e.type] = (eventCounts[e.type] ?? 0) + 1;

  return {
    from: records[0]?.ts ?? null,
    to: records.at(-1)?.ts ?? null,
    samples: metrics.length,
    hoursCovered: r2(hours),
    cpuPct: {
      avg: r2(cpu.reduce((a, b) => a + b, 0) / (cpu.length || 1)),
      p95: pct(cpu, 0.95),
      max: cpu.at(-1) ?? 0,
    },
    rssMB: { avg: r2(rss.reduce((a, b) => a + b, 0) / (rss.length || 1)), max: rss.at(-1) ?? 0 },
    eventLoopLagP99Ms: { median: pct(lag, 0.5), max: lag.at(-1) ?? 0 },
    perHour: Object.fromEntries(
      Object.entries(counters)
        .sort(([, a], [, b]) => b - a)
        .map(([k, v]) => [k, hours > 0 ? r2(v / hours) : v]),
    ),
    totals: counters,
    timings: Object.fromEntries(
      Object.entries(timings).map(([k, t]) => [
        k,
        {
          count: t.count,
          avgMs: r2(t.totalMs / (t.count || 1)),
          p95Ms: r2(Math.max(...t.p95s)),
          maxMs: r2(t.maxMs),
        },
      ]),
    ),
    events: eventCounts,
  };
}

function printReport(s) {
  const out = [];
  out.push(
    `osuLiveTrack diagnostics: ${s.samples} samples, ${s.hoursCovered} h (${s.from ?? '—'} → ${s.to ?? '—'})`,
  );
  out.push('');
  out.push(`CPU:        avg ${s.cpuPct.avg}% · p95 ${s.cpuPct.p95}% · max ${s.cpuPct.max}%`);
  out.push(`Memory:     avg ${s.rssMB.avg} MB · max ${s.rssMB.max} MB RSS`);
  out.push(
    `Event loop: p99 lag median ${s.eventLoopLagP99Ms.median} ms · worst ${s.eventLoopLagP99Ms.max} ms`,
  );
  out.push('');
  out.push('Per hour (top 20):');
  for (const [k, v] of Object.entries(s.perHour).slice(0, 20))
    out.push(`  ${String(v).padStart(10)}  ${k}`);
  out.push('');
  out.push('Timings:');
  for (const [k, t] of Object.entries(s.timings)) {
    out.push(
      `  ${k.padEnd(18)} n=${t.count}  avg ${t.avgMs} ms  p95 ${t.p95Ms} ms  max ${t.maxMs} ms`,
    );
  }
  out.push('');
  out.push(
    `Events: ${
      Object.entries(s.events)
        .map(([k, v]) => `${k}×${v}`)
        .join(', ') || 'none'
    }`,
  );
  return out.join('\n');
}

export function diagCommand(
  argv = process.argv.slice(2),
  rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  log = console.log,
) {
  const sinceIdx = argv.indexOf('--since');
  const since = sinceIdx >= 0 ? parseSince(argv[sinceIdx + 1]) : null;
  const records = readRecords(path.join(rootDir, 'data', 'logs'), since);
  if (records.length === 0) {
    log(
      'No diagnostics yet. Start osuLiveTrack and let it run for a minute (data/logs/metrics.jsonl).',
    );
    return 0;
  }
  const summary = summarize(records);
  log(argv.includes('--json') ? JSON.stringify(summary, null, 2) : printReport(summary));
  return 0;
}

if (isMainModule(import.meta.url)) {
  process.exit(diagCommand());
}
