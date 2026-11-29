import {
  type CapabilitiesMatrix,
  type CurrentMapState,
  type GameMode,
  type LivePlayState,
  type OverlayDisplayConfig,
  type PlaySummary,
  type ScreenState,
  TRACKER_STATE_SCHEMA_VERSION,
  type TrackerState,
} from './types.js';

export type StateListener = (state: TrackerState) => void;

export function createEmptyLivePlay(): LivePlayState {
  return {
    active: false,
    accuracy: null,
    combo: null,
    maxCombo: null,
    currentPp: null,
    ppIfFc: null,
    ppIfSs: null,
    hits: null,
    grade: null,
    progressPct: null,
    unstableRate: null,
    mods: [],
    source: 'api',
  };
}

export function buildCapabilitiesMatrix(options: {
  platform?: NodeJS.Platform;
  tosuEnabled: boolean;
  tosuConnected: boolean;
}): CapabilitiesMatrix {
  const platform = options.platform ?? process.platform;
  const isMac = platform === 'darwin';

  let liveReason = 'Enable tosu in settings (Windows/Linux only) for live mid-song PP and combo.';
  if (isMac) {
    liveReason =
      'macOS blocks cross-process RAM inspection under SIP/Hardened Runtime; mid-song live PP/combo show —.';
  } else if (options.tosuEnabled && options.tosuConnected) {
    liveReason = 'Connected to local tosu WebSocket v2.';
  } else if (options.tosuEnabled) {
    liveReason = 'tosu enabled, waiting for local tosu WebSocket connection.';
  }

  return {
    platform,
    baselineLogsApi: {
      available: true,
      reason: 'osu!lazer local log tailing + osu! API v2 work on all desktop platforms.',
    },
    whatIfPp: {
      available: true,
      engine: 'osu-api-attributes',
      reason: 'Computes 95/98/99/100% what-if PP from beatmap difficulty attributes.',
    },
    liveInPlay: {
      available: !isMac && options.tosuEnabled && options.tosuConnected,
      provider: isMac ? 'none' : 'tosu',
      reason: liveReason,
    },
  };
}

export class StateStore {
  private state: TrackerState;
  private readonly listeners = new Set<StateListener>();

  constructor(initialDisplayConfig: OverlayDisplayConfig, gameMode: GameMode = 'osu') {
    const nowIso = new Date().toISOString();
    this.state = {
      schemaVersion: TRACKER_STATE_SCHEMA_VERSION,
      mode: 'demo',
      gameMode,
      profile: {
        userId: null,
        username: 'Player',
        avatarUrl: null,
        countryCode: null,
        globalRank: null,
        countryRank: null,
        pp: null,
        accuracy: null,
        playCount: null,
        source: 'demo',
      },
      rankHistory: {
        days: initialDisplayConfig.days,
        delta: 0,
        bars: [],
        source: 'demo',
      },
      screenState: 'IDLE',
      lazerRunning: false,
      currentMap: null,
      live: createEmptyLivePlay(),
      lastPlay: null,
      recentBest: null,
      session: {
        startedAt: nowIso,
        lastActivityAt: nowIso,
        startRank: null,
        startCountryRank: null,
        startPp: null,
        rankDelta: 0,
        countryRankDelta: 0,
        ppDelta: 0,
        playCount: 0,
        passes: 0,
        fails: 0,
        bestPlay: null,
      },
      displayConfig: structuredClone(initialDisplayConfig),
      capabilities: buildCapabilitiesMatrix({
        tosuEnabled: false,
        tosuConnected: false,
      }),
      connection: {
        apiStatus: 'unconfigured',
        logStatus: 'waiting',
        tosuStatus: 'disabled',
        lastSyncedAt: null,
        lastError: null,
      },
      updatedAt: nowIso,
    };
  }

  getState(): TrackerState {
    return structuredClone(this.state);
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    this.state.updatedAt = new Date().toISOString();
    const snapshot = this.getState();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  replaceState(updater: (prev: TrackerState) => TrackerState): void {
    this.state = updater(this.getState());
    this.emit();
  }

  patchState(patch: Partial<TrackerState>): void {
    this.state = {
      ...this.state,
      ...patch,
    };
    this.emit();
  }

  setDisplayConfig(displayConfig: OverlayDisplayConfig): void {
    this.state.displayConfig = structuredClone(displayConfig);
    this.state.rankHistory.days = displayConfig.days;
    this.emit();
  }

  setScreenState(screenState: ScreenState, lazerRunning: boolean): void {
    const changed =
      this.state.screenState !== screenState || this.state.lazerRunning !== lazerRunning;
    if (!changed) return;
    this.state.screenState = screenState;
    this.state.lazerRunning = lazerRunning;
    if (screenState !== 'PLAYING' && this.state.live.active) {
      this.state.live = {
        ...this.state.live,
        active: false,
      };
    }
    this.emit();
  }

  setCurrentMap(currentMap: CurrentMapState | null): void {
    this.state.currentMap = currentMap ? structuredClone(currentMap) : null;
    this.emit();
  }

  setLivePlay(live: LivePlayState): void {
    this.state.live = structuredClone(live);
    this.emit();
  }

  setLastPlay(lastPlay: PlaySummary | null): void {
    this.state.lastPlay = lastPlay ? structuredClone(lastPlay) : null;
    this.emit();
  }

  setCapabilities(capabilities: CapabilitiesMatrix): void {
    this.state.capabilities = structuredClone(capabilities);
    this.emit();
  }

  setConnection(patch: Partial<TrackerState['connection']>): void {
    this.state.connection = {
      ...this.state.connection,
      ...patch,
    };
    this.emit();
  }
}
