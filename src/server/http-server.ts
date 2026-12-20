import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import type { ConfigStore } from '../core/config-store.js';
import { diagnostics } from '../core/diagnostics.js';
import type { HistoryStore } from '../core/history-store.js';
import { buildCapabilitiesMatrix, StateStore } from '../core/state-store.js';
import { type GameMode, isGameMode, type PublicConfig, type StoredPlay } from '../core/types.js';
import { DemoProvider } from '../providers/demo-provider.js';
import {
  generateAdminToken,
  hasJsonContentType,
  isAllowedHost,
  isAllowedOrigin,
  sanitizeError,
  timingSafeEqualString,
} from './security.js';

const MAX_BODY_BYTES = 64 * 1024;
const SSE_KEEPALIVE_MS = 15_000;

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const OVERLAY_ROUTES = new Set([
  '/overlay/tracker',
  '/overlay/full',
  '/overlay/rank-graph',
  '/overlay/now-playing',
  '/overlay/session',
]);

export interface HttpServerOptions {
  configStore: ConfigStore;
  historyStore: HistoryStore;
  stateStore: StateStore;
  webDir?: string;
  version?: string;
  adminToken?: string;
  keepaliveMs?: number;
  onConfigUpdated?: (config: PublicConfig) => Promise<void> | void;
  onRefresh?: () => Promise<void> | void;
  /** Manual ruleset switch from the dashboard; applied live without restarting providers. */
  onGameModeChange?: (mode: GameMode) => Promise<void> | void;
  onCoachPoll?: () => void;
}

export interface OverlayUrls {
  dashboard: string;
  noHandcam: string;
  handcam: string;
  wide: string;
  compact: string;
  minimal: string;
}

