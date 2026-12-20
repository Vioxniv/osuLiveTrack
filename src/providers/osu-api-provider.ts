import { diagnostics, normalizeEndpoint } from '../core/diagnostics.js';
import type { HistoryStore } from '../core/history-store.js';
import { decodeHtmlEntities } from '../core/text.js';
import {
  isGameMode,
  type CurrentMapState,
  type GameMode,
  type HitCounts,
  type PlaySummary,
  type StoredPlay,
} from '../core/types.js';
import { sanitizeError } from '../server/security.js';
import { rulesetIdToMode } from './ruleset-watcher.js';
import type { DataProvider, ProviderContext } from './types.js';
import { calculateWhatIfPp, type DifficultyAttributes } from './what-if.js';

type FetchLike = typeof fetch;

interface OsuToken {
  accessToken: string;
  expiresAtMs: number;
}

interface RawOsuUser {
  id: number;
  username: string;
  avatar_url?: string;
  country_code?: string;
  rank_history?: { data?: number[] };
  statistics?: {
    global_rank?: number | null;
    country_rank?: number | null;
    pp?: number | null;
    hit_accuracy?: number | null;
    play_count?: number | null;
  };
}

interface RawOsuBeatmap {
  id: number;
  beatmapset_id: number;
  version: string;
  difficulty_rating: number;
  /** Native ruleset short name. Only osu!standard maps convert to other rulesets. */
  mode?: string;
  bpm: number;
  ar: number;
  accuracy: number;
  cs: number;
  drain: number;
  total_length: number;
  max_combo?: number;
  count_circles?: number;
  count_sliders?: number;
  count_spinners?: number;
  status: string;
  beatmapset?: {
    id: number;
    title: string;
    artist: string;
    creator: string;
    covers?: {
      cover?: string;
      'cover@2x'?: string;
      list?: string;
    };
  };
}

interface RawOsuScore {
  id: number;
  best_id?: number | null;
  accuracy: number;
  pp: number | null;
  score?: number;
  total_score?: number;
  max_combo: number;
  mods: Array<string | { acronym: string }>;
  rank: string;
  passed: boolean;
  created_at?: string;
  ended_at?: string;
  /** Present on older score payloads. `demo` is not a stored ruleset. */
  mode?: string;
  mode_int?: number;
  ruleset_id?: number;
  /** Set when a caller labels the row as sample data. Live scores omit it. */
  source?: string;
  beatmap_id?: number;
  statistics?: {
    count_300?: number;
    count_100?: number;
    count_50?: number;
    count_miss?: number;
    count_geki?: number;
    count_katu?: number;
    great?: number;
    ok?: number;
    meh?: number;
    miss?: number;
  };
  beatmap?: {
    id: number;
    version: string;
    max_combo?: number;
    difficulty_rating?: number;
    ar?: number;
  };
  beatmapset?: {
    title: string;
  };
}

class LruCache<K, V> {
  private readonly maxEntries: number;
  private readonly map = new Map<K, V>();

  constructor(maxEntries = 100) {
    this.maxEntries = maxEntries;
  }

