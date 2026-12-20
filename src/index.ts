import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigStore } from './core/config-store.js';
import { diagnostics } from './core/diagnostics.js';
import { CoachRunner } from './core/coach-runner.js';
import { HistoryStore } from './core/history-store.js';
import { buildCapabilitiesMatrix, StateStore } from './core/state-store.js';
import type { GameMode, GameModeSource, PublicConfig } from './core/types.js';
import { DemoProvider } from './providers/demo-provider.js';
import { LazerLogWatcher } from './providers/lazer-log-watcher.js';
import { beatmapIdentityKey, OsuApiProvider } from './providers/osu-api-provider.js';
import { RulesetWatcher, readLazerRuleset } from './providers/ruleset-watcher.js';
import { TosuProvider } from './providers/tosu-provider.js';
import { buildOverlayUrls, type RunningHttpServer, startHttpServer } from './server/http-server.js';
import { sanitizeError } from './server/security.js';

function readPackageVersion(rootDir: string): string {
  try {
    const raw = fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === 'string' && parsed.version.length > 0
      ? parsed.version
      : '0.1.0';
  } catch {
    return '0.1.0';
  }
}

export interface BootstrapResult {
  configStore: ConfigStore;
  historyStore: HistoryStore;
  stateStore: StateStore;
  server: RunningHttpServer;
  /** Switch the active ruleset live (no provider restart). Returns true if it changed. */
  switchGameMode: (mode: GameMode, source: GameModeSource) => boolean;
  shutdown: () => Promise<void>;
}

