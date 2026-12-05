#!/usr/bin/env node
/**
 * Start osuLiveTrack automatically when you log in, so the Streamlabs Browser Source always
 * has something to talk to. It idles cheaply while osu! is closed.
 *
 *   npm run autostart:install     register + start now
 *   npm run autostart:uninstall   stop + unregister
 *   npm run autostart:status      show what's registered and whether it responds
 *
 * macOS: a LaunchAgent. Linux: a systemd user service (XDG autostart fallback).
 * Windows: a hidden launcher in the Startup folder. Output goes to data/logs/osulivetrack.log.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainModule } from './lib/ensure-dist.mjs';
import { formatBaseUrl, probeInstance, readServerAddress } from './lib/instance.mjs';

export const LAUNCH_AGENT_LABEL = 'com.vioxniv.osulivetrack';
const SYSTEMD_UNIT = 'osulivetrack.service';

function xmlEscape(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function buildLaunchAgentPlist({ nodePath, rootDir, logPath }) {
  const startScript = path.posix.join(rootDir, 'scripts', 'start.mjs');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCH_AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(nodePath)}</string>
    <string>${xmlEscape(startScript)}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${xmlEscape(rootDir)}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardOutPath</key>
  <string>${xmlEscape(logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(logPath)}</string>
</dict>
</plist>
`;
}

/**
 * systemd unit values: `%` starts a specifier everywhere (escape as `%%`). Path settings take the
 * rest of the line, so spaces are fine there; ExecStart words are quoted, so `\` and `"` inside
 * them are backslash-escaped.
 */
const systemdValue = (value) => String(value).replace(/%/g, '%%');
const systemdExecWord = (value) =>
  `"${systemdValue(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

export function buildSystemdUnit({ nodePath, rootDir, logPath }) {
  const startScript = path.posix.join(rootDir, 'scripts', 'start.mjs');
  return `[Unit]
Description=osuLiveTrack overlay server
After=network-online.target

[Service]
Type=simple
WorkingDirectory=${systemdValue(rootDir)}
ExecStart=${systemdExecWord(nodePath)} ${systemdExecWord(startScript)}
Restart=on-failure
RestartSec=10
StandardOutput=append:${systemdValue(logPath)}
StandardError=append:${systemdValue(logPath)}

[Install]
WantedBy=default.target
`;
}

export function buildXdgDesktopEntry({ nodePath, rootDir }) {
  const startScript = path.posix.join(rootDir, 'scripts', 'start.mjs');
  return `[Desktop Entry]
Type=Application
Name=osuLiveTrack
Comment=osu!lazer stream overlay server
Exec="${nodePath}" "${startScript}"
Path=${rootDir}
Terminal=false
X-GNOME-Autostart-enabled=true
`;
}

/** VBScript run by wscript.exe so no console window flashes at login. */
export function buildWindowsStartupVbs({ nodePath, rootDir, logPath }) {
  const startScript = path.win32.join(rootDir, 'scripts', 'start.mjs');
  const inner = `"${nodePath}" "${startScript}" >> "${logPath}" 2>&1`;
  const command = `cmd.exe /d /s /c "${inner}"`;
  const vbsLiteral = `"${command.replaceAll('"', '""')}"`;
  return [
    "' osuLiveTrack autostart (created by npm run autostart:install)",
    'Set shell = CreateObject("WScript.Shell")',
    `shell.CurrentDirectory = "${rootDir.replaceAll('"', '""')}"`,
    `shell.Run ${vbsLiteral}, 0, False`,
    '',
  ].join('\r\n');
}

export function getAutostartPaths(
  platform = process.platform,
  homeDir = os.homedir(),
  env = process.env,
) {
  if (platform === 'darwin') {
    return {
      kind: 'launchd',
      file: path.join(homeDir, 'Library', 'LaunchAgents', `${LAUNCH_AGENT_LABEL}.plist`),
    };
  }
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    return {
      kind: 'startup-folder',
      file: path.join(
        appData,
        'Microsoft',
        'Windows',
        'Start Menu',
        'Programs',
        'Startup',
        'osuLiveTrack.vbs',
      ),
    };
  }
  const configHome = env.XDG_CONFIG_HOME || path.join(homeDir, '.config');
  return {
    kind: 'systemd',
    file: path.join(configHome, 'systemd', 'user', SYSTEMD_UNIT),
    fallbackFile: path.join(configHome, 'autostart', 'osulivetrack.desktop'),
  };
}