  get(key: K): V | undefined {
    const val = this.map.get(key);
    if (val === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  set(key: K, val: V): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, val);
    if (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
  }
}

/**
 * Identity of a beatmap difficulty as osu!lazer's log names it. The osu! API prefixes mania
 * difficulty names with the key count ("[4K] Advanced") while the log does not ("Advanced").
 */
const AMBIGUOUS_IDENTITY = -1;

export function beatmapIdentityKey(artist: string, title: string, difficulty: string): string {
  const diff = difficulty.replace(/^\[\d+K\]\s*/i, '');
  return [artist, title, diff]
    .map((s) => decodeHtmlEntities(s).trim().toLowerCase())
    .join('\u0000');
}

function normalizeMods(mods: Array<string | { acronym: string }> | undefined): string[] {
  if (!mods) return [];
  return mods
    .map((m) => (typeof m === 'string' ? m : m.acronym))
    .filter((m) => Boolean(m) && m !== 'CL');
}

function normalizeHits(stats: RawOsuScore['statistics']): HitCounts | null {
  if (!stats) return null;
  return {
    count300: stats.count_300 ?? stats.great ?? null,
    count100: stats.count_100 ?? stats.ok ?? null,
    count50: stats.count_50 ?? stats.meh ?? null,
    countMiss: stats.count_miss ?? stats.miss ?? null,
    countGeki: stats.count_geki ?? null,
    countKatu: stats.count_katu ?? null,
  };
}

function toPlaySummary(score: RawOsuScore): PlaySummary {
  const accuracy = score.accuracy <= 1 ? score.accuracy * 100 : score.accuracy;
  return {
    scoreId: score.id,
    beatmapTitle: decodeHtmlEntities(score.beatmapset?.title ?? 'Unknown Beatmap'),
    difficulty: decodeHtmlEntities(score.beatmap?.version ?? ''),
    grade: score.rank,
    passed: score.passed,
    accuracy: Math.round(accuracy * 100) / 100,
    pp: score.pp !== null && score.pp !== undefined ? Math.round(score.pp * 10) / 10 : null,
    ppIfFc: null,
    score: score.total_score ?? score.score ?? 0,
    combo: score.max_combo,
    maxCombo: score.beatmap?.max_combo ?? null,
    mods: normalizeMods(score.mods),
    hits: normalizeHits(score.statistics),
    isPersonalBest: Boolean(score.best_id),
    playedAt: score.ended_at ?? score.created_at ?? new Date().toISOString(),
    source: 'api',
  };
}

function beatmapIdOf(score: RawOsuScore): number | null {
  const id = score.beatmap?.id ?? score.beatmap_id;
  return typeof id === 'number' ? id : null;
}

/** Ruleset written on the score. Falls back to the mode the refresh requested, never the UI mode at completion. */
function rulesetForScore(score: RawOsuScore, requestedMode: GameMode): GameMode | null {
  if (score.source === 'demo' || score.mode === 'demo') return null;
  if (typeof score.ruleset_id === 'number') return rulesetIdToMode(score.ruleset_id);
  if (typeof score.mode_int === 'number') return rulesetIdToMode(score.mode_int);
  if (score.mode !== undefined) return isGameMode(score.mode) ? score.mode : null;
  return requestedMode;
}

function toStoredPlay(
  score: RawOsuScore,
  aimSpeed: { aimDifficulty: number | null; speedDifficulty: number | null },
): StoredPlay {
  const summary = toPlaySummary(score);
  const beatmap = score.beatmap;
  return {
    scoreId: String(score.id),
    beatmapId: beatmapIdOf(score),
    title: summary.beatmapTitle,
    difficulty: summary.difficulty,
    difficultyRating: typeof beatmap?.difficulty_rating === 'number' ? beatmap.difficulty_rating : null,
    approachRate: typeof beatmap?.ar === 'number' ? beatmap.ar : null,
    aimDifficulty: aimSpeed.aimDifficulty,
    speedDifficulty: aimSpeed.speedDifficulty,
    grade: summary.grade,
    passed: summary.passed,
    accuracy: summary.accuracy,
    pp: summary.pp,
    mods: summary.mods,
    combo: typeof score.max_combo === 'number' ? score.max_combo : null,
    hits: summary.hits,
    playedAt: summary.playedAt,
  };
}

export interface OsuApiProviderOptions {
  historyStore: HistoryStore;
  getClientSecret: () => string | null;
  baseUrl?: string;
  oauthUrl?: string;
  userAgent?: string;
  fetchImpl?: FetchLike;
  selectDebounceMs?: number;
  postSubmitDelaysMs?: [number, number];
  requestTimeoutMs?: number;
  maxRequestsPerMinute?: number;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Called with the ruleset of a freshly submitted score (looked up via `GET /scores/{id}`). */
  onRulesetDetected?: (mode: GameMode) => void;
  /** Called for the newest score that appears after this mode's first recent page. */
  onPostStartScore?: (input: { userId: number; mode: GameMode; scoreId: number }) => void;
}

export class OsuApiProvider implements DataProvider {
  readonly name = 'osu-api';
  private readonly historyStore: HistoryStore;
  private readonly getClientSecret: () => string | null;
  private readonly baseUrl: string;
  private readonly oauthUrl: string;
  private readonly userAgent: string;
  private readonly fetchImpl: FetchLike;
  private readonly selectDebounceMs: number;
  private readonly postSubmitDelaysMs: [number, number];
  private readonly requestTimeoutMs: number;
  private readonly maxRequestsPerMinute: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly onRulesetDetected?: (mode: GameMode) => void;
  private readonly onPostStartScore?: (input: {
    userId: number;
    mode: GameMode;
    scoreId: number;
  }) => void;

