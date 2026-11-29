import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigStore } from './core/config-store.js';
import { HistoryStore } from './core/history-store.js';
import { buildCapabilitiesMatrix, StateStore } from './core/state-store.js';
import { DemoProvider } from './providers/demo-provider.js';
import { LazerLogWatcher } from './providers/lazer-log-watcher.js';
import { OsuApiProvider } from './providers/osu-api-provider.js';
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

export async function bootstrap(rootDir: string = process.cwd()): Promise<{
  configStore: ConfigStore;
  historyStore: HistoryStore;
  stateStore: StateStore;
  server: RunningHttpServer;
  shutdown: () => Promise<void>;
}> {
  const configStore = new ConfigStore({ rootDir });
  const historyStore = new HistoryStore({
    filePath: path.join(rootDir, 'data', 'history.json'),
  });
  const initialConfig = configStore.getPublicConfig();
  const stateStore = new StateStore(initialConfig.overlay, initialConfig.osu.mode);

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
    await stopProviders();
    const ctx = {
      getConfig: () => configStore.getPublicConfig(),
      stateStore,
    };

    if (configStore.hasCredentials()) {
      apiProvider = new OsuApiProvider({
        historyStore,
        getClientSecret: () => configStore.getClientSecret(),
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
            apiProvider?.cancelPendingBeatmap();
            const current = stateStore.getState().currentMap;
            if (
              current &&
              current.source === 'api' &&
              current.title === info.title &&
              current.difficulty === info.difficulty
            ) {
              return;
            }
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
          onScoreSubmitted: () => {
            apiProvider?.onScoreSubmitted();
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

  await startProviders();

  const version = readPackageVersion(rootDir);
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
      await startProviders();
    },
  });

  const shutdown = async () => {
    await server.close();
    await stopProviders();
  };

  return { configStore, historyStore, stateStore, server, shutdown };
}

export function formatStartupBanner(options: {
  version: string;
  mode: 'demo' | 'live';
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
): Promise<{
  configStore: ConfigStore;
  historyStore: HistoryStore;
  stateStore: StateStore;
  server: RunningHttpServer;
  shutdown: () => Promise<void>;
}> {
  const app = await bootstrap(rootDir);
  const state = app.stateStore.getState();
  const banner = formatStartupBanner({
    version: readPackageVersion(rootDir),
    mode: state.mode,
    host: app.server.host,
    port: app.server.port,
    connection: state.connection,
  });
  console.log(banner);

  if (argv.includes('--open')) {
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
