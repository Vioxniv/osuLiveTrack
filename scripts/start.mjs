import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkNodeVersion, ensureDistBuilt, isMainModule } from './lib/ensure-dist.mjs';
import { formatBaseUrl, probeInstance, readServerAddress } from './lib/instance.mjs';

async function openInBrowser(rootDir, url) {
  const mod = await import(pathToFileURL(path.join(rootDir, 'dist', 'index.js')).href);
  mod.openUrl(url);
}

export async function startCommand(
  argv = process.argv.slice(2),
  rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
) {
  if (!checkNodeVersion()) {
    console.error(`osuLiveTrack requires Node.js >= 20 (found ${process.versions.node}).`);
    return 1;
  }

  // Single instance: a second launch (double-click, npm start, login item) just reuses the first.
  const { host, port } = readServerAddress(rootDir);
  const probe = await probeInstance(host, port);
  if (probe.state === 'running') {
    const dashboard = `${formatBaseUrl(host, port)}/`;
    console.log(`osuLiveTrack v${probe.version} is already running → ${dashboard}`);
    if (argv.includes('--open') || argv.includes('--open-if-unconfigured')) {
      ensureDistBuilt(rootDir, { quiet: true });
      await openInBrowser(rootDir, dashboard);
    }
    return 0;
  }
  if (probe.state === 'busy') {
    console.error(
      `Port ${port} is in use by another program. Close it, or set "server.port" in config.json to a free port.`,
    );
    return 1;
  }

  ensureDistBuilt(rootDir, { quiet: false });
  const entryUrl = pathToFileURL(path.join(rootDir, 'dist', 'index.js')).href;
  const mod = await import(entryUrl);
  try {
    await mod.runCli(argv, rootDir);
  } catch (err) {
    if (err?.code === 'EADDRINUSE') {
      console.error(
        `Port ${port} became busy while starting. Set "server.port" in config.json to a free port.`,
      );
      return 1;
    }
    throw err;
  }
  return 0;
}

if (isMainModule(import.meta.url)) {
  const code = await startCommand(process.argv.slice(2));
  if (code !== 0) process.exit(code);
}
