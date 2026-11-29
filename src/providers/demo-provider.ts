import { addLocalDays, computeInvertedHeights, formatLocalDateKey } from '../core/history-store.js';
import type { CurrentMapState, PlaySummary, RankBarPoint, ScreenState } from '../core/types.js';
import type { DataProvider, ProviderContext } from './types.js';

interface DemoTrack {
  beatmapId: number;
  beatmapSetId: number;
  title: string;
  artist: string;
  mapper: string;
  difficulty: string;
  mods: string[];
  stars: number;
  bpm: number;
  ar: number;
  od: number;
  cs: number;
  hp: number;
  lengthSeconds: number;
  maxCombo: number;
  whatIf: { acc95: number; acc98: number; acc99: number; acc100: number };
}

const DEMO_TRACKS: DemoTrack[] = [
  {
    beatmapId: 4767840,
    beatmapSetId: 1670325,
    title: 'Split EX (Instrumental Ver.)',
    artist: 'Ardolf',
    mapper: 'Ixcors',
    difficulty: "HIMITSU'S INSANE",
    mods: ['HD'],
    stars: 5.42,
    bpm: 180,
    ar: 9.2,
    od: 8.3,
    cs: 4.0,
    hp: 6.0,
    lengthSeconds: 138,
    maxCombo: 642,
    whatIf: { acc95: 178, acc98: 204, acc99: 219, acc100: 238 },
  },
  {
    beatmapId: 3928114,
    beatmapSetId: 1894412,
    title: 'Stellar Horizon',
    artist: 'Camellia',
    mapper: 'Sotarks',
    difficulty: 'Beyond',
    mods: [],
    stars: 6.18,
    bpm: 196,
    ar: 9.5,
    od: 8.8,
    cs: 4.2,
    hp: 6.2,
    lengthSeconds: 164,
    maxCombo: 912,
    whatIf: { acc95: 245, acc98: 282, acc99: 304, acc100: 332 },
  },
];

const DEMO_RANKS_30D = [
  45120, 44980, 45010, 44840, 44710, 44590, 44420, 44380, 44210, 44090, 43960, 43880, 43740, 43690,
  43520, 43490, 43550, 43420, 43310, 43260, 43180, 43050, 42990, 43420, 43190, 42960, 43050, 42640,
  42390, 42180,
];

export interface DemoProviderOptions {
  tickMs?: number;
}

export class DemoProvider implements DataProvider {
  readonly name = 'demo';
  private readonly tickMs: number;
  private ctx: ProviderContext | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private tickIndex = 0;
  private trackIndex = 0;
  private rankOffset = 0;
  private ppTotal = 4812.4;
  private sessionPpDelta = 18.4;
  private sessionRankDelta = 142;
  private playCount = 6;
  private passes = 5;
  private fails = 1;

  constructor(options: DemoProviderOptions = {}) {
    this.tickMs = options.tickMs ?? 1000;
  }