function hasCommand(cmd) {
  try {
    execFileSync(cmd, ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function run(cmd, args, { ignoreErrors = false } = {}) {
  try {
    execFileSync(cmd, args, { stdio: 'pipe' });
    return true;
  } catch (err) {
    if (!ignoreErrors) throw err;
    return false;
  }
}

function startDetached(nodePath, rootDir, logPath) {
  const out = fs.openSync(logPath, 'a');
  const child = spawn(nodePath, [path.join(rootDir, 'scripts', 'start.mjs')], {
    cwd: rootDir,
    detached: true,
    stdio: ['ignore', out, out],
    windowsHide: true,
  });
  child.unref();
}

export async function autostartCommand(
  argv = process.argv.slice(2),
  {
    rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
    platform = process.platform,
    homeDir = os.homedir(),
    nodePath = process.execPath,
    log = console.log,
  } = {},
) {
  const action = argv[0] ?? 'status';
  const paths = getAutostartPaths(platform, homeDir);
  const logPath = path.join(rootDir, 'data', 'logs', 'osulivetrack.log');
  const opts = { nodePath, rootDir, logPath };
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0;

  if (action === 'install') {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.mkdirSync(path.dirname(paths.file), { recursive: true });

    if (paths.kind === 'launchd') {
      fs.writeFileSync(paths.file, buildLaunchAgentPlist(opts), 'utf8');
      run('launchctl', ['bootout', `gui/${uid}/${LAUNCH_AGENT_LABEL}`], { ignoreErrors: true });
      run('launchctl', ['bootstrap', `gui/${uid}`, paths.file]);
    } else if (paths.kind === 'startup-folder') {
      fs.writeFileSync(paths.file, buildWindowsStartupVbs(opts), 'utf8');
      spawn('wscript.exe', [paths.file], { detached: true, stdio: 'ignore' }).unref();
    } else if (hasCommand('systemctl')) {
      fs.writeFileSync(paths.file, buildSystemdUnit(opts), 'utf8');
      run('systemctl', ['--user', 'daemon-reload']);
      run('systemctl', ['--user', 'enable', '--now', SYSTEMD_UNIT]);
    } else {
      fs.mkdirSync(path.dirname(paths.fallbackFile), { recursive: true });
      fs.writeFileSync(paths.fallbackFile, buildXdgDesktopEntry(opts), 'utf8');
      startDetached(nodePath, rootDir, logPath);
    }

    log('osuLiveTrack will now start automatically when you log in (and is starting now).');
    log(
      `Registered: ${paths.kind === 'systemd' && !hasCommand('systemctl') ? paths.fallbackFile : paths.file}`,
    );
    log(`Logs:       ${logPath}`);
    log('If you switch Node.js versions later, run "npm run autostart:install" again.');
    if (
      paths.kind === 'launchd' &&
      ['Documents', 'Desktop', 'Downloads'].some((d) =>
        rootDir.startsWith(path.join(homeDir, d) + path.sep),
      )
    ) {
      log(
        'macOS may ask once whether "node" can access this folder. Click Allow, or move the project outside Documents/Desktop/Downloads.',
      );
    }
    return 0;
  }

  if (action === 'uninstall') {
    if (paths.kind === 'launchd') {
      run('launchctl', ['bootout', `gui/${uid}/${LAUNCH_AGENT_LABEL}`], { ignoreErrors: true });
    } else if (paths.kind === 'systemd' && hasCommand('systemctl')) {
      run('systemctl', ['--user', 'disable', '--now', SYSTEMD_UNIT], { ignoreErrors: true });
    }
    let removed = false;
    for (const file of [paths.file, paths.fallbackFile].filter(Boolean)) {
      if (fs.existsSync(file)) {
        fs.rmSync(file);
        removed = true;
      }
    }
    if (paths.kind === 'systemd' && hasCommand('systemctl')) {
      run('systemctl', ['--user', 'daemon-reload'], { ignoreErrors: true });
    }
    log(
      removed
        ? 'Autostart removed. (On Windows/Linux-XDG, a copy already running keeps going until you log out or stop it.)'
        : 'Autostart was not installed.',
    );
    return 0;
  }

  if (action === 'status') {
    const files = [paths.file, paths.fallbackFile].filter(Boolean);
    const installedFile = files.find((f) => fs.existsSync(f));
    log(`Autostart: ${installedFile ? `installed (${installedFile})` : 'not installed'}`);
    if (installedFile) {
      const content = fs.readFileSync(installedFile, 'utf8');
      const nodeMatch = /<string>([^<]*node[^<]*)<\/string>|"([^"]*node(?:\.exe)?)"/i.exec(content);
      const registeredNode = nodeMatch?.[1] ?? nodeMatch?.[2];
      if (registeredNode && !fs.existsSync(registeredNode)) {
        log(
          `Warning: registered Node.js no longer exists (${registeredNode}). Run "npm run autostart:install" again.`,
        );
      }
    }
    const { host, port } = readServerAddress(rootDir);
    const probe = await probeInstance(host, port);
    log(
      probe.state === 'running'
        ? `Server:    running v${probe.version} at ${formatBaseUrl(host, port)}/`
        : `Server:    not responding on ${formatBaseUrl(host, port)}`,
    );
    return 0;
  }

  log('Usage: node scripts/autostart.mjs <install|uninstall|status>');
  return 1;
}

if (isMainModule(import.meta.url)) {
  const code = await autostartCommand(process.argv.slice(2));
  process.exit(code);
}
