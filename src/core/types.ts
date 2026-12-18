export const TRACKER_STATE_SCHEMA_VERSION = 2;

export const SLOT_DEFAULTS = {
  w: 462,
  h: 540,
  compactW: 462,
  compactH: 256,
  wideW: 640,
  wideH: 200,
  minW: 240,
  minH: 48,
  maxW: 1920,
  maxH: 1080,
} as const;

export type GameMode = 'osu' | 'taiko' | 'fruits' | 'mania';
export const GAME_MODES: readonly GameMode[] = ['osu', 'taiko', 'fruits', 'mania'] as const;
/** Where the active game mode came from: saved config, osu!lazer's selected ruleset, a submitted score, or a manual dashboard switch. */
export type GameModeSource = 'config' | 'lazer' | 'score' | 'manual';

export function isGameMode(value: unknown): value is GameMode {
  return typeof value === 'string' && (GAME_MODES as readonly string[]).includes(value);
}
export type ScreenState = 'IDLE' | 'BROWSING' | 'PLAYING' | 'RESULTS';
export type ThemePreset = 'vidoxlabs' | 'dark-glass' | 'osu-pink' | 'minimal-transparent';
export type OverlayLayout = 'slot' | 'slot-compact' | 'wide' | 'compact' | 'minimal';
export type PanelId = 'now-playing' | 'live' | 'session' | 'recent-best' | 'rank-graph';
export type DataSource = 'api' | 'log' | 'tosu' | 'calc' | 'demo';
export type RankUnits = 'short' | 'exact';

export interface HitCounts {
  count300: number | null;
  count100: number | null;
  count50: number | null;
  countMiss: number | null;
  countGeki: number | null;
  countKatu: number | null;
}

export interface WhatIfPp {
  acc95: number;
  acc98: number;
  acc99: number;
  acc100: number;
  source: DataSource;
}

export interface RankBarPoint {
  date: string;
  label: string;
  rank: number;
  heightPct: number;
  isToday: boolean;
}

export interface CurrentMapState {
  beatmapId: number | null;
  beatmapSetId: number | null;
  title: string;
  artist: string;
  mapper: string;
  difficulty: string;
  coverUrl: string | null;
  mods: string[];
  modRate: number | null;
  stars: number | null;
  baseStars: number | null;
  bpm: number | null;
  ar: number | null;
  od: number | null;
  cs: number | null;
  hp: number | null;
  lengthSeconds: number | null;
  status: string | null;
  whatIf: WhatIfPp | null;
  source: DataSource;
}

export interface LivePlayState {
  active: boolean;
  accuracy: number | null;
  combo: number | null;
  maxCombo: number | null;
  currentPp: number | null;
  ppIfFc: number | null;
  ppIfSs: number | null;
  hits: HitCounts | null;
  grade: string | null;
  progressPct: number | null;
  unstableRate: number | null;
  mods: string[];
  source: DataSource;
}

export interface StoredPlay {
  scoreId: string;
  beatmapId: number | null;
  title: string;
  difficulty: string;
  difficultyRating: number | null;
  approachRate: number | null;
  aimDifficulty: number | null;
  speedDifficulty: number | null;
  grade: string;
  passed: boolean;
  accuracy: number;
  pp: number | null;
  mods: string[];
  combo: number | null;
  hits: HitCounts | null;
  playedAt: string;
}

export interface PlaySummary {
  scoreId: number | string;
  beatmapTitle: string;
  difficulty: string;
  grade: string;
  passed: boolean;
  accuracy: number;
  pp: number | null;
  ppIfFc: number | null;
  score: number;
  combo: number;
  maxCombo: number | null;
  mods: string[];
  hits: HitCounts | null;
  isPersonalBest: boolean;
  playedAt: string;
  source: DataSource;
}

export interface SessionBestPlay {
  beatmapTitle: string;
  difficulty: string;
  grade: string;
  pp: number | null;
  accuracy: number;
  mods: string[];
}

export interface SessionState {
  startedAt: string;
  lastActivityAt: string;
  startRank: number | null;
  startCountryRank: number | null;
  startPp: number | null;
  rankDelta: number;
  countryRankDelta: number;
  ppDelta: number;
  playCount: number;
  passes: number;
  fails: number;
  bestPlay: SessionBestPlay | null;
}

export interface OverlayDisplayConfig {
  theme: ThemePreset;
  layout: OverlayLayout;
  w: number;
  h: number;
  scale: number;
  accent: string;
  accent2: string;
  radius: number;
  opacity: number;
  glass: boolean;
  days: 7 | 14 | 30;
  panels: PanelId[];
  order: PanelId[];
  showMods: boolean;
  showHitCounts: boolean;
  showPpIfFc: boolean;
  compactWhenIdle: boolean;
  recentBestCount: number;
  units: RankUnits;
}

export interface CapabilitiesMatrix {
  platform: string;
  baselineLogsApi: {
    available: boolean;
    reason: string;
  };
  whatIfPp: {
    available: boolean;
    engine: string;
    reason: string;
  };
  liveInPlay: {
    available: boolean;
    provider: string;
    reason: string;
  };
}

export interface TrackerState {
  schemaVersion: number;
  mode: 'live' | 'demo';
  gameMode: GameMode;
  gameModeSource: GameModeSource;
  profile: {
    userId: number | null;
    username: string;
    avatarUrl: string | null;
    countryCode: string | null;
    globalRank: number | null;
    countryRank: number | null;
    pp: number | null;
    accuracy: number | null;
    playCount: number | null;
    source: DataSource;
  };
  rankHistory: {
    days: 7 | 14 | 30;
    delta: number;
    bars: RankBarPoint[];
    source: DataSource;
  };
  screenState: ScreenState;
  lazerRunning: boolean;
  currentMap: CurrentMapState | null;
  live: LivePlayState;
  lastPlay: PlaySummary | null;
  recentBest: PlaySummary | null;
  session: SessionState;
  displayConfig: OverlayDisplayConfig;
  capabilities: CapabilitiesMatrix;
  connection: {
    apiStatus: 'ok' | 'unconfigured' | 'error' | 'demo';
    logStatus: 'watching' | 'waiting' | 'not-found';
    tosuStatus: 'connected' | 'disconnected' | 'disabled' | 'unsupported';
    lastSyncedAt: string | null;
    lastError: string | null;
  };
  updatedAt: string;
}

export interface AppConfig {
  osu: {
    username: string;
    mode: GameMode;
    autoDetectMode: boolean;
    clientId: string;
  };
  lazer: {
    logsPath: string;
  };
  tosu: {
    enabled: boolean;
    url: string;
  };
  server: {
    host: string;
    port: number;
    pollIntervalSeconds: number;
  };
  overlay: OverlayDisplayConfig;
  session: {
    autoResetAfterIdleMinutes: number;
  };
  diagnostics: {
    enabled: boolean;
    intervalSeconds: number;
  };
}

export interface PublicConfig extends AppConfig {
  hasClientSecret: boolean;
  detectedLogsPath: string;
}