export async function bootstrap(rootDir: string = process.cwd()): Promise<BootstrapResult> {
  const configStore = new ConfigStore({ rootDir });
  const historyStore = new HistoryStore({
    filePath: path.join(rootDir, 'data', 'history.json'),
  });
  const initialConfig = configStore.getPublicConfig();

  // The active mode follows osu!lazer's selected ruleset (game.ini) when auto-detect is on,
  // otherwise the configured default. Providers read it through getEffectiveConfig().
  let activeMode: GameMode = initialConfig.osu.mode;
  let activeSource: GameModeSource = 'config';
  if (initialConfig.osu.autoDetectMode) {
    const detected = readLazerRuleset(path.join(configStore.resolveLazerDataDir(), 'game.ini'));
    if (detected) {
      activeMode = detected;
      activeSource = 'lazer';
    }
  }
  const getEffectiveConfig = (): PublicConfig => {
    const cfg = configStore.getPublicConfig();
    cfg.osu.mode = activeMode;
    return cfg;
  };

  const stateStore = new StateStore(initialConfig.overlay, activeMode, activeSource);
  const coachRunner = new CoachRunner({
    historyStore,
    stateStore,
    hasClientSecret: () => Boolean(configStore.getClientSecret()),
    modelsDir: path.join(rootDir, 'data', 'models'),
  });
  const stopCoach = coachRunner.start();

  if (initialConfig.diagnostics.enabled) {
    diagnostics.start({
      filePath: path.join(rootDir, 'data', 'logs', 'metrics.jsonl'),
      intervalSeconds: initialConfig.diagnostics.intervalSeconds,
    });
  }
  diagnostics.gauge('gameMode', () => stateStore.getState().gameMode);
  diagnostics.gauge('screenState', () => stateStore.getState().screenState);
  diagnostics.gauge('lazerRunning', () => stateStore.getState().lazerRunning);
  diagnostics.gauge('appMode', () => stateStore.getState().mode);
  const unsubscribeEmitCounter = stateStore.subscribe(() => diagnostics.count('state.emits'));

  stateStore.setCapabilities(
    buildCapabilitiesMatrix({
      tosuEnabled: initialConfig.tosu.enabled,
      tosuConnected: false,
    }),
  );

  let demoProvider: DemoProvider | null = null;
  let apiProvider: OsuApiProvider | null = null;
  let logWatcher: LazerLogWatcher | null = null;
  let tosuProvider: TosuProvider | null = null;
  let rulesetWatcher: RulesetWatcher | null = null;

  const switchGameMode = (mode: GameMode, source: GameModeSource): boolean => {
    const isAutomatic = source === 'lazer' || source === 'score';
    if (isAutomatic && !configStore.getConfig().osu.autoDetectMode) return false;
    activeMode = mode;
    activeSource = source;
    const previous = stateStore.getState().gameMode;
    const changed = stateStore.switchGameMode(mode, source);
    if (changed) {
      diagnostics.event('mode-switch', { from: previous, to: mode, source });
      apiProvider?.onGameModeChanged();
      void demoProvider?.refresh();
    }
    return changed;
  };

  const startRulesetWatcher = () => {
    rulesetWatcher?.stop();
    rulesetWatcher = new RulesetWatcher({
      dataDir: configStore.resolveLazerDataDir(),
      onRuleset: (mode) => {
        switchGameMode(mode, 'lazer');
      },
    });
    rulesetWatcher.start();
  };

  /** After a config save: follow osu!lazer if auto-detect is on and known, else the saved default. */
  const reconcileGameMode = () => {
    const cfg = configStore.getConfig();
    const lazerMode = cfg.osu.autoDetectMode ? rulesetWatcher?.getCurrent() : null;
    if (lazerMode) switchGameMode(lazerMode, 'lazer');
    else switchGameMode(cfg.osu.mode, 'config');
  };

  const stopProviders = async () => {
    if (tosuProvider) {
      await tosuProvider.stop();
      tosuProvider = null;
    }
    if (logWatcher) {
      logWatcher.stop();
      logWatcher = null;
    }
    if (apiProvider) {
      await apiProvider.stop();
      apiProvider = null;
    }
    if (demoProvider) {
      await demoProvider.stop();
      demoProvider = null;
    }
  };

  const startProviders = async () => {
    diagnostics.count('providers.starts');
    await stopProviders();
    const ctx = {
      getConfig: getEffectiveConfig,
      stateStore,
    };

    if (configStore.hasCredentials()) {
      apiProvider = new OsuApiProvider({
        historyStore,
        getClientSecret: () => configStore.getClientSecret(),
        userAgent: `osuLiveTrack/${readPackageVersion(rootDir)}`,
        onRulesetDetected: (mode) => {
          switchGameMode(mode, 'score');
        },
        onPostStartScore: (input) => {
          coachRunner.notePostStartScore(input);
        },
      });
      await apiProvider.start(ctx);

      logWatcher = new LazerLogWatcher({
        logsDir: configStore.resolveLogsPath(),
        callbacks: {
          onScreenState: (screenState, lazerRunning) => {
            stateStore.setScreenState(screenState, lazerRunning);
          },
          onBeatmapId: (beatmapId) => {
            apiProvider?.onBeatmapSelected(beatmapId);
          },
          onBeatmapFallback: (info) => {
            const current = stateStore.getState().currentMap;
            // Several difficulties share this log name (e.g. `[4K] Hard` / `[7K] Hard`): it can't
            // tell them apart, so show the log text and let the beatmap id from the network log
            // (pending or arriving) resolve the real map.
            const ambiguous = apiProvider?.isAmbiguousLogName(info) ?? false;
            // Already showing this map with full data: nothing to do (no flicker).
            if (
              !ambiguous &&
              current &&
              current.source === 'api' &&
              beatmapIdentityKey(current.artist, current.title, current.difficulty) ===
                beatmapIdentityKey(info.artist, info.title, info.difficulty)
            ) {
              return;
            }
            // Seen before this run: show cached API data immediately.
            if (!ambiguous && apiProvider?.tryResolveFromLogName(info)) return;
            if (!ambiguous) apiProvider?.cancelPendingBeatmap();
            stateStore.setCurrentMap({
              beatmapId: null,
              beatmapSetId: null,
              title: info.title,
              artist: info.artist,
              mapper: info.mapper,
              difficulty: info.difficulty,
              coverUrl: null,
              mods: [],
              modRate: 1,
              stars: null,
              baseStars: null,
              bpm: null,
              ar: null,
              od: null,
              cs: null,
              hp: null,
              lengthSeconds: null,
              status: 'local',
              whatIf: null,
              source: 'log',
            });
          },
          onScoreSubmitted: (scoreId) => {
            diagnostics.event('score-submitted', { gameMode: activeMode });
            apiProvider?.onScoreSubmitted(scoreId);
          },
          onStatus: (logStatus) => {
            stateStore.setConnection({ logStatus });
          },
        },
      });
      logWatcher.start();

      tosuProvider = new TosuProvider();
      await tosuProvider.start(ctx);
    } else {
      demoProvider = new DemoProvider();
      await demoProvider.start(ctx);
    }
  };

  startRulesetWatcher();
  await startProviders();

  const version = readPackageVersion(rootDir);
  let lastUsername = configStore.getConfig().osu.username;
  const server = await startHttpServer({
    configStore,
    historyStore,
    stateStore,
    version,
    webDir: path.join(rootDir, 'web'),
    onRefresh: async () => {
      if (apiProvider) await apiProvider.refresh();
      else if (demoProvider) await demoProvider.refresh();
    },
    onConfigUpdated: async () => {
      // Another player: cached stats for other modes belong to the previous account.
      const username = configStore.getConfig().osu.username;
      if (username !== lastUsername) {
        lastUsername = username;
        stateStore.clearModeCache();
      }
      startRulesetWatcher();
      await startProviders();
      reconcileGameMode();
    },
    onGameModeChange: (mode) => {
      switchGameMode(mode, 'manual');
    },
    onCoachPoll: () => {
      coachRunner.markCoachPoll();
    },
  });

  const shutdown = async () => {
    rulesetWatcher?.stop();
    await server.close();
    await stopProviders();
    stopCoach();
    unsubscribeEmitCounter();
    diagnostics.stop();
  };

  return { configStore, historyStore, stateStore, server, switchGameMode, shutdown };
}

