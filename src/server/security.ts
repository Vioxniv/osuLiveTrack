import crypto from 'node:crypto';

export function generateAdminToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function timingSafeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function isAllowedHost(hostHeader: string | undefined, activePort: number): boolean {
  if (!hostHeader) return false;
  const trimmed = hostHeader.trim().toLowerCase();

  // Extract host and optional port, supporting IPv6 bracket notation [::1]:3727
  let hostname = trimmed;
  let portPart: string | null = null;

  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx === -1) return false;
    hostname = trimmed.slice(0, closeIdx + 1);
    const rest = trimmed.slice(closeIdx + 1);
    if (rest.startsWith(':')) {
      portPart = rest.slice(1);
    } else if (rest.length > 0) {
      return false;
    }
  } else {
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx !== -1) {
      hostname = trimmed.slice(0, colonIdx);
      portPart = trimmed.slice(colonIdx + 1);
    }
  }

  if (!LOOPBACK_HOSTS.has(hostname)) return false;
  if (portPart === null) return activePort === 80;
  return portPart === String(activePort);
}

export function isLoopbackOrigin(originHeader: string, activePort: number): boolean {
  try {
    const url = new URL(originHeader);
    if (url.protocol !== 'http:') return false;
    const expectedPort = url.port || '80';
    if (expectedPort !== String(activePort)) return false;
    return url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  } catch {
    return false;
  }
}

export function isAllowedOrigin(
  originHeader: string | undefined,
  activePort: number,
  options: { allowBrowserSourceNullOrigin: boolean },
): boolean {
  if (!originHeader) return true;
  if (
    options.allowBrowserSourceNullOrigin &&
    (originHeader === 'null' || originHeader.startsWith('file://'))
  ) {
    return true;
  }
  return isLoopbackOrigin(originHeader, activePort);
}

export function hasJsonContentType(contentTypeHeader: string | undefined): boolean {
  if (!contentTypeHeader) return false;
  const mediaType = contentTypeHeader.split(';')[0]?.trim().toLowerCase();
  return mediaType === 'application/json';
}

export function sanitizeError(
  err: unknown,
  secrets: Array<string | null | undefined> = [],
): string {
  const raw = err instanceof Error ? err.message : String(err);
  let cleaned = raw;

  for (const secret of secrets) {
    if (secret && secret.trim().length > 0) {
      cleaned = cleaned.split(secret).join('[REDACTED]');
    }
  }

  cleaned = cleaned
    .replace(/\bBearer\s+[A-Za-z0-9._-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:gho|ghp|ghu|ghs|github_pat)_[A-Za-z0-9_]{12,}/g, '[REDACTED_TOKEN]')
    .replace(/(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\)[^\s"']+/g, '[LOCAL_PATH]');

  return cleaned.slice(0, 240);
}
