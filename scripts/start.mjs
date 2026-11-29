import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkNodeVersion, ensureDistBuilt, isMainModule } from './lib/ensure-dist.mjs';

export async function startCommand(
  argv = process.argv.slice(2),
  rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
) {
  if (!checkNodeVersion()) {
    console.error(`osuLiveTrack requires Node.js >= 20 (found ${process.versions.node}).`);
    return 1;
  }

  ensureDistBuilt(rootDir, { quiet: false });
  const entryUrl = pathToFileURL(path.join(rootDir, 'dist', 'index.js')).href;
  const mod = await import(entryUrl);
  await mod.runCli(argv, rootDir);
  return 0;
}

if (isMainModule(import.meta.url)) {
  const code = await startCommand(process.argv.slice(2));
  if (code !== 0) process.exit(code);
}
