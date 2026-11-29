import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

function newestMtimeMs(dir) {
  let latest = 0;
  if (!fs.existsSync(dir)) return latest;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = newestMtimeMs(full);
      if (sub > latest) latest = sub;
    } else if (entry.isFile()) {
      const mtime = fs.statSync(full).mtimeMs;
      if (mtime > latest) latest = mtime;
    }
  }
  return latest;
}

export function needsDistBuild(rootDir) {
  const entry = path.join(rootDir, 'dist', 'index.js');
  if (!fs.existsSync(entry)) return true;
  const distMtime = fs.statSync(entry).mtimeMs;
  const srcMtime = newestMtimeMs(path.join(rootDir, 'src'));
  return srcMtime > distMtime;
}

export function ensureDistBuilt(rootDir, { quiet = false } = {}) {
  if (!needsDistBuild(rootDir)) return false;

  if (!quiet) {
    console.log('Building osuLiveTrack...');
  }

  const localTsc = path.join(rootDir, 'node_modules', 'typescript', 'bin', 'tsc');
  if (fs.existsSync(localTsc)) {
    execFileSync(process.execPath, [localTsc, '-p', 'tsconfig.json'], {
      cwd: rootDir,
      stdio: quiet ? 'pipe' : 'inherit',
    });
    return true;
  }

  const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  execFileSync(npxCmd, ['tsc', '-p', 'tsconfig.json'], {
    cwd: rootDir,
    stdio: quiet ? 'pipe' : 'inherit',
  });
  return true;
}

export function checkNodeVersion(versionString = process.versions.node) {
  const major = Number(String(versionString).split('.')[0]);
  return Number.isFinite(major) && major >= 20;
}

export function isMainModule(metaUrl) {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return fs.realpathSync(path.resolve(entry)) === fs.realpathSync(fileURLToPath(metaUrl));
  } catch {
    return metaUrl === pathToFileURL(path.resolve(entry)).href;
  }
}
