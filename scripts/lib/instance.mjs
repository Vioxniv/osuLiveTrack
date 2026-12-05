import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 3727;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

/**
 * Reads only server.host / server.port from config.json, without validating the rest, so the
 * launcher can find a running instance even before the app (and its schema) is loaded.
 */
export function readServerAddress(rootDir) {
  let host = DEFAULT_HOST;
  let port = DEFAULT_PORT;
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(rootDir, 'config.json'), 'utf8'));
    const server = raw && typeof raw === 'object' ? raw.server : null;
    if (server && typeof server.host === 'string' && LOOPBACK_HOSTS.has(server.host)) {
      host = server.host;
    }
    if (server && Number.isInteger(server.port) && server.port >= 0 && server.port <= 65535) {
      port = server.port;
    }
  } catch {
    // Missing or malformed config.json → defaults (the app reports config errors itself).
  }
  return { host, port };
}

export function formatBaseUrl(host, port) {
  const h = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `http://${h}:${port}`;
}

/**
 * Checks whether osuLiveTrack is already serving on host:port.
 * @returns {Promise<{ state: 'running', version: string, gameMode?: string } | { state: 'busy' } | { state: 'free' }>}
 */
export async function probeInstance(
  host,
  port,
  { timeoutMs = 1200, fetchImpl = fetch, retried = false } = {},
) {
  if (!port) return { state: 'free' }; // port 0 = ephemeral, nothing to collide with
  try {
    const res = await fetchImpl(`${formatBaseUrl(host, port)}/api/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = await res.json().catch(() => null);
    if (res.ok && body && body.ok === true && typeof body.version === 'string' && body.providers) {
      return { state: 'running', version: body.version, gameMode: body.gameMode };
    }
    return { state: 'busy' };
  } catch (err) {
    const code = err?.cause?.code ?? err?.code;
    if (code === 'ECONNREFUSED' || code === 'EADDRNOTAVAIL') return { state: 'free' };
    // A reused keep-alive socket can fail spuriously; try once more on a fresh connection.
    if (!retried && err?.name !== 'TimeoutError') {
      return probeInstance(host, port, { timeoutMs, fetchImpl, retried: true });
    }
    // Something accepts connections there but doesn't speak our API, so listen() would fail.
    return { state: 'busy' };
  }
}
