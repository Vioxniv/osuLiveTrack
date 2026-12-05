#!/usr/bin/env node
/**
 * One-click entry point used by the double-click launchers (osuLiveTrack.command / .cmd / .sh)
 * and the `osulivetrack` bin. It installs dependencies when needed, builds, then starts the
 * server, or just opens the dashboard if osuLiveTrack is already running.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkNodeVersion, isMainModule } from './lib/ensure-dist.mjs';
import { startCommand } from './start.mjs';

const REQUIRED_MODULES = ['ws', 'zod', 'typescript'];

export function needsDependencyInstall(rootDir) {
  const nodeModules = path.join(rootDir, 'node_modules');
  if (REQUIRED_MODULES.some((m) => !fs.existsSync(path.join(nodeModules, m, 'package.json')))) {
    return true;
  }
  // npm writes node_modules/.package-lock.json on install; an older one means package-lock changed.
  const lock = path.join(rootDir, 'package-lock.json');
  const installed = path.join(nodeModules, '.package-lock.json');
  if (fs.existsSync(lock) && fs.existsSync(installed)) {
    return fs.statSync(lock).mtimeMs > fs.statSync(installed).mtimeMs + 1000;
  }
  return false;
}

function installDependencies(rootDir) {
  const hasLock = fs.existsSync(path.join(rootDir, 'package-lock.json'));
  const args = hasLock ? ['ci', '--no-audit', '--no-fund'] : ['install', '--no-audit', '--no-fund'];
  console.log(
    `Installing dependencies (npm ${args[0]})… this only happens on first launch or after updates.`,
  );
  const isWin = process.platform === 'win32';
  const result = spawnSync(isWin ? 'npm.cmd' : 'npm', args, {
    cwd: rootDir,
    stdio: 'inherit',
    shell: isWin, // .cmd files need a shell on Windows
  });
  return result.status === 0;
}

export async function launchCommand(
  argv = process.argv.slice(2),
  rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
) {
  if (!checkNodeVersion()) {
    console.error(
      `osuLiveTrack needs Node.js 20 or newer (found ${process.versions.node}). Get it at https://nodejs.org/`,
    );
    return 1;
  }

  if (!argv.includes('--skip-install') && needsDependencyInstall(rootDir)) {
    if (!installDependencies(rootDir)) {
      console.error('Dependency install failed. Check your internet connection and try again.');
      return 1;
    }
  }

  const passthrough = argv.filter((a) => a !== '--skip-install');
  if (!passthrough.includes('--open') && !passthrough.includes('--no-open')) {
    passthrough.push('--open-if-unconfigured');
  }
  return startCommand(passthrough, rootDir);
}

if (isMainModule(import.meta.url)) {
  const code = await launchCommand(process.argv.slice(2));
  if (code !== 0) process.exit(code);
}
