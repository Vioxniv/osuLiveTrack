import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkNodeVersion, ensureDistBuilt, isMainModule } from './lib/ensure-dist.mjs';

const MAX_SCAN_BYTES = 2 * 1024 * 1024;

function redactPath(targetPath, homeDir, verbose) {
  if (verbose) return targetPath;
  const resolved = path.resolve(targetPath);
  const home = path.resolve(homeDir);
  if (resolved === home) return '~';
  if (resolved.startsWith(`${home}${path.sep}`)) {
    return `~${resolved.slice(home.length).replaceAll('\\', '/')}`;
  }
  return '<logs-dir>';
}

function formatAge(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hrs = Math.floor(min / 60);
  if (hrs < 48) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function readTailUtf8(filePath, maxBytes = MAX_SCAN_BYTES) {
  const stat = fs.statSync(filePath);
  const size = stat.size;
  const start = Math.max(0, size - maxBytes);
  const length = size - start;
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(length);
    fs.readSync(fd, buf, 0, length, start);
    return buf.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function isPortOpen(host, port, timeoutMs = 600) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    const done = (val) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(val);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

export async function runDoctor(options = {}) {
  const argv = options.argv ?? process.argv.slice(2);
  const verbose = options.verbose ?? argv.includes('--verbose');
  const offline = options.offline ?? argv.includes('--offline');
  const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const rootDir = options.rootDir ?? defaultRoot;
  const distSourceRoot = options.distSourceRoot ?? defaultRoot;
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? os.homedir();
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  const lines = [];
  let blocking = 0;

  // 1. Node version
  const nodeOk = checkNodeVersion(options.nodeVersion ?? process.versions.node);
  lines.push(
    `${nodeOk ? '[OK]' : '[FAIL]'} Node.js: ${options.nodeVersion ?? process.versions.node} (requires >= 20)`,
  );
  if (!nodeOk) blocking += 1;

  ensureDistBuilt(distSourceRoot, { quiet: true });
  const { ConfigStore, appConfigSchema } = await import(
    pathToFileURL(path.join(distSourceRoot, 'dist', 'core', 'config-store.js')).href
  );
  const { parseNetworkLine, parseRuntimeLine } = await import(
    pathToFileURL(path.join(distSourceRoot, 'dist', 'providers', 'lazer-log-patterns.js')).href
  );
  const { sanitizeError } = await import(
    pathToFileURL(path.join(distSourceRoot, 'dist', 'server', 'security.js')).href
  );
  const { formatHostForUrl } = await import(
    pathToFileURL(path.join(distSourceRoot, 'dist', 'server', 'http-server.js')).href
  );

  // 2. Config validation (read-only)
  const configFile = path.join(rootDir, 'config.json');
  let configParseOk = true;
  if (fs.existsSync(configFile)) {
    try {
      const raw = JSON.parse(fs.readFileSync(configFile, 'utf8'));
      const res = appConfigSchema.safeParse(raw);
      if (!res.success) {
        configParseOk = false;
        lines.push('[FAIL] Config: config.json failed schema validation');
        blocking += 1;
      } else {
        lines.push('[OK] Config: config.json is valid');
      }
    } catch {
      configParseOk = false;
      lines.push('[FAIL] Config: config.json contains invalid JSON');
      blocking += 1;
    }
  } else {
    lines.push('[OK] Config: using built-in defaults (no config.json yet)');
  }

  const configStore = new ConfigStore({
    rootDir: configParseOk ? rootDir : path.join(rootDir, '__nonexistent__'),
    env,
    homeDir,
  });
  const cfg = configStore.getConfig();
  const secret = configStore.getClientSecret();
  const hasSecret = Boolean(secret && secret.length > 0);
  const hasCreds = configStore.hasCredentials();
  const localSecretFile = path.join(rootDir, 'config.local.json');
  const altSecretFile = path.join(rootDir, '.secrets', 'osu.json');
  const fileHasSecret = (filePath) => {
    try {
      if (!fs.existsSync(filePath)) return false;
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const direct = typeof parsed?.clientSecret === 'string' ? parsed.clientSecret.trim() : '';
      const nested =
        typeof parsed?.osu?.clientSecret === 'string' ? parsed.osu.clientSecret.trim() : '';
      return Boolean(direct || nested);
    } catch {
      return false;
    }
  };

  // 3. Credentials
  let secretSource = 'none';
  if (env.OSU_CLIENT_SECRET?.trim()) secretSource = 'env';
  else if (hasSecret && fileHasSecret(localSecretFile)) secretSource = 'config.local.json';
  else if (hasSecret && fileHasSecret(altSecretFile)) secretSource = '.secrets/osu.json';

  if (hasCreds) {
    lines.push(`[OK] Credentials: present (clientId=${cfg.osu.clientId}, secret=${secretSource})`);
  } else {
    lines.push(
      `[WARN] Credentials: missing (clientId=${cfg.osu.clientId ? 'set' : 'not set'}, secret=${hasSecret ? secretSource : 'not set'}) -> runs in Demo Mode`,
    );
  }

  if (process.platform !== 'win32') {
    for (const [label, secretPath] of [
      ['config.local.json', localSecretFile],
      ['.secrets/osu.json', altSecretFile],
    ]) {
      if (fs.existsSync(secretPath)) {
        const mode = fs.statSync(secretPath).mode & 0o777;
        if ((mode & 0o077) !== 0) {
          lines.push(`[WARN] Permissions: ${label} mode is ${mode.toString(8)} (recommend 600)`);
        }
      }
    }
  }

  // 4. Optional 1-call API check
  if (hasCreds && !offline && fetchImpl) {
    try {
      const tokenRes = await fetchImpl('https://osu.ppy.sh/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          client_id: Number(cfg.osu.clientId) || cfg.osu.clientId,
          client_secret: secret,
          grant_type: 'client_credentials',
          scope: 'public',
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!tokenRes.ok) {
        lines.push(`[FAIL] osu! API: token exchange failed (HTTP ${tokenRes.status})`);
        blocking += 1;
      } else {
        const tokenJson = await tokenRes.json();
        const accessToken =
          typeof tokenJson?.access_token === 'string' ? tokenJson.access_token : '';
        if (!accessToken) {
          lines.push('[FAIL] osu! API: token response did not contain access_token');
          blocking += 1;
        } else {
          const userRes = await fetchImpl(
            `https://osu.ppy.sh/api/v2/users/${encodeURIComponent(cfg.osu.username)}/${encodeURIComponent(cfg.osu.mode)}`,
            {
              headers: {
                Authorization: `Bearer ${accessToken}`,
                Accept: 'application/json',
              },
              signal: AbortSignal.timeout(10_000),
            },
          );
          if (!userRes.ok) {
            lines.push(`[FAIL] osu! API: user lookup failed (HTTP ${userRes.status})`);
            blocking += 1;
          } else {
            const userJson = await userRes.json();
            lines.push(
              `[OK] osu! API: authenticated (user="${userJson.username ?? cfg.osu.username}")`,
            );
          }
        }
      }
    } catch (err) {
      lines.push(`[FAIL] osu! API: ${sanitizeError(err, [secret])}`);
      blocking += 1;
    }
  } else {
    lines.push('[OK] osu! API: skipped live lookup');
  }

  // 5. osu!lazer logs folder & signature scan
  const logsDir = configStore.resolveLogsPath();
  const logsDisplay = redactPath(logsDir, homeDir, verbose);
  const logsExists = fs.existsSync(logsDir) && fs.statSync(logsDir).isDirectory();
  if (logsExists) {
    lines.push(`[OK] osu!lazer logs: found (${logsDisplay})`);
    const files = fs
      .readdirSync(logsDir)
      .filter((f) => f.endsWith('.log'))
      .flatMap((name) => {
        try {
          const full = path.join(logsDir, name);
          const st = fs.statSync(full);
          return st.isFile() ? [{ name, full, mtimeMs: st.mtimeMs }] : [];
        } catch {
          return [];
        }
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    if (files.length === 0) {
      lines.push('[WARN] Log activity: directory has no .log files yet');
    } else {
      const newest = files[0];
      lines.push(
        `[OK] Newest log: ${newest.name} (updated ${formatAge(Date.now() - newest.mtimeMs)})`,
      );

      const counts = {
        screen: 0,
        scoreSubmitted: 0,
        beatmapId: 0,
        beatmapFallback: 0,
        unrecognized: 0,
      };
      const runtimePath = path.join(logsDir, 'runtime.log');
      if (fs.existsSync(runtimePath)) {
        for (const line of readTailUtf8(runtimePath).split(/\r?\n/)) {
          if (!line.trim()) continue;
          const ev = parseRuntimeLine(line);
          if (!ev) counts.unrecognized += 1;
          else if (ev.type === 'screen' || ev.type === 'host-stopped') counts.screen += 1;
          else if (ev.type === 'score-submitted') counts.scoreSubmitted += 1;
          else if (ev.type === 'beatmap-fallback') counts.beatmapFallback += 1;
        }
      }
      const networkPath = path.join(logsDir, 'network.log');
      if (fs.existsSync(networkPath)) {
        for (const line of readTailUtf8(networkPath).split(/\r?\n/)) {
          if (!line.trim()) continue;
          const ev = parseNetworkLine(line);
          if (ev) counts.beatmapId += 1;
          else counts.unrecognized += 1;
        }
      }
      lines.push(
        `[OK] Log signatures (last 2 MB): screen=${counts.screen}, beatmapId=${counts.beatmapId}, beatmapFallback=${counts.beatmapFallback}, scoreSubmitted=${counts.scoreSubmitted}, unrecognized=${counts.unrecognized}`,
      );
    }
  } else {
    const level = cfg.lazer.logsPath !== 'auto' ? '[FAIL]' : '[WARN]';
    lines.push(`${level} osu!lazer logs: not found (${logsDisplay})`);
    if (cfg.lazer.logsPath !== 'auto') blocking += 1;
  }

  // 6. Server / port check
  const { host, port } = cfg.server;
  const urlHost = formatHostForUrl(host);
  if (port === 0) {
    lines.push(`[OK] Port ${urlHost}:0: ephemeral port configured`);
  } else {
    let probedServer = false;
    if (fetchImpl) {
      try {
        const healthRes = await fetchImpl(`http://${urlHost}:${port}/api/health`, {
          signal: AbortSignal.timeout(2_000),
        });
        if (healthRes.ok) {
          const health = await healthRes.json();
          if (health?.ok && typeof health.mode === 'string') {
            probedServer = true;
            let lastUpdateText = 'unknown';
            try {
              const stateRes = await fetchImpl(`http://${urlHost}:${port}/api/state`, {
                signal: AbortSignal.timeout(2_000),
              });
              if (stateRes.ok) {
                const st = await stateRes.json();
                if (st?.updatedAt) {
                  lastUpdateText = formatAge(Date.now() - Date.parse(st.updatedAt));
                }
              }
            } catch {
              // ignore state sub-fetch error
            }
            lines.push(
              `[OK] Server: running at http://${urlHost}:${port}/ (mode=${health.mode}, version=${health.version}, last state ${lastUpdateText})`,
            );
          }
        }
      } catch {
        // Not reachable on HTTP yet
      }
    }

    if (!probedServer) {
      const inUse = await isPortOpen(host, port);
      if (inUse) {
        lines.push(`[FAIL] Port ${urlHost}:${port}: already in use by another process`);
        blocking += 1;
      } else {
        lines.push(`[OK] Port ${urlHost}:${port}: free (ready for npm start)`);
      }
    }
  }

  const exitCode = blocking > 0 ? 1 : 0;
  return { exitCode, ok: exitCode === 0, lines };
}

if (isMainModule(import.meta.url)) {
  const result = await runDoctor();
  for (const line of result.lines) {
    console.log(line);
  }
  process.exit(result.exitCode);
}
