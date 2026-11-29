import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ConfigStore } from './core/config-store.js';
import { HistoryStore } from './core/history-store.js';
import { buildCapabilitiesMatrix, StateStore } from './core/state-store.js';
import { DemoProvider } from './providers/demo-provider.js';
import { LazerLogWatcher } from './providers/lazer-log-watcher.js';
import { OsuApiProvider } from './providers/osu-api-provider.js';
import { TosuProvider } from './providers/tosu-provider.js';
import { type RunningHttpServer, startHttpServer } from './server/http-server.js';
import { sanitizeError } from './server/security.js';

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

  const server = await startHttpServer({
    configStore,
    historyStore,
    stateStore,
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

const entryArg = process.argv[1];
const isMain = entryArg ? import.meta.url === pathToFileURL(path.resolve(entryArg)).href : false;
if (isMain) {
  const app = await bootstrap();
  console.log(`osuLiveTrack listening at http://${app.server.host}:${app.server.port}/`);
  process.on('unhandledRejection', (err) => {
    console.error(
      'Unhandled rejection:',
      sanitizeError(err, [app.configStore.getClientSecret(), app.server.adminToken]),
    );
  });
  const handleSignal = async () => {
    await app.shutdown();
    process.exit(0);
  };
  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);
}