  async start(ctx: ProviderContext): Promise<void> {
    this.ctx = ctx;
    this.tickIndex = 0;
    this.applyTick();

    if (this.tickMs > 0) {
      this.timer = setInterval(() => {
        this.step();
      }, this.tickMs);
      this.timer.unref?.();
    }
  }

  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.ctx = null;
  }

  async refresh(): Promise<void> {
    this.applyTick();
  }

  step(): void {
    this.tickIndex += 1;
    // Scripted 14-tick cycle: 0-1 browsing, 2-10 playing (combo climbs), 11-13 results
    if (this.tickIndex >= 14) {
      this.tickIndex = 0;
      this.trackIndex = (this.trackIndex + 1) % DEMO_TRACKS.length;
    }
    this.applyTick();
  }

  private buildRankBars(days: 7 | 14 | 30): { bars: RankBarPoint[]; delta: number } {
    const now = new Date();
    const slice = DEMO_RANKS_30D.slice(-days);
    const adjusted = slice.map((r, idx) => (idx === slice.length - 1 ? r - this.rankOffset : r));
    const heights = computeInvertedHeights(adjusted);
    const formatter =
      days === 7
        ? new Intl.DateTimeFormat('en-US', { weekday: 'short' })
        : new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });

    const bars: RankBarPoint[] = adjusted.map((rank, index) => {
      const offset = adjusted.length - 1 - index;
      const dateObj = addLocalDays(now, -offset);
      const isToday = offset === 0;
      return {
        date: formatLocalDateKey(dateObj),
        label: isToday ? 'Today' : formatter.format(dateObj),
        rank,
        heightPct: heights[index] ?? 60,
        isToday,
      };
    });

    const first = bars[0]?.rank ?? 0;
    const last = bars[bars.length - 1]?.rank ?? first;
    return { bars, delta: first - last };
  }

  private toCurrentMap(track: DemoTrack): CurrentMapState {
    return {
      beatmapId: track.beatmapId,
      beatmapSetId: track.beatmapSetId,
      title: track.title,
      artist: track.artist,
      mapper: track.mapper,
      difficulty: track.difficulty,
      coverUrl: null,
      mods: [...track.mods],
      modRate: 1,
      stars: track.stars,
      baseStars: track.stars,
      bpm: track.bpm,
      ar: track.ar,
      od: track.od,
      cs: track.cs,
      hp: track.hp,
      lengthSeconds: track.lengthSeconds,
      status: 'ranked',
      whatIf: {
        ...track.whatIf,
        source: 'demo',
      },
      source: 'demo',
    };
  }

  private applyTick(): void {
    if (!this.ctx) return;
    const config = this.ctx.getConfig();
    const track = DEMO_TRACKS[this.trackIndex] ?? DEMO_TRACKS[0];
    if (!track) return;

    let screenState: ScreenState = 'BROWSING';
    let liveActive = false;
    let progress = 0;

    if (this.tickIndex >= 2 && this.tickIndex <= 10) {
      screenState = 'PLAYING';
      liveActive = true;
      progress = (this.tickIndex - 1) / 9;
    } else if (this.tickIndex >= 11) {
      screenState = 'RESULTS';
      if (this.tickIndex === 11) {
        this.playCount += 1;
        this.passes += 1;
        this.ppTotal = Math.round((this.ppTotal + 4.2) * 100) / 100;
        this.sessionPpDelta = Math.round((this.sessionPpDelta + 4.2) * 100) / 100;
        this.rankOffset += 18;
        this.sessionRankDelta += 18;
      }
    }

    const combo = liveActive ? Math.round(track.maxCombo * progress) : null;
    const accuracy = liveActive ? Math.round((97.4 + progress * 1.15) * 100) / 100 : null;
    const currentPp = liveActive ? Math.round(track.whatIf.acc98 * (0.25 + progress * 0.75)) : null;
    const count300 = liveActive ? Math.round(320 * progress) : null;
    const count100 = liveActive ? Math.max(0, Math.round(8 * progress)) : null;
    const countMiss = liveActive ? (progress > 0.6 ? 1 : 0) : null;
    const grade = liveActive ? (countMiss === 0 ? 'S' : 'A') : null;

    const { bars, delta } = this.buildRankBars(config.overlay.days);
    const currentRank = (DEMO_RANKS_30D[DEMO_RANKS_30D.length - 1] ?? 42180) - this.rankOffset;

    const lastPlay: PlaySummary = {
      scoreId: `demo-${this.playCount}`,
      beatmapTitle: track.title,
      difficulty: track.difficulty,
      grade: 'S',
      passed: true,
      accuracy: 98.42,
      pp: 142.3,
      ppIfFc: 158.1,
      score: 913087,
      combo: 512,
      maxCombo: track.maxCombo,
      mods: ['HD'],
      hits: {
        count300: 412,
        count100: 9,
        count50: 1,
        countMiss: 0,
        countGeki: null,
        countKatu: null,
      },
      isPersonalBest: true,
      playedAt: new Date().toISOString(),
      source: 'demo',
    };

    const recentBest: PlaySummary = {
      scoreId: 'demo-best',
      beatmapTitle: 'Stellar Horizon',
      difficulty: 'Beyond',
      grade: 'S',
      passed: true,
      accuracy: 98.91,
      pp: 298.6,
      ppIfFc: 298.6,
      score: 984120,
      combo: 912,
      maxCombo: 912,
      mods: [],
      hits: {
        count300: 618,
        count100: 10,
        count50: 0,
        countMiss: 0,
        countGeki: null,
        countKatu: null,
      },
      isPersonalBest: true,
      playedAt: new Date().toISOString(),
      source: 'demo',
    };

    const nowIso = new Date().toISOString();
    this.ctx.stateStore.replaceState((prev) => ({
      ...prev,
      mode: 'demo',
      gameMode: config.osu.mode,
      profile: {
        userId: 0,
        username:
          config.osu.username && config.osu.username !== 'YOUR_OSU_USERNAME'
            ? config.osu.username
            : 'DemoPlayer',
        avatarUrl: null,
        countryCode: 'US',
        globalRank: currentRank,
        countryRank: Math.round(currentRank * 0.16),
        pp: this.ppTotal,
        accuracy: 98.36,
        playCount: 14820 + this.playCount,
        source: 'demo',
      },
      rankHistory: {
        days: config.overlay.days,
        delta,
        bars,
        source: 'demo',
      },
      screenState,
      lazerRunning: true,
      currentMap: this.toCurrentMap(track),
      live: {
        active: liveActive,
        accuracy,
        combo,
        maxCombo: liveActive ? track.maxCombo : null,
        currentPp,
        ppIfFc: liveActive ? track.whatIf.acc98 : null,
        ppIfSs: liveActive ? track.whatIf.acc100 : null,
        hits: liveActive
          ? {
              count300,
              count100,
              count50: 0,
              countMiss,
              countGeki: null,
              countKatu: null,
            }
          : null,
        grade,
        progressPct: liveActive ? Math.round(progress * 100) : null,
        unstableRate: liveActive ? 84.2 : null,
        mods: [...track.mods],
        source: 'demo',
      },
      lastPlay,
      recentBest,
      session: {
        startedAt: prev.session.startedAt,
        lastActivityAt: nowIso,
        startRank: currentRank + this.sessionRankDelta,
        startCountryRank: Math.round((currentRank + this.sessionRankDelta) * 0.16),
        startPp: Math.round((this.ppTotal - this.sessionPpDelta) * 100) / 100,
        rankDelta: this.sessionRankDelta,
        countryRankDelta: Math.round(this.sessionRankDelta * 0.16),
        ppDelta: this.sessionPpDelta,
        playCount: this.playCount,
        passes: this.passes,
        fails: this.fails,
        bestPlay: {
          beatmapTitle: lastPlay.beatmapTitle,
          difficulty: lastPlay.difficulty,
          grade: lastPlay.grade,
          pp: lastPlay.pp,
          accuracy: lastPlay.accuracy,
          mods: [...lastPlay.mods],
        },
      },
      displayConfig: structuredClone(config.overlay),
      connection: {
        apiStatus: 'demo',
        logStatus: 'waiting',
        tosuStatus: config.tosu.enabled ? 'disconnected' : 'disabled',
        lastSyncedAt: nowIso,
        lastError: null,
      },
    }));
  }
}