const GAME_MODE_LABELS: Record<GameMode, string> = {
  osu: 'osu!standard',
  taiko: 'osu!taiko',
  fruits: 'osu!catch',
  mania: 'osu!mania',
};

const GAME_MODE_SOURCE_LABELS: Record<GameModeSource, string> = {
  config: 'from config',
  lazer: 'following osu!lazer',
  score: 'from last score',
  manual: 'set manually',
};

export function formatStartupBanner(options: {
  version: string;
  mode: 'demo' | 'live';
  gameMode?: GameMode;
  gameModeSource?: GameModeSource;
  host: string;
  port: number;
  connection: {
    apiStatus: string;
    logStatus: string;
    tosuStatus: string;
  };
}): string {
  const urls = buildOverlayUrls(options.host, options.port);
  const lines = [
    `osuLiveTrack v${options.version} (mode: ${options.mode})`,
    `Dashboard:            ${urls.dashboard}`,
    `No handcam (462x540): ${urls.noHandcam}`,
    `Handcam (462x256):    ${urls.handcam}`,
    ...(options.gameMode
      ? [
          `Game mode:            ${GAME_MODE_LABELS[options.gameMode]} (${GAME_MODE_SOURCE_LABELS[options.gameModeSource ?? 'config']})`,
        ]
      : []),
    `Status:               API ${options.connection.apiStatus} | logs ${options.connection.logStatus} | tosu ${options.connection.tosuStatus}`,
  ];
  return lines.join('\n');
}

export function openUrl(url: string, platform: NodeJS.Platform = process.platform): void {
  try {
    let command = 'xdg-open';
    let args = [url];
    if (platform === 'darwin') {
      command = 'open';
      args = [url];
    } else if (platform === 'win32') {
      command = 'cmd';
      args = ['/c', 'start', '', url];
    }
    const child = spawn(command, args, {
      detached: true,
      stdio: 'ignore',
    });
    child.on('error', () => {});
    child.unref();
  } catch {
    // Ignore browser launch errors in headless environments
  }
}

export async function runCli(
  argv: string[] = process.argv.slice(2),
  rootDir: string = process.cwd(),
): Promise<BootstrapResult> {
  const app = await bootstrap(rootDir);
  const state = app.stateStore.getState();
  const banner = formatStartupBanner({
    version: readPackageVersion(rootDir),
    mode: state.mode,
    gameMode: state.gameMode,
    gameModeSource: state.gameModeSource,
    host: app.server.host,
    port: app.server.port,
    connection: state.connection,
  });
  console.log(banner);

  // --open-if-unconfigured (used by the double-click launchers): open the dashboard on first
  // run so credentials can be entered there, but stay out of the way once set up.
  const openIfUnconfigured =
    argv.includes('--open-if-unconfigured') && !app.configStore.hasCredentials();
  if (argv.includes('--open') || openIfUnconfigured) {
    openUrl(buildOverlayUrls(app.server.host, app.server.port).dashboard);
  }

  let shuttingDown = false;
  const handleSignal = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      await app.shutdown();
    } finally {
      process.exit(0);
    }
  };

  process.once('SIGINT', () => void handleSignal());
  process.once('SIGTERM', () => void handleSignal());
  process.on('unhandledRejection', (err) => {
    console.error(
      'Unhandled rejection:',
      sanitizeError(err, [app.configStore.getClientSecret(), app.server.adminToken]),
    );
  });

  return app;
}

const entryArg = process.argv[1];
let isMain = false;
if (entryArg) {
  try {
    isMain =
      fs.realpathSync(path.resolve(entryArg)) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    isMain = false;
  }
}
if (isMain) {
  await runCli(process.argv.slice(2));
}
