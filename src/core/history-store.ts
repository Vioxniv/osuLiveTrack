import fs from 'node:fs';
import path from 'node:path';
import type { GameMode, PlaySummary, RankBarPoint, SessionState, StoredPlay } from './types.js';

interface BucketHistoryEntry {
  dailyRanks: Record<string, number>;
  session: SessionState;
  seenScoreIds: string[];
  plays: StoredPlay[];
  lastSentence: string | null;
}

interface HistoryFileData {
  version: 1;
  profiles: Record<string, BucketHistoryEntry>;
}

const MAX_SEEN_SCORES = 100;
const MAX_STORED_PLAYS = 100;
const DAY_SHORT_FORMATTER = new Intl.DateTimeFormat('en-US', { weekday: 'short' });
const MONTH_DAY_FORMATTER = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });

export function formatLocalDateKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addLocalDays(date: Date, deltaDays: number): Date {
  const copy = new Date(date.getTime());
  copy.setDate(copy.getDate() + deltaDays);
  return copy;
}

export function computeInvertedHeights(ranks: number[]): number[] {
  if (ranks.length === 0) return [];
  let minRank = ranks[0] ?? 0;
  let maxRank = ranks[0] ?? 0;
  for (const rank of ranks) {
    if (rank < minRank) minRank = rank;
    if (rank > maxRank) maxRank = rank;
  }

  if (maxRank === minRank) {
    return ranks.map(() => 60);
  }

  const span = maxRank - minRank;
  return ranks.map((rank) => {
    const normalized = (maxRank - rank) / span;
    return Math.round((28 + normalized * 72) * 100) / 100;
  });
}

function createEmptySession(
  nowIso: string,
  rank: number | null = null,
  countryRank: number | null = null,
  pp: number | null = null,
): SessionState {
  return {
    startedAt: nowIso,
    lastActivityAt: nowIso,
    startRank: rank,
    startCountryRank: countryRank,
    startPp: pp,
    rankDelta: 0,
    countryRankDelta: 0,
    ppDelta: 0,
    playCount: 0,
    passes: 0,
    fails: 0,
    bestPlay: null,
  };
}

export interface HistoryStoreOptions {
  filePath?: string;
}

export class HistoryStore {
  private readonly filePath: string;
  private data: HistoryFileData;
  private readonly canSave: boolean;
  private backupWritten = false;

  constructor(options: HistoryStoreOptions = {}) {
    this.filePath = options.filePath ?? path.join(process.cwd(), 'data', 'history.json');
    const loaded = this.load();
    this.data = loaded.data;
    this.canSave = loaded.canSave;
  }

