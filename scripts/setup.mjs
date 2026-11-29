import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ensureDistBuilt, isMainModule } from './lib/ensure-dist.mjs';

const VALID_MODES = ['osu', 'taiko', 'fruits', 'mania'];

function redactLogsPath(logsPath, homeDir) {
  if (!logsPath) return '<not-found>';
  const resolved = path.resolve(logsPath);
  if (homeDir) {
    const home = path.resolve(homeDir);
    if (resolved === home) return '~';
    if (resolved.startsWith(`${home}${path.sep}`)) {
      return `~${resolved.slice(home.length).replaceAll('\\', '/')}`;
    }
  }
  return '<logs-dir>';
}

function readHiddenLine(promptText, input, output) {
  return new Promise((resolve) => {
    output.write(promptText);
    const stdin = input;
    const wasRaw = Boolean(stdin.isRaw);
    if (typeof stdin.setRawMode === 'function') {
      stdin.setRawMode(true);
    }
    stdin.resume();

    let value = '';
    const onData = (buf) => {
      const str = buf.toString('utf8');
      for (const ch of str) {
        if (ch === '\r' || ch === '\n' || ch === '\u0004') {
          cleanup();
          output.write('\n');
          resolve(value);
          return;
        }
        if (ch === '\u0003') {
          cleanup();
          output.write('\n');
          process.exit(130);
        }
        if (ch === '\u007f' || ch === '\b') {
          if (value.length > 0) value = value.slice(0, -1);
          continue;
        }
        if (ch >= ' ') {
          value += ch;
        }
      }
    };

    const cleanup = () => {
      stdin.removeListener('data', onData);
      if (typeof stdin.setRawMode === 'function') {
        stdin.setRawMode(wasRaw);
      }
      stdin.pause();
    };

    stdin.on('data', onData);
  });
}

async function verifyOsuCredentials({ clientId, clientSecret, username, mode, fetchImpl }) {
  const tokenRes = await fetchImpl('https://osu.ppy.sh/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      client_id: Number(clientId) || clientId,
      client_secret: clientSecret,
      grant_type: 'client_credentials',
      scope: 'public',
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!tokenRes.ok) {
    return { ok: false, reason: `Token request returned HTTP ${tokenRes.status}` };
  }
  const tokenJson = await tokenRes.json();
  const accessToken = typeof tokenJson?.access_token === 'string' ? tokenJson.access_token : '';
  if (!accessToken) {
    return { ok: false, reason: 'OAuth response did not include an access token' };
  }

  if (!username) {
    return { ok: true, username: null };
  }

  const userRes = await fetchImpl(
    `https://osu.ppy.sh/api/v2/users/${encodeURIComponent(username)}/${encodeURIComponent(mode)}`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!userRes.ok) {
    return { ok: false, reason: `User lookup returned HTTP ${userRes.status}` };
  }
  const userJson = await userRes.json();
  return {
    ok: true,
    username: typeof userJson?.username === 'string' ? userJson.username : username,
  };
}

