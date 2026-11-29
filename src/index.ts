import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ConfigStore } from './core/config-store.js';
import { HistoryStore } from './core/history-store.js';
import { buildCapabilitiesMatrix, StateStore } from './core/state-store.js';
import { DemoProvider } from './providers/demo-provider.js';
import { type RunningHttpServer, startHttpServer } from './server/http-server.js';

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

  const demoProvider = new DemoProvider();
  await demoProvider.start({
    getConfig: () => configStore.getPublicConfig(),
    stateStore,
  });

  const server = await startHttpServer({
    configStore,
    historyStore,
    stateStore,
    webDir: path.join(rootDir, 'web'),
    onRefresh: async () => {
      await demoProvider.refresh();
    },
    onConfigUpdated: async () => {
      await demoProvider.refresh();
    },
  });

  const shutdown = async () => {
    await server.close();
    await demoProvider.stop();
  };

  return { configStore, historyStore, stateStore, server, shutdown };
}

const entryArg = process.argv[1];
const isMain = entryArg ? import.meta.url === pathToFileURL(path.resolve(entryArg)).href : false;
if (isMain) {
  const app = await bootstrap();
  console.log(`osuLiveTrack listening at http://${app.server.host}:${app.server.port}/`);
  const handleSignal = async () => {
    await app.shutdown();
    process.exit(0);
  };
  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);
}