  private load(): { data: HistoryFileData; canSave: boolean } {
    if (!fs.existsSync(this.filePath)) {
      return { data: { version: 1, profiles: {} }, canSave: true };
    }
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<HistoryFileData>;
      if (
        parsed &&
        parsed.version === 1 &&
        parsed.profiles &&
        typeof parsed.profiles === 'object'
      ) {
        for (const entry of Object.values(parsed.profiles)) {
          if (!entry || typeof entry !== 'object') continue;
          entry.plays = Array.isArray(entry.plays) ? entry.plays : [];
          entry.lastSentence = typeof entry.lastSentence === 'string' ? entry.lastSentence : null;
        }
        return { data: { version: 1, profiles: parsed.profiles }, canSave: true };
      }
    } catch {
      // Corrupt history file falls back cleanly rather than crashing server startup.
    }
    return { data: { version: 1, profiles: {} }, canSave: false };
  }

  private save(): void {
    if (!this.canSave) return;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    if (!this.backupWritten && fs.existsSync(this.filePath)) {
      const sibling = `${this.filePath}.v1-backup`;
      if (!fs.existsSync(sibling)) {
        const bytes = fs.readFileSync(this.filePath);
        const backupFd = fs.openSync(sibling, 'w');
        try {
          fs.writeSync(backupFd, bytes);
          fs.fsyncSync(backupFd);
        } finally {
          fs.closeSync(backupFd);
        }
      }
      this.backupWritten = true;
    }
    const tempPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    const payload = `${JSON.stringify(this.data, null, 2)}\n`;
    const fd = fs.openSync(tempPath, 'w');
    try {
      fs.writeSync(fd, payload);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tempPath, this.filePath);
  }

  private getKey(userId: number | string, mode: GameMode): string {
    return `${userId}:${mode}`;
  }

  private ensureEntry(
    key: string,
    now: Date,
    currentRank: number | null,
    currentCountryRank: number | null,
    currentPp: number | null,
  ): BucketHistoryEntry {
    const existing = this.data.profiles[key];
    if (existing) return existing;

    const created: BucketHistoryEntry = {
      dailyRanks: {},
      session: createEmptySession(now.toISOString(), currentRank, currentCountryRank, currentPp),
      seenScoreIds: [],
      plays: [],
      lastSentence: null,
    };
    this.data.profiles[key] = created;
    return created;
  }

  syncRankHistory(params: {
    userId: number | string;
    mode: GameMode;
    apiRankHistory: number[];
    currentRank: number | null;
    currentCountryRank: number | null;
    currentPp: number | null;
    days: 7 | 14 | 30;
    autoResetAfterIdleMinutes?: number;
    now?: Date;
  }): { bars: RankBarPoint[]; delta: number; session: SessionState } {
    const now = params.now ?? new Date();
    const nowIso = now.toISOString();
    const key = this.getKey(params.userId, params.mode);
    const entry = this.ensureEntry(
      key,
      now,
      params.currentRank,
      params.currentCountryRank,
      params.currentPp,
    );

    const idleLimit = params.autoResetAfterIdleMinutes ?? 0;
    if (idleLimit > 0) {
      const lastMs = Date.parse(entry.session.lastActivityAt);
      if (Number.isFinite(lastMs) && now.getTime() - lastMs >= idleLimit * 60_000) {
        entry.session = createEmptySession(
          nowIso,
          params.currentRank,
          params.currentCountryRank,
          params.currentPp,
        );
      }
    }

    // Seed missing past days from osu! API rank_history (trailing entry = today)
    const apiList = params.apiRankHistory.filter((r) => Number.isFinite(r) && r > 0);
    for (let i = 0; i < apiList.length; i += 1) {
      const daysAgo = apiList.length - 1 - i;
      const dateKey = formatLocalDateKey(addLocalDays(now, -daysAgo));
      const value = apiList[i];
      if (value !== undefined && entry.dailyRanks[dateKey] === undefined) {
        entry.dailyRanks[dateKey] = Math.round(value);
      }
    }

    const todayKey = formatLocalDateKey(now);
    if (
      params.currentRank !== null &&
      Number.isFinite(params.currentRank) &&
      params.currentRank > 0
    ) {
      entry.dailyRanks[todayKey] = Math.round(params.currentRank);
    }

    // Update session baseline if unset and refresh deltas
    if (entry.session.startRank === null && params.currentRank !== null) {
      entry.session.startRank = params.currentRank;
    }
    if (entry.session.startCountryRank === null && params.currentCountryRank !== null) {
      entry.session.startCountryRank = params.currentCountryRank;
    }
    if (entry.session.startPp === null && params.currentPp !== null) {
      entry.session.startPp = params.currentPp;
    }

    if (entry.session.startRank !== null && params.currentRank !== null) {
      entry.session.rankDelta = entry.session.startRank - params.currentRank;
    }
    if (entry.session.startCountryRank !== null && params.currentCountryRank !== null) {
      entry.session.countryRankDelta = entry.session.startCountryRank - params.currentCountryRank;
    }
    if (entry.session.startPp !== null && params.currentPp !== null) {
      entry.session.ppDelta = Math.round((params.currentPp - entry.session.startPp) * 100) / 100;
    }

    const { bars, delta } = this.buildBars(entry.dailyRanks, params.days, now);
    this.save();
    return { bars, delta, session: structuredClone(entry.session) };
  }

  recordPlay(params: {
    userId: number | string;
    mode: GameMode;
    play: PlaySummary;
    now?: Date;
  }): SessionState {
    const now = params.now ?? new Date();
    const key = this.getKey(params.userId, params.mode);
    const entry = this.ensureEntry(key, now, null, null, null);

    const scoreKey = String(params.play.scoreId);
    if (!entry.seenScoreIds.includes(scoreKey)) {
      entry.seenScoreIds.push(scoreKey);
      if (entry.seenScoreIds.length > MAX_SEEN_SCORES) {
        entry.seenScoreIds.splice(0, entry.seenScoreIds.length - MAX_SEEN_SCORES);
      }

      entry.session.playCount += 1;
      if (params.play.passed) {
        entry.session.passes += 1;
      } else {
        entry.session.fails += 1;
      }
      entry.session.lastActivityAt = now.toISOString();

      const currentBestPp = entry.session.bestPlay?.pp ?? -1;
      const playPp = params.play.pp ?? -1;
      if (
        entry.session.bestPlay === null ||
        playPp > currentBestPp ||
        (playPp === currentBestPp && params.play.accuracy > entry.session.bestPlay.accuracy)
      ) {
        entry.session.bestPlay = {
          beatmapTitle: params.play.beatmapTitle,
          difficulty: params.play.difficulty,
          grade: params.play.grade,
          pp: params.play.pp,
          accuracy: params.play.accuracy,
          mods: [...params.play.mods],
        };
      }
      this.save();
    }

    return structuredClone(entry.session);
  }

  appendStoredPlay(params: { userId: number | string; mode: GameMode; play: StoredPlay }): void {
    const key = this.getKey(params.userId, params.mode);
    const entry = this.ensureEntry(key, new Date(), null, null, null);
    const scoreId = String(params.play.scoreId);
    const existing = entry.plays.findIndex((play) => play.scoreId === scoreId);
    const next = { ...params.play, scoreId };
    if (existing >= 0) {
      entry.plays[existing] = next;
    } else {
      entry.plays.push(next);
      if (entry.plays.length > MAX_STORED_PLAYS) {
        entry.plays.splice(0, entry.plays.length - MAX_STORED_PLAYS);
      }
    }
    this.save();
  }

  getStoredPlays(userId: number | string, mode: GameMode): StoredPlay[] {
    const entry = this.data.profiles[this.getKey(userId, mode)];
    if (!entry) return [];
    return structuredClone(entry.plays);
  }

  getLastSentence(userId: number | string, mode: GameMode): string | null {
    const entry = this.data.profiles[this.getKey(userId, mode)];
    if (!entry || typeof entry.lastSentence !== 'string') return null;
    return entry.lastSentence;
  }

  setLastSentence(userId: number | string, mode: GameMode, sentence: string): void {
    if (sentence.trim() === '') return;
    const entry = this.ensureEntry(this.getKey(userId, mode), new Date(), null, null, null);
    entry.lastSentence = sentence;
    this.save();
  }

  hydrateSeenScore(userId: number | string, mode: GameMode, scoreId: number | string): void {
    const key = this.getKey(userId, mode);
    const entry = this.data.profiles[key];
    if (!entry) return;
    const scoreKey = String(scoreId);
    if (!entry.seenScoreIds.includes(scoreKey)) {
      entry.seenScoreIds.push(scoreKey);
      if (entry.seenScoreIds.length > MAX_SEEN_SCORES) {
        entry.seenScoreIds.splice(0, entry.seenScoreIds.length - MAX_SEEN_SCORES);
      }
      this.save();
    }
  }

  resetSession(params: {
    userId: number | string;
    mode: GameMode;
    currentRank: number | null;
    currentCountryRank: number | null;
    currentPp: number | null;
    now?: Date;
  }): SessionState {
    const now = params.now ?? new Date();
    const key = this.getKey(params.userId, params.mode);
    const existing = this.ensureEntry(
      key,
      now,
      params.currentRank,
      params.currentCountryRank,
      params.currentPp,
    );
    existing.session = createEmptySession(
      now.toISOString(),
      params.currentRank,
      params.currentCountryRank,
      params.currentPp,
    );
    this.save();
    return structuredClone(existing.session);
  }

  private buildBars(
    dailyRanks: Record<string, number>,
    days: 7 | 14 | 30,
    now: Date,
  ): { bars: RankBarPoint[]; delta: number } {
    const todayKey = formatLocalDateKey(now);
    const windowPoints: Array<{ date: string; label: string; rank: number; isToday: boolean }> = [];

    for (let offset = days - 1; offset >= 0; offset -= 1) {
      const targetDate = addLocalDays(now, -offset);
      const dateKey = formatLocalDateKey(targetDate);
      const rank = dailyRanks[dateKey];
      if (rank === undefined || !Number.isFinite(rank)) continue;

      const isToday = dateKey === todayKey;
      const label = isToday
        ? 'Today'
        : days === 7
          ? DAY_SHORT_FORMATTER.format(targetDate)
          : MONTH_DAY_FORMATTER.format(targetDate);

      windowPoints.push({ date: dateKey, label, rank, isToday });
    }

    if (windowPoints.length === 0) {
      return { bars: [], delta: 0 };
    }

    const heights = computeInvertedHeights(windowPoints.map((p) => p.rank));
    const bars: RankBarPoint[] = windowPoints.map((point, index) => ({
      ...point,
      heightPct: heights[index] ?? 60,
    }));

    const firstRank = bars[0]?.rank ?? 0;
    const lastRank = bars[bars.length - 1]?.rank ?? firstRank;
    return { bars, delta: firstRank - lastRank };
  }
}