export async function runSetup(options = {}) {
  const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const rootDir = options.rootDir ?? defaultRoot;
  const distSourceRoot = options.distSourceRoot ?? defaultRoot;
  const env = options.env ?? process.env;
  const output = options.output ?? process.stdout;
  const errorOutput = options.errorOutput ?? process.stderr;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const isInteractive =
    options.isTTY ?? (Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY));

  if (!isInteractive && !options.promptFn) {
    errorOutput.write(
      [
        'npm run setup requires an interactive terminal (TTY).',
        'Run "npm start" and configure credentials in the local web dashboard,',
        'or set OSU_CLIENT_ID and OSU_CLIENT_SECRET environment variables.',
        '',
      ].join('\n'),
    );
    return 1;
  }

  ensureDistBuilt(distSourceRoot, { quiet: true });
  const { ConfigStore } = await import(
    pathToFileURL(path.join(distSourceRoot, 'dist', 'core', 'config-store.js')).href
  );
  const { sanitizeError } = await import(
    pathToFileURL(path.join(distSourceRoot, 'dist', 'server', 'security.js')).href
  );

  const configStore = new ConfigStore({ rootDir, env });
  const existing = configStore.getPublicConfig();

  let rl = null;
  const ask =
    options.promptFn ??
    ((question) => {
      if (!rl) {
        rl = readline.createInterface({ input: process.stdin, output });
      }
      return new Promise((resolve) => rl.question(question, (ans) => resolve(ans.trim())));
    });

  const askSecret =
    options.secretPromptFn ??
    (async (question) => {
      if (rl) {
        rl.close();
        rl = null;
      }
      const val = await readHiddenLine(question, process.stdin, output);
      return val.trim();
    });

  try {
    output.write('\nosuLiveTrack Interactive Setup\n');
    output.write('=============================\n\n');
    output.write('How to get osu! OAuth credentials:\n');
    output.write('  1. Open osu! Account Settings -> OAuth -> New OAuth Application\n');
    output.write('  2. Set any local callback URL (e.g. http://127.0.0.1:3721/callback)\n');
    output.write('  3. Copy the Client ID and Client Secret below.\n\n');

    const usernameAns = await ask(
      `osu! username or ID${existing.osu.username ? ` [${existing.osu.username}]` : ''}: `,
    );
    const username = usernameAns || existing.osu.username;

    const modeAns = await ask(`Game mode (${VALID_MODES.join('/')}) [${existing.osu.mode}]: `);
    const mode = VALID_MODES.includes(modeAns.toLowerCase())
      ? modeAns.toLowerCase()
      : existing.osu.mode;

    const clientIdAns = await ask(
      `OAuth Client ID${existing.osu.clientId ? ` [${existing.osu.clientId}]` : ''}: `,
    );
    const clientId = clientIdAns || existing.osu.clientId;

    const secretHint = existing.hasClientSecret ? ' (hidden, Enter to keep existing)' : ' (hidden)';
    const enteredSecret = await askSecret(`OAuth Client Secret${secretHint}: `);

    const homeDir = options.homeDir ?? os.homedir();
    const detectedLabel = redactLogsPath(existing.detectedLogsPath, homeDir);
    const logsAns = await ask(
      `osu!lazer logs folder [${existing.lazer.logsPath}, detected ${detectedLabel}]: `,
    );
    const logsPath = logsAns || existing.lazer.logsPath || 'auto';

    let storeSecretLocally = true;
    let secretForCheck = enteredSecret || configStore.getClientSecret() || '';
    if (enteredSecret) {
      output.write('\nWhere should osuLiveTrack keep your Client Secret?\n');
      output.write('  1) Save to untracked config.local.json (chmod 600) [recommended]\n');
      output.write('  2) Print env-var export commands instead\n');
      const choice = await ask('Choice [1]: ');
      if (choice === '2') {
        storeSecretLocally = false;
      }
    }

    configStore.updateConfig(
      {
        osu: { username, mode, clientId },
        lazer: { logsPath },
      },
      storeSecretLocally && enteredSecret ? enteredSecret : undefined,
    );

    output.write('\nSaved configuration to config.json');
    if (storeSecretLocally && enteredSecret) {
      output.write(' and secret to config.local.json (mode 0600)');
    }
    output.write('.\n');

    if (!storeSecretLocally && enteredSecret) {
      output.write('\nSet these in your shell before running "npm start":\n');
      output.write('  macOS/Linux (zsh/bash): export OSU_CLIENT_SECRET="<your-secret>"\n');
      output.write('  Windows (PowerShell):   $env:OSU_CLIENT_SECRET="<your-secret>"\n');
    }

    const effectiveClientId = clientId || env.OSU_CLIENT_ID || '';
    if (effectiveClientId && secretForCheck && fetchImpl) {
      const checkAns = await ask('\nRun a 1-call osu! API verification now? [Y/n]: ');
      if (!checkAns || checkAns.toLowerCase().startsWith('y')) {
        try {
          const result = await verifyOsuCredentials({
            clientId: effectiveClientId,
            clientSecret: secretForCheck,
            username,
            mode,
            fetchImpl,
          });
          if (result.ok) {
            output.write(
              result.username
                ? `osu! API check: PASS (resolved user "${result.username}").\n`
                : 'osu! API check: PASS (OAuth token accepted).\n',
            );
          } else {
            output.write(`osu! API check: FAIL (${result.reason}).\n`);
          }
        } catch (err) {
          output.write(`osu! API check: FAIL (${sanitizeError(err, [secretForCheck])}).\n`);
        }
      }
    } else {
      output.write(
        '\nNo full credentials set yet — osuLiveTrack will run in Demo Mode until configured.\n',
      );
    }

    output.write('\nNext step: run "npm start" to launch the dashboard and Streamlabs overlay.\n');
    secretForCheck = '';
    return 0;
  } finally {
    if (rl) rl.close();
  }
}

if (isMainModule(import.meta.url)) {
  const code = await runSetup();
  process.exit(code);
}