  private ctx: ProviderContext | null = null;
  private token: OsuToken | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private selectTimer: ReturnType<typeof setTimeout> | null = null;
  private submitTimers: Array<ReturnType<typeof setTimeout>> = [];
  private inFlightRefresh: Promise<void> | null = null;
  private beatmapCache = new LruCache<number, RawOsuBeatmap>(120);
  private attrCache = new LruCache<string, DifficultyAttributes>(120);
  private activeControllers = new Set<AbortController>();
  private stopController = new AbortController();
  private requestTimestamps: number[] = [];
  private rateLimitChain: Promise<void> = Promise.resolve();
  private idleStreak = 0;
  private stopped = false;
  /** Modes whose recent scores were already marked as seen this run (so old plays don't count). */
  private hydratedModes = new Set<GameMode>();
  private selectionSeq = 0;
  private lastBeatmapId: number | null = null;
  private refreshAfterFlight = false;
  /**
   * Log-name identity → beatmap id for maps resolved this run (instant re-selection).
   * `AMBIGUOUS_IDENTITY` marks names shared by several difficulties (e.g. `[4K] Hard` and
   * `[7K] Hard` both log as "Hard"); those always wait for the real beatmap id.
   */
  private resolvedByIdentity = new LruCache<string, number>(500);
  /** Bumped on every ruleset change so slow score-ruleset lookups can't undo a newer switch. */
  private modeGeneration = 0;