export function formatHostForUrl(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

export function buildOverlayUrls(host: string, port: number): OverlayUrls {
  const base = `http://${formatHostForUrl(host)}:${port}`;
  return {
    dashboard: `${base}/`,
    noHandcam: `${base}/overlay/tracker?layout=slot&w=462&h=540`,
    handcam: `${base}/overlay/tracker?layout=slot-compact&w=462&h=256`,
    wide: `${base}/overlay/tracker?layout=wide&w=640&h=200`,
    compact: `${base}/overlay/tracker?layout=compact&w=360&h=120`,
    minimal: `${base}/overlay/tracker?layout=minimal&w=360&h=56`,
  };
}

export interface RunningHttpServer {
  port: number;
  host: string;
  adminToken: string;
  close(): Promise<void>;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function sendText(res: ServerResponse, status: number, text: string): void {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(text);
}

const DEMO_SENTENCE = 'Demo mode shows a sample next step and does not write plays.';
const coachPollAt = new WeakMap<HistoryStore, number>();

type CoachStatus = 'demo' | 'no-credentials' | 'no-model' | 'no-plays' | 'waiting' | 'ready';
type SkillFocus = 'aim' | 'speed' | 'accuracy' | 'reading';

interface CoachPlayRow {
  title: string;
  difficulty: string;
  grade: string;
  accuracy: number;
  mods: string[];
  passed: boolean;
}

interface CoachResponse {
  status: CoachStatus;
  ruleset: GameMode;
  sentence: string | null;
  accuracy: number | null;
  focus: SkillFocus | null;
  mapTitle: string | null;
  plays: CoachPlayRow[];
}

export function getCoachPollAt(historyStore: HistoryStore): number {
  return coachPollAt.get(historyStore) ?? 0;
}

function stripFilesystemPaths(text: string): string {
  return text
    .replace(/[A-Za-z]:\\[^\s"']+/g, '[LOCAL_PATH]')
    .replace(/(?:\/[^\s"'/]+)+/g, (match) =>
      match.split('/').length > 2 ? '[LOCAL_PATH]' : match,
    );
}

function coachErrorMessage(err: unknown, secrets: Array<string | null | undefined>): string {
  const raw = err instanceof Error ? err.message : String(err);
  const cleaned = sanitizeError(new Error(stripFilesystemPaths(raw)), secrets);
  return cleaned.length > 0 ? cleaned : 'Request failed';
}

function scrubCoachText(value: string, blocked: readonly string[]): string {
  let next = value;
  for (const secret of blocked) {
    if (secret.length >= 4) next = next.split(secret).join('');
  }
  return next
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, '')
    .replace(/(?:\/(?:Users|home|private|var|tmp|etc)\/|[A-Za-z]:\\)[^\n"]*/g, '');
}

function historyFilePath(store: HistoryStore): string {
  const view = store as unknown as { filePath?: unknown };
  if (typeof view.filePath === 'string' && view.filePath.length > 0) return view.filePath;
  return path.join(process.cwd(), 'data', 'history.json');
}

function newestFirst(plays: StoredPlay[]): StoredPlay[] {
  return plays
    .map((play, index) => ({ play, index }))
    .sort((a, b) => {
      const aTime = Date.parse(a.play.playedAt);
      const bTime = Date.parse(b.play.playedAt);
      const aOk = Number.isFinite(aTime);
      const bOk = Number.isFinite(bTime);
      if (aOk && bOk && aTime !== bTime) return bTime - aTime;
      if (aOk !== bOk) return aOk ? -1 : 1;
      return b.index - a.index;
    })
    .map((item) => item.play);
}

function toCoachRow(play: StoredPlay, blocked: readonly string[]): CoachPlayRow | null {
  if (!play || typeof play.title !== 'string') return null;
  const mods = Array.isArray(play.mods)
    ? play.mods
        .filter((mod): mod is string => typeof mod === 'string')
        .map((mod) => scrubCoachText(mod, blocked))
    : [];
  return {
    title: scrubCoachText(play.title, blocked),
    difficulty: typeof play.difficulty === 'string' ? scrubCoachText(play.difficulty, blocked) : '',
    grade: typeof play.grade === 'string' ? scrubCoachText(play.grade, blocked) : '',
    accuracy: Number.isFinite(play.accuracy) ? play.accuracy : 0,
    mods,
    passed: play.passed === true,
  };
}

function mapTitleFromSentence(sentence: string | null): string | null {
  if (!sentence) return null;
  const match = sentence.match(/^Practice (?:aim|speed|accuracy|reading) on (.+)\.$/);
  const title = match?.[1]?.trim();
  return title ? title : null;
}

function parseFocus(sentence: string | null): SkillFocus | null {
  if (!sentence) return null;
  const match = sentence.toLowerCase().match(/\b(aim|speed|accuracy|reading)\b/);
  const found = match?.[1];
  if (found === 'aim' || found === 'speed' || found === 'accuracy' || found === 'reading') {
    return found;
  }
  return null;
}

function canonicalNamedFile(parentDir: string, folder: string, name: string): string | null {
  if (path.basename(name) !== name || name.includes('..')) return null;
  let parentReal: string;
  try {
    parentReal = fs.realpathSync(parentDir);
    if (!fs.statSync(parentReal).isDirectory()) return null;
  } catch {
    return null;
  }
  const folderPath = path.join(parentReal, folder);
  let folderReal: string;
  try {
    folderReal = fs.realpathSync(folderPath);
    if (!fs.statSync(folderReal).isDirectory()) return null;
  } catch {
    return null;
  }
  if (path.relative(parentReal, folderReal) !== folder) return null;
  const filePath = path.join(folderReal, name);
  let fileReal: string;
  try {
    fileReal = fs.realpathSync(filePath);
    if (!fs.statSync(fileReal).isFile()) return null;
  } catch {
    return null;
  }
  if (path.relative(folderReal, fileReal) !== name) return null;
  return fileReal;
}

function hasModelFile(dataDir: string): boolean {
  let dataReal: string;
  try {
    dataReal = fs.realpathSync(dataDir);
    if (!fs.statSync(dataReal).isDirectory()) return false;
  } catch {
    return false;
  }
  const folderPath = path.join(dataReal, 'models');
  let folderReal: string;
  try {
    folderReal = fs.realpathSync(folderPath);
    if (!fs.statSync(folderReal).isDirectory()) return false;
  } catch {
    return false;
  }
  if (path.relative(dataReal, folderReal) !== 'models') return false;
  let names: string[];
  try {
    names = fs.readdirSync(folderReal);
  } catch {
    return false;
  }
  for (const name of names) {
    if (!name.toLowerCase().endsWith('.gguf')) continue;
    if (canonicalNamedFile(dataReal, 'models', name) !== null) return true;
  }
  return false;
}

function isRunningDemo(mode: string, apiStatus: string): boolean {
  // The store starts with mode "demo" before providers run. Demo status is the live demo provider.
  return mode === 'demo' && apiStatus === 'demo';
}

function buildCoachResponse(options: {
  historyStore: HistoryStore;
  secret: string | null;
  adminToken: string;
  state: {
    mode: string;
    gameMode: GameMode;
    screenState: string;
    profile: { userId: number | null };
    connection: { apiStatus: string };
  };
}): CoachResponse {
  const ruleset = options.state.gameMode;
  const filePath = historyFilePath(options.historyStore);
  const dataDir = path.dirname(filePath);
  const blocked = [options.secret ?? '', options.adminToken, filePath, dataDir].filter(
    (item) => item.length >= 4,
  );

  if (isRunningDemo(options.state.mode, options.state.connection.apiStatus)) {
    return {
      status: 'demo',
      ruleset,
      sentence: DEMO_SENTENCE,
      accuracy: null,
      focus: null,
      mapTitle: null,
      plays: [],
    };
  }

  const userId = options.state.profile.userId;
  const plays = userId === null ? [] : options.historyStore.getStoredPlays(userId, ruleset);
  const rows = newestFirst(plays)
    .map((play) => toCoachRow(play, blocked))
    .filter((row): row is CoachPlayRow => row !== null);
  const rawSentence =
    userId === null ? null : options.historyStore.getLastSentence(userId, ruleset);
  const storedSentence = rawSentence === null ? null : scrubCoachText(rawSentence, blocked);
  const newest = rows[0] ?? null;
  const hasSecret = typeof options.secret === 'string' && options.secret.trim().length > 0;

  let status: CoachStatus;
  if (!hasSecret) status = 'no-credentials';
  else if (!hasModelFile(dataDir)) status = 'no-model';
  else if (rows.length === 0) status = 'no-plays';
  else if (!storedSentence || options.state.screenState === 'PLAYING') status = 'waiting';
  else status = 'ready';

  const paired = status === 'ready' || (status === 'waiting' && storedSentence !== null);
  return {
    status,
    ruleset,
    sentence: paired ? storedSentence : null,
    accuracy: paired && newest ? newest.accuracy : null,
    focus: paired ? parseFocus(storedSentence) : null,
    mapTitle: paired ? mapTitleFromSentence(storedSentence) : null,
    plays: rows,
  };
}

function skinRequestKind(rawUrl: string, pathname: string): 'serve' | 'reject' | 'none' {
  const rawPath = (rawUrl.split('?')[0] ?? '').split('#')[0] ?? '';
  let decoded = rawPath;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return 'reject';
  }
  const attemptsSkin =
    pathname === '/skins' ||
    pathname.startsWith('/skins/') ||
    rawPath === '/skins' ||
    rawPath.startsWith('/skins/') ||
    decoded === '/skins' ||
    decoded.startsWith('/skins/');
  if (!attemptsSkin) return 'none';
  if (rawPath === '/skins/companion.svg' && pathname === '/skins/companion.svg') return 'serve';
  return 'reject';
}

function sendSkin(res: ServerResponse, bytes: Buffer): void {
  res.writeHead(200, {
    'Content-Type': 'image/svg+xml',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': 'sandbox',
  });
  res.end(bytes);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      throw new Error('Request body too large');
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Expected JSON object body');
  }
  return parsed as Record<string, unknown>;
}

function renderFallbackDashboard(adminToken: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="olt-admin-token" content="${adminToken}" />
  <title>osuLiveTrack Setup</title>
</head>
<body>
  <h1>osuLiveTrack</h1>
  <p>Dashboard UI assets will be served from <code>web/index.html</code>.</p>
</body>
</html>`;
}

function renderFallbackOverlay(route: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>osuLiveTrack Overlay</title>
  <style>html,body{background:transparent;margin:0;color:#fff;font-family:system-ui,sans-serif;}</style>
</head>
<body>
  <div data-route="${route}">osuLiveTrack Overlay (${route})</div>
</body>
</html>`;
}

export async function startHttpServer(options: HttpServerOptions): Promise<RunningHttpServer> {
  const adminToken = options.adminToken ?? generateAdminToken();
  const webDir = options.webDir ?? path.resolve(process.cwd(), 'web');
  const version = options.version ?? '0.1.0';
  const startedAtMs = Date.now();
  const sseClients = new Set<ServerResponse>();
  const pingClients = new Set<ServerResponse>();
  let activePort = options.configStore.getConfig().server.port;

  const envKeepalive = Number(process.env.OLT_KEEPALIVE_MS);
  const keepaliveMs =
    options.keepaliveMs ??
    (Number.isFinite(envKeepalive) && envKeepalive >= 50 ? envKeepalive : SSE_KEEPALIVE_MS);

  diagnostics.gauge('sseClients', () => sseClients.size);
  const unsubscribeState = options.stateStore.subscribe((nextState) => {
    if (sseClients.size === 0) return; // nobody listening: skip serialization entirely
    const payload = `event: state\ndata: ${JSON.stringify(nextState)}\n\n`;
    const bytes = Buffer.byteLength(payload);
    for (const client of sseClients) {
      if (!client.writableEnded) {
        client.write(payload);
        diagnostics.count('sse.frames');
        diagnostics.count('sse.bytes', bytes);
      }
    }
  });

  const keepaliveTimer = setInterval(() => {
    const pingPayload = `event: ping\ndata: ${JSON.stringify({ ts: new Date().toISOString() })}\n\n`;
    for (const client of pingClients) {
      if (!client.writableEnded) {
        client.write(pingPayload);
      }
    }
  }, keepaliveMs);
  keepaliveTimer.unref?.();

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = req.method ?? 'GET';
    const rawHost = req.headers.host;

    if (!isAllowedHost(rawHost, activePort)) {
      sendJson(res, 403, { error: 'Forbidden host header' });
      return;
    }

    const requestUrl = new URL(req.url ?? '/', `http://127.0.0.1:${activePort}`);
    const pathname = requestUrl.pathname;
    const originHeader = req.headers.origin;
    const isStateChanging = method !== 'GET' && method !== 'HEAD';

    if (
      !isAllowedOrigin(originHeader, activePort, {
        allowBrowserSourceNullOrigin: !isStateChanging,
      })
    ) {
      sendJson(res, 403, { error: 'Forbidden origin' });
      return;
    }

    // Read-only API routes
    if (method === 'GET' && pathname === '/api/health') {
      const state = options.stateStore.getState();
      sendJson(res, 200, {
        ok: true,
        version,
        mode: state.mode,
        gameMode: state.gameMode,
        gameModeSource: state.gameModeSource,
        uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000),
        providers: state.connection,
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/diagnostics') {
      sendJson(res, 200, {
        totals: diagnostics.getTotals(),
        lastInterval: diagnostics.getLastSnapshot(),
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/capabilities') {
      sendJson(res, 200, options.stateStore.getState().capabilities);
      return;
    }

    if (method === 'GET' && pathname === '/api/state') {
      if (requestUrl.searchParams.get('demo') === '1') {
        const demoStateStore = new StateStore(
          options.configStore.getDisplayConfig(),
          options.configStore.getConfig().osu.mode,
        );
        const demo = new DemoProvider({ tickMs: 0 });
        await demo.start({
          getConfig: () => options.configStore.getPublicConfig(),
          stateStore: demoStateStore,
        });
        demo.step();
        demo.step();
        const snap = demoStateStore.getState();
        await demo.stop();
        sendJson(res, 200, snap);
        return;
      }
      sendJson(res, 200, options.stateStore.getState());
      return;
    }

    if (method === 'GET' && pathname === '/api/config') {
      sendJson(res, 200, options.configStore.getPublicConfig());
      return;
    }

    if (method === 'GET' && pathname === '/api/urls') {
      const host = options.configStore.getConfig().server.host;
      sendJson(res, 200, buildOverlayUrls(host, activePort));
      return;
    }

    if (method === 'GET' && pathname === '/api/coach') {
      coachPollAt.set(options.historyStore, Date.now());
      options.onCoachPoll?.();
      try {
        const state = options.stateStore.getState();
        sendJson(
          res,
          200,
          buildCoachResponse({
            historyStore: options.historyStore,
            secret: options.configStore.getClientSecret(),
            adminToken,
            state,
          }),
        );
      } catch (err) {
        sendJson(res, 500, {
          error: coachErrorMessage(err, [options.configStore.getClientSecret(), adminToken]),
        });
      }
      return;
    }

    if (method === 'GET' && pathname === '/api/stream') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });

      if (requestUrl.searchParams.get('demo') === '1') {
        const demoStateStore = new StateStore(
          options.configStore.getDisplayConfig(),
          options.configStore.getConfig().osu.mode,
        );
        const demo = new DemoProvider({ tickMs: 1200 });
        const unsubDemo = demoStateStore.subscribe((next) => {
          if (!res.writableEnded) {
            res.write(`event: state\ndata: ${JSON.stringify(next)}\n\n`);
          }
        });
        await demo.start({
          getConfig: () => options.configStore.getPublicConfig(),
          stateStore: demoStateStore,
        });
        pingClients.add(res);
        req.on('close', () => {
          pingClients.delete(res);
          unsubDemo();
          void demo.stop();
        });
        return;
      }

      const initial = options.stateStore.getState();
      res.write(`event: state\ndata: ${JSON.stringify(initial)}\n\n`);
      sseClients.add(res);
      pingClients.add(res);

      req.on('close', () => {
        sseClients.delete(res);
        pingClients.delete(res);
      });
      return;
    }

    // State-changing routes require admin token + application/json
    if (pathname.startsWith('/api/') && isStateChanging) {
      const providedToken = req.headers['x-olt-admin-token'];
      const tokenStr = Array.isArray(providedToken) ? providedToken[0] : providedToken;
      if (!tokenStr || !timingSafeEqualString(tokenStr, adminToken)) {
        sendJson(res, 403, { error: 'Invalid or missing admin token' });
        return;
      }

      if (!hasJsonContentType(req.headers['content-type'])) {
        sendJson(res, 415, { error: 'Content-Type must be application/json' });
        return;
      }

      if (method === 'POST' && pathname === '/api/config') {
        try {
          const body = await readJsonBody(req);
          let newSecret: string | undefined;
          if (
            typeof body.osu === 'object' &&
            body.osu !== null &&
            !Array.isArray(body.osu) &&
            typeof (body.osu as Record<string, unknown>).clientSecret === 'string'
          ) {
            newSecret = (body.osu as Record<string, unknown>).clientSecret as string;
          }

          const updated = options.configStore.updateConfig(body, newSecret);
          options.stateStore.setDisplayConfig(updated.overlay);
          options.stateStore.setCapabilities(
            buildCapabilitiesMatrix({
              tosuEnabled: updated.tosu.enabled,
              tosuConnected: options.stateStore.getState().connection.tosuStatus === 'connected',
            }),
          );
          if (options.onConfigUpdated) {
            await options.onConfigUpdated(updated);
          }
          sendJson(res, 200, updated);
        } catch (err) {
          sendJson(res, 400, {
            error: sanitizeError(err, [options.configStore.getClientSecret(), adminToken]),
          });
        }
        return;
      }

      if (method === 'POST' && pathname === '/api/session/reset') {
        const current = options.stateStore.getState();
        const userId = current.profile.userId ?? 0;
        const resetSession = options.historyStore.resetSession({
          userId,
          mode: current.gameMode,
          currentRank: current.profile.globalRank,
          currentCountryRank: current.profile.countryRank,
          currentPp: current.profile.pp,
        });
        options.stateStore.patchState({ session: resetSession });
        sendJson(res, 200, { ok: true, session: resetSession });
        return;
      }

      if (method === 'POST' && pathname === '/api/mode') {
        let body: Record<string, unknown>;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          sendJson(res, 400, { error: sanitizeError(err, [adminToken]) });
          return;
        }
        if (!isGameMode(body.mode)) {
          sendJson(res, 400, { error: 'mode must be one of osu, taiko, fruits, mania' });
          return;
        }
        if (options.onGameModeChange) {
          await options.onGameModeChange(body.mode);
        }
        const state = options.stateStore.getState();
        sendJson(res, 200, {
          ok: true,
          gameMode: state.gameMode,
          gameModeSource: state.gameModeSource,
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/refresh') {
        if (options.onRefresh) {
          await options.onRefresh();
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      sendJson(res, 404, { error: 'Unknown API endpoint' });
      return;
    }

    // HTML / Static Routes
    if (method === 'GET' && pathname === '/') {
      const indexPath = path.join(webDir, 'index.html');
      let html = fs.existsSync(indexPath)
        ? fs.readFileSync(indexPath, 'utf8')
        : renderFallbackDashboard(adminToken);

      if (html.includes('__OLT_ADMIN_TOKEN__')) {
        html = html.replace('__OLT_ADMIN_TOKEN__', adminToken);
      } else if (!html.includes('olt-admin-token')) {
        html = html.replace(
          '</head>',
          `  <meta name="olt-admin-token" content="${adminToken}" />\n</head>`,
        );
      }

      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(html);
      return;
    }

    if (method === 'GET' && OVERLAY_ROUTES.has(pathname)) {
      const overlayPath = path.join(webDir, 'overlay.html');
      const html = fs.existsSync(overlayPath)
        ? fs.readFileSync(overlayPath, 'utf8')
        : renderFallbackOverlay(pathname);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(html);
      return;
    }

    const skinKind = method === 'GET' ? skinRequestKind(req.url ?? '/', pathname) : 'none';
    if (skinKind === 'reject') {
      sendJson(res, 404, { error: 'Not Found' });
      return;
    }
    if (skinKind === 'serve') {
      try {
        const dataDir = path.dirname(historyFilePath(options.historyStore));
        const userSkin = canonicalNamedFile(dataDir, 'skins', 'companion.svg');
        if (userSkin) {
          sendSkin(res, fs.readFileSync(userSkin));
          return;
        }
        const builtIn = path.join(webDir, 'companion.svg');
        if (!fs.existsSync(builtIn) || !fs.statSync(builtIn).isFile()) {
          sendJson(res, 404, { error: 'Not Found' });
          return;
        }
        sendSkin(res, fs.readFileSync(builtIn));
      } catch (err) {
        sendJson(res, 500, {
          error: coachErrorMessage(err, [options.configStore.getClientSecret(), adminToken]),
        });
      }
      return;
    }

    if (method === 'GET' && pathname !== '/') {
      const resolvedWebDir = path.resolve(webDir);
      const safeRel = pathname.replace(/^\/+/, '');
      const candidate = path.resolve(resolvedWebDir, safeRel);
      if (
        !candidate.startsWith(resolvedWebDir + path.sep) ||
        !fs.existsSync(candidate) ||
        fs.statSync(candidate).isDirectory()
      ) {
        sendText(res, 404, 'Not Found');
        return;
      }

      const ext = path.extname(candidate).toLowerCase();
      const mime = MIME_TYPES[ext] ?? 'application/octet-stream';
      const stream = fs.createReadStream(candidate);
      stream.on('error', (err) => {
        if (!res.headersSent) {
          sendJson(res, 500, {
            error: sanitizeError(err, [options.configStore.getClientSecret(), adminToken]),
          });
        } else if (!res.writableEnded) {
          res.end();
        }
      });
      stream.once('open', () => {
        res.writeHead(200, {
          'Content-Type': mime,
          'Cache-Control': ext === '.woff2' ? 'public, max-age=86400' : 'no-cache',
          'X-Content-Type-Options': 'nosniff',
        });
        stream.pipe(res);
      });
      return;
    }

    sendJson(res, 404, { error: 'Not Found' });
  };

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch((err) => {
      if (!res.headersSent) {
        sendJson(res, 500, {
          error: sanitizeError(err, [options.configStore.getClientSecret(), adminToken]),
        });
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });

  const config = options.configStore.getConfig();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.server.port, config.server.host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  if (addr && typeof addr === 'object') {
    activePort = addr.port;
  }

  return {
    port: activePort,
    host: config.server.host,
    adminToken,
    close: async () => {
      clearInterval(keepaliveTimer);
      unsubscribeState();
      for (const client of pingClients) {
        if (!client.writableEnded) {
          client.end();
        }
      }
      sseClients.clear();
      pingClients.clear();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
      });
    },
  };
}