  constructor(options: OsuApiProviderOptions) {
    this.historyStore = options.historyStore;
    this.getClientSecret = options.getClientSecret;
    this.baseUrl = (options.baseUrl ?? 'https://osu.ppy.sh/api/v2').replace(/\/+$/, '');
    this.oauthUrl = options.oauthUrl ?? 'https://osu.ppy.sh/oauth/token';
    this.userAgent = options.userAgent ?? 'osuLiveTrack/0.2.0';
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.selectDebounceMs = options.selectDebounceMs ?? 400;
    this.postSubmitDelaysMs = options.postSubmitDelaysMs ?? [2000, 6000];
    this.requestTimeoutMs = options.requestTimeoutMs ?? 10_000;
    this.maxRequestsPerMinute = options.maxRequestsPerMinute ?? 40;
    this.now = options.now ?? (() => Date.now());
    this.onRulesetDetected = options.onRulesetDetected;
    this.onPostStartScore = options.onPostStartScore;
    this.sleep =
      options.sleep ??
      ((ms, signal) =>
        new Promise((resolve) => {
          if (signal?.aborted) {
            resolve();
            return;
          }
          const onAbort = () => {
            clearTimeout(timer);
            resolve();
          };
          const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
          }, ms);
          timer.unref?.();
          signal?.addEventListener('abort', onAbort, { once: true });
        }));
  }

  async start(ctx: ProviderContext): Promise<void> {
    this.ctx = ctx;
    this.stopped = false;
    this.stopController = new AbortController();
    this.hydratedModes.clear();
    this.selectionSeq = 0;
    this.idleStreak = 0;
    await this.refresh();
    if (!this.stopped) {
      this.scheduleNextPoll();
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.selectionSeq += 1;
    this.stopController.abort();
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.selectTimer) {
      clearTimeout(this.selectTimer);
      this.selectTimer = null;
    }
    for (const t of this.submitTimers.splice(0)) {
      clearTimeout(t);
    }
    for (const controller of this.activeControllers) {
      controller.abort();
    }
    this.activeControllers.clear();
    this.ctx = null;
    if (this.inFlightRefresh) {
      await this.inFlightRefresh.catch(() => {});
    }
  }

  cancelPendingBeatmap(): void {
    // The selection moved to a map the API doesn't know (local/unranked): forget the last API
    // map so a mode switch doesn't bring it back.
    this.lastBeatmapId = null;
    this.selectionSeq += 1;
    if (this.selectTimer) {
      clearTimeout(this.selectTimer);
      this.selectTimer = null;
    }
  }

  onBeatmapSelected(beatmapId: number): void {
    this.lastBeatmapId = beatmapId;
    this.selectionSeq += 1;
    const seq = this.selectionSeq;
    if (this.selectTimer) clearTimeout(this.selectTimer);
    this.selectTimer = setTimeout(() => {
      void this.resolveBeatmap(beatmapId, seq);
    }, this.selectDebounceMs);
    this.selectTimer.unref?.();
  }

  /**
   * The active ruleset changed (the provider reads it through `ctx.getConfig().osu.mode`).
   * Results still in flight for the old mode are discarded; the new mode is fetched right away
   * and the selected beatmap is re-resolved for ruleset-specific stars and what-if PP.
   */
  onGameModeChanged(): void {
    if (this.stopped || !this.ctx) return;
    this.modeGeneration += 1;
    this.idleStreak = 0;
    if (this.inFlightRefresh) {
      this.refreshAfterFlight = true;
    } else {
      void this.refresh();
    }
    if (this.lastBeatmapId !== null) {
      this.onBeatmapSelected(this.lastBeatmapId);
    }
  }

  /**
   * A log line named the selected map. If it was resolved before, show the full API data right
   * away from cache instead of the bare log text. Returns true when handled.
   */
  tryResolveFromLogName(info: { artist: string; title: string; difficulty: string }): boolean {
    if (this.stopped || !this.ctx) return false;
    const id = this.resolvedByIdentity.get(
      beatmapIdentityKey(info.artist, info.title, info.difficulty),
    );
    if (id === undefined || id === AMBIGUOUS_IDENTITY) return false;
    this.lastBeatmapId = id;
    if (this.selectTimer) {
      clearTimeout(this.selectTimer);
      this.selectTimer = null;
    }
    this.selectionSeq += 1;
    diagnostics.count('cache.logName.hit');
    void this.resolveBeatmap(id, this.selectionSeq);
    return true;
  }

  /** True when several resolved difficulties share this log name, so it can't identify a map. */
  isAmbiguousLogName(info: { artist: string; title: string; difficulty: string }): boolean {
    return (
      this.resolvedByIdentity.get(beatmapIdentityKey(info.artist, info.title, info.difficulty)) ===
      AMBIGUOUS_IDENTITY
    );
  }

  onScoreSubmitted(scoreId?: number): void {
    this.idleStreak = 0;
    if (scoreId !== undefined && this.onRulesetDetected) {
      void this.detectScoreRuleset(scoreId);
    }
    for (const t of this.submitTimers.splice(0)) {
      clearTimeout(t);
    }
    for (const delay of this.postSubmitDelaysMs) {
      const timer = setTimeout(() => {
        void this.refresh();
      }, delay);
      timer.unref?.();
      this.submitTimers.push(timer);
    }
  }

  async refresh(): Promise<void> {
    if (this.inFlightRefresh) {
      return this.inFlightRefresh;
    }
    diagnostics.count('api.refreshes');
    this.inFlightRefresh = diagnostics
      .time('api.refreshMs', () => this.doRefresh())
      .finally(() => {
        this.inFlightRefresh = null;
        if (this.refreshAfterFlight) {
          this.refreshAfterFlight = false;
          void this.refresh();
        }
      });
    return this.inFlightRefresh;
  }

  private async detectScoreRuleset(scoreId: number): Promise<void> {
    const generation = this.modeGeneration;
    try {
      const score = await this.apiRequest<{ ruleset_id?: number }>(`/scores/${scoreId}`);
      const mode = rulesetIdToMode(score.ruleset_id);
      // A ruleset switch after the submission wins over the (older) score's ruleset.
      if (mode && !this.stopped && generation === this.modeGeneration) {
        this.onRulesetDetected?.(mode);
      }
    } catch {
      // Best effort: game.ini detection and the configured mode still apply.
    }
  }

  /** True when the active mode moved on while a request for `mode` was in flight. */
  private isStaleMode(ctx: ProviderContext, mode: GameMode): boolean {
    return ctx.getConfig().osu.mode !== mode;
  }

  /**
   * Oldest-first so the history cap, which drops the front of the list, keeps the newest rows.
   * A later sighting of the same score id replaces the row, which is how `pp` is patched.
   */
  private persistRecentPlays(userId: number, requestedMode: GameMode, scores: RawOsuScore[]): void {
    for (const score of [...scores].reverse()) {
      const filedMode = rulesetForScore(score, requestedMode);
      if (!filedMode) continue;
      this.historyStore.appendStoredPlay({
        userId,
        mode: filedMode,
        play: toStoredPlay(score, this.cachedAimSpeed(beatmapIdOf(score), filedMode)),
      });
    }
  }

  /** Aim and speed only when resolveBeatmap already cached attributes for this beatmap and ruleset. */
  private cachedAimSpeed(
    beatmapId: number | null,
    mode: GameMode,
  ): { aimDifficulty: number | null; speedDifficulty: number | null } {
    if (beatmapId === null) return { aimDifficulty: null, speedDifficulty: null };
    const attrs = this.attrCache.get(`${beatmapId}:${mode}:`);
    return {
      aimDifficulty: attrs?.aimDifficulty ?? null,
      speedDifficulty: attrs?.speedDifficulty ?? null,
    };
  }

  private scheduleNextPoll(): void {
    if (!this.ctx) return;
    if (this.pollTimer) clearTimeout(this.pollTimer);

    const cfg = this.ctx.getConfig();
    const baseMs = Math.max(15, cfg.server.pollIntervalSeconds) * 1000;
    const state = this.ctx.stateStore.getState();
    const isIdle = !state.lazerRunning && state.screenState === 'IDLE';
    if (isIdle) {
      this.idleStreak = Math.min(4, this.idleStreak + 1);
    } else {
      this.idleStreak = 0;
    }

    const delayMs = isIdle ? Math.min(300_000, baseMs * 2 ** (this.idleStreak - 1)) : baseMs;
    this.pollTimer = setTimeout(async () => {
      await this.refresh();
      this.scheduleNextPoll();
    }, delayMs);
    this.pollTimer.unref?.();
  }

  private acquireRateLimitSlot(): Promise<void> {
    const next = this.rateLimitChain.then(async () => {
      while (!this.stopped) {
        const currentMs = this.now();
        while (
          this.requestTimestamps[0] !== undefined &&
          currentMs - this.requestTimestamps[0] >= 60_000
        ) {
          this.requestTimestamps.shift();
        }
        if (this.requestTimestamps.length < this.maxRequestsPerMinute) {
          this.requestTimestamps.push(currentMs);
          return;
        }
        const oldestMs = this.requestTimestamps[0] ?? currentMs;
        const waitMs = Math.max(1, 60_000 - (currentMs - oldestMs));
        await this.sleep(waitMs, this.stopController.signal);
        if (this.stopped) throw new Error('Provider stopped');
      }
      throw new Error('Provider stopped');
    });
    this.rateLimitChain = next.catch(() => {});
    return next;
  }

  private async fetchWithAbort(url: string, init: RequestInit): Promise<Response> {
    await this.acquireRateLimitSlot();
    if (this.stopped) throw new Error('Provider stopped');
    const controller = new AbortController();
    this.activeControllers.add(controller);
    const timeoutId = setTimeout(() => {
      controller.abort(new Error(`osu! API request timed out after ${this.requestTimeoutMs}ms`));
    }, this.requestTimeoutMs);
    try {
      return await this.fetchImpl(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timeoutId);
      this.activeControllers.delete(controller);
    }
  }

  private async ensureToken(): Promise<string> {
    if (this.stopped || !this.ctx) throw new Error('Provider stopped');
    if (this.token && this.now() < this.token.expiresAtMs - 60_000) {
      return this.token.accessToken;
    }

    const cfg = this.ctx.getConfig();
    const secret = this.getClientSecret();
    if (!cfg.osu.clientId || !secret) {
      throw new Error('Missing osu! OAuth client credentials');
    }

    const body = new URLSearchParams({
      client_id: cfg.osu.clientId,
      client_secret: secret,
      grant_type: 'client_credentials',
      scope: 'public',
    });

    diagnostics.count('api.oauthTokens');
    const res = await this.fetchWithAbort(this.oauthUrl, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': this.userAgent,
      },
      body: body.toString(),
    });

    if (!res.ok) {
      throw new Error(`OAuth token request failed (${res.status})`);
    }

    const json = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!json.access_token) {
      throw new Error('OAuth response missing access_token');
    }

    const expiresInSec = Number(json.expires_in ?? 3600);
    this.token = {
      accessToken: json.access_token,
      expiresAtMs: this.now() + expiresInSec * 1000,
    };
    return this.token.accessToken;
  }

  private async apiRequest<T>(
    endpointPath: string,
    init: { method?: 'GET' | 'POST'; body?: unknown } = {},
    attempt = 0,
  ): Promise<T> {
    if (this.stopped || !this.ctx) throw new Error('Provider stopped');
    const token = await this.ensureToken();
    const endpointKey = `api.req ${init.method ?? 'GET'} ${normalizeEndpoint(endpointPath)}`;
    diagnostics.count('api.requests');
    diagnostics.count(endpointKey);
    const startedAt = performance.now();
    const res = await this.fetchWithAbort(`${this.baseUrl}${endpointPath}`, {
      method: init.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'User-Agent': this.userAgent,
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });

    diagnostics.timing('api.latencyMs', performance.now() - startedAt);
    if (!res.ok) diagnostics.count(`api.status.${res.status}`);

    if (res.status === 429 && attempt < 3) {
      diagnostics.event('api-rate-limited', { endpoint: normalizeEndpoint(endpointPath), attempt });
      const retryAfter = Number(res.headers.get('retry-after'));
      const baseDelay =
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1000 * 2 ** attempt;
      const jitter = Math.floor(Math.random() * 250);
      await this.sleep(Math.min(10_000, baseDelay + jitter), this.stopController.signal);
      if (this.stopped) throw new Error('Provider stopped');
      return this.apiRequest<T>(endpointPath, init, attempt + 1);
    }

    if (res.status === 401 && attempt === 0) {
      this.token = null;
      return this.apiRequest<T>(endpointPath, init, attempt + 1);
    }

    if (!res.ok) {
      throw new Error(`osu! API ${endpointPath} returned ${res.status}`);
    }

    return (await res.json()) as T;
  }

  private async doRefresh(): Promise<void> {
    const ctx = this.ctx;
    if (this.stopped || !ctx) return;
    const cfg = ctx.getConfig();
    const mode: GameMode = cfg.osu.mode;

    try {
      const user = await this.apiRequest<RawOsuUser>(
        `/users/${encodeURIComponent(cfg.osu.username)}/${mode}`,
      );
      if (this.stopped || this.ctx !== ctx || this.isStaleMode(ctx, mode)) return;

      const globalRank = user.statistics?.global_rank ?? null;
      const countryRank = user.statistics?.country_rank ?? null;
      const pp = user.statistics?.pp ?? null;
      const accuracy = user.statistics?.hit_accuracy ?? null;
      const playCount = user.statistics?.play_count ?? null;

      const historyResult = this.historyStore.syncRankHistory({
        userId: user.id,
        mode,
        apiRankHistory: user.rank_history?.data ?? [],
        currentRank: globalRank,
        currentCountryRank: countryRank,
        currentPp: pp,
        days: cfg.overlay.days,
        autoResetAfterIdleMinutes: cfg.session.autoResetAfterIdleMinutes,
      });

      let recentFetchOk = false;
      const [recentScores, bestScores] = await Promise.all([
        this.apiRequest<RawOsuScore[]>(
          `/users/${user.id}/scores/recent?include_fails=1&mode=${mode}&limit=5`,
        )
          .then((list) => {
            recentFetchOk = true;
            return list;
          })
          .catch(() => [] as RawOsuScore[]),
        this.apiRequest<RawOsuScore[]>(
          `/users/${user.id}/scores/best?mode=${mode}&limit=${cfg.overlay.recentBestCount}`,
        ).catch(() => [] as RawOsuScore[]),
      ]);
      if (this.stopped || this.ctx !== ctx) return;
      // File the page before the stale-mode return. Session counters stay on recordPlay below.
      if (recentFetchOk) {
        const alreadyHydrated = this.hydratedModes.has(mode);
        const knownIds = new Set(
          this.historyStore.getStoredPlays(user.id, mode).map((play) => play.scoreId),
        );
        this.persistRecentPlays(user.id, mode, recentScores);
        const newest = recentScores[0];
        if (alreadyHydrated && newest) {
          const filedMode = rulesetForScore(newest, mode);
          if (filedMode && !knownIds.has(String(newest.id))) {
            this.onPostStartScore?.({ userId: user.id, mode: filedMode, scoreId: newest.id });
          }
        }
      }
      if (this.isStaleMode(ctx, mode)) return;

      const prevState = ctx.stateStore.getState();
      let updatedSession = historyResult.session;
      const latestScore = recentScores[0];
      const bestScore = bestScores[0];

      if (recentFetchOk) {
        if (recentScores.length > 0) {
          if (!this.hydratedModes.has(mode)) {
            for (const score of recentScores) {
              this.historyStore.hydrateSeenScore(user.id, mode, score.id);
            }
          } else {
            for (const score of [...recentScores].reverse()) {
              updatedSession = this.historyStore.recordPlay({
                userId: user.id,
                mode,
                play: toPlaySummary(score),
              });
            }
          }
        }
        this.hydratedModes.add(mode);
      }

      const recentBest = bestScore ? toPlaySummary(bestScore) : prevState.recentBest;
      const lastPlay = latestScore ? toPlaySummary(latestScore) : prevState.lastPlay;
      const nowIso = new Date().toISOString();

      ctx.stateStore.replaceState((prev) => ({
        ...prev,
        mode: 'live',
        gameMode: mode,
        profile: {
          userId: user.id,
          username: user.username,
          avatarUrl: user.avatar_url ?? null,
          countryCode: user.country_code ?? null,
          globalRank,
          countryRank,
          pp,
          accuracy,
          playCount,
          source: 'api',
        },
        rankHistory: {
          days: cfg.overlay.days,
          delta: historyResult.delta,
          bars: historyResult.bars,
          source: 'api',
        },
        session: updatedSession,
        lastPlay,
        recentBest,
        displayConfig: structuredClone(cfg.overlay),
        connection: {
          ...prev.connection,
          apiStatus: 'ok',
          lastSyncedAt: nowIso,
          lastError: null,
        },
      }));
    } catch (err) {
      if (this.stopped || this.ctx !== ctx || this.isStaleMode(ctx, mode)) return;
      const sanitized = sanitizeError(err, [this.getClientSecret(), this.token?.accessToken]);
      diagnostics.count('api.refreshErrors');
      ctx.stateStore.setConnection({
        apiStatus: 'error',
        lastError: sanitized,
      });
    }
  }

  async resolveBeatmap(beatmapId: number, seq?: number): Promise<void> {
    const ctx = this.ctx;
    if (this.stopped || !ctx) return;
    const expectedSeq = seq ?? this.selectionSeq;
    const cfg = ctx.getConfig();
    const mode = cfg.osu.mode;

    try {
      let beatmap = this.beatmapCache.get(beatmapId);
      diagnostics.count(beatmap ? 'cache.beatmap.hit' : 'cache.beatmap.miss');
      if (!beatmap) {
        beatmap = await this.apiRequest<RawOsuBeatmap>(`/beatmaps/${beatmapId}`);
        this.beatmapCache.set(beatmapId, beatmap);
      }
      if (this.stopped || this.ctx !== ctx || expectedSeq !== this.selectionSeq) return;

      // A taiko/catch/mania map can't be played in another ruleset: no converted stats exist,
      // so show "—" instead of what-if numbers computed for the wrong mode.
      const playableInMode = !beatmap.mode || beatmap.mode === 'osu' || beatmap.mode === mode;

      const attrKey = `${beatmapId}:${mode}:`;
      let attrs = this.attrCache.get(attrKey);
      if (playableInMode)
        diagnostics.count(attrs ? 'cache.attributes.hit' : 'cache.attributes.miss');
      if (!attrs && playableInMode) {
        try {
          const attrRes = await this.apiRequest<{
            attributes?: {
              star_rating?: number;
              max_combo?: number;
              aim_difficulty?: number;
              speed_difficulty?: number;
              flashlight_difficulty?: number;
              slider_factor?: number;
              overall_difficulty?: number;
              approach_rate?: number;
              mono_stamina_factor?: number;
            };
          }>(`/beatmaps/${beatmapId}/attributes`, {
            method: 'POST',
            body: { ruleset: mode },
          });
          if (attrRes.attributes) {
            attrs = {
              starRating: attrRes.attributes.star_rating ?? beatmap.difficulty_rating,
              maxCombo: attrRes.attributes.max_combo ?? beatmap.max_combo ?? 500,
              aimDifficulty: attrRes.attributes.aim_difficulty,
              speedDifficulty: attrRes.attributes.speed_difficulty,
              flashlightDifficulty: attrRes.attributes.flashlight_difficulty,
              sliderFactor: attrRes.attributes.slider_factor,
              monoStaminaFactor: attrRes.attributes.mono_stamina_factor,
              overallDifficulty: attrRes.attributes.overall_difficulty ?? beatmap.accuracy,
              approachRate: attrRes.attributes.approach_rate ?? beatmap.ar,
              hitObjectCount:
                (beatmap.count_circles ?? 0) +
                  (beatmap.count_sliders ?? 0) +
                  (beatmap.count_spinners ?? 0) || undefined,
            };
            this.attrCache.set(attrKey, attrs);
          }
        } catch {
          // Fallback to beatmap base star rating
        }
      }
      if (
        this.stopped ||
        this.ctx !== ctx ||
        expectedSeq !== this.selectionSeq ||
        this.isStaleMode(ctx, mode)
      ) {
        return;
      }

      const fallbackAttrs: DifficultyAttributes = attrs ?? {
        starRating: beatmap.difficulty_rating,
        maxCombo: beatmap.max_combo ?? 500,
        overallDifficulty: beatmap.accuracy,
        approachRate: beatmap.ar,
        hitObjectCount:
          (beatmap.count_circles ?? 0) +
            (beatmap.count_sliders ?? 0) +
            (beatmap.count_spinners ?? 0) || undefined,
      };

      // Without ruleset attributes, a convert's star rating is unknown (the beatmap's own rating is
      // for its native mode), so only native-mode maps may fall back to it.
      const isNativeMode = !beatmap.mode || beatmap.mode === mode;
      const whatIf =
        playableInMode && (attrs || isNativeMode)
          ? diagnostics.time('pp.whatIfMs', () => calculateWhatIfPp(fallbackAttrs, mode))
          : null;
      diagnostics.count(whatIf ? 'pp.whatIfComputed' : 'pp.whatIfUnavailable');
      const coverUrl =
        beatmap.beatmapset?.covers?.['cover@2x'] ??
        beatmap.beatmapset?.covers?.cover ??
        beatmap.beatmapset?.covers?.list ??
        null;

      const mapState: CurrentMapState = {
        beatmapId: beatmap.id,
        beatmapSetId: beatmap.beatmapset_id,
        title: decodeHtmlEntities(beatmap.beatmapset?.title ?? `Beatmap #${beatmap.id}`),
        artist: decodeHtmlEntities(beatmap.beatmapset?.artist ?? 'Unknown Artist'),
        mapper: decodeHtmlEntities(beatmap.beatmapset?.creator ?? 'Unknown'),
        difficulty: decodeHtmlEntities(beatmap.version),
        coverUrl,
        mods: [],
        modRate: 1,
        // A convert without ruleset attributes has no known star rating in this mode.
        stars: attrs || isNativeMode ? fallbackAttrs.starRating : null,
        baseStars: beatmap.difficulty_rating,
        bpm: beatmap.bpm,
        ar: beatmap.ar,
        od: beatmap.accuracy,
        cs: beatmap.cs,
        hp: beatmap.drain,
        lengthSeconds: beatmap.total_length,
        status: beatmap.status,
        whatIf,
        source: 'api',
      };

      const identity = beatmapIdentityKey(mapState.artist, mapState.title, mapState.difficulty);
      const knownId = this.resolvedByIdentity.get(identity);
      this.resolvedByIdentity.set(
        identity,
        knownId === undefined || knownId === beatmap.id ? beatmap.id : AMBIGUOUS_IDENTITY,
      );
      ctx.stateStore.setCurrentMap(mapState);
    } catch {
      // Unranked/local maps stay on log-fallback text cleanly
    }
  }
}
