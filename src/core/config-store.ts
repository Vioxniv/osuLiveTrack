import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import {
  type AppConfig,
  type OverlayDisplayConfig,
  type PanelId,
  type PublicConfig,
  SLOT_DEFAULTS,
} from './types.js';

const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Expected #RRGGBB hex color');

const panelIdSchema = z.enum(['now-playing', 'live', 'session', 'recent-best', 'rank-graph']);

const overlaySchema = z
  .object({
    theme: z
      .enum(['vidoxlabs', 'dark-glass', 'osu-pink', 'minimal-transparent'])
      .default('vidoxlabs'),
    layout: z.enum(['slot', 'slot-compact', 'wide', 'compact', 'minimal']).default('slot'),
    w: z.number().int().min(SLOT_DEFAULTS.minW).max(SLOT_DEFAULTS.maxW).default(SLOT_DEFAULTS.w),
    h: z.number().int().min(SLOT_DEFAULTS.minH).max(SLOT_DEFAULTS.maxH).default(SLOT_DEFAULTS.h),
    scale: z.number().min(0.25).max(4).default(1),
    accent: hexColorSchema.default('#8B5CF6'),
    accent2: hexColorSchema.default('#06B6D4'),
    radius: z.number().int().min(0).max(32).default(16),
    opacity: z.number().min(0).max(1).default(0.88),
    glass: z.boolean().default(true),
    days: z.union([z.literal(7), z.literal(14), z.literal(30)]).default(7),
    panels: z.array(panelIdSchema).default(['now-playing', 'live', 'session', 'rank-graph']),
    order: z.array(panelIdSchema).default(['now-playing', 'live', 'session', 'rank-graph']),
    showMods: z.boolean().default(true),
    showHitCounts: z.boolean().default(true),
    showPpIfFc: z.boolean().default(true),
    compactWhenIdle: z.boolean().default(false),
    recentBestCount: z.number().int().min(1).max(20).default(5),
    units: z.enum(['short', 'exact']).default('short'),
  })
  .default({
    theme: 'vidoxlabs',
    layout: 'slot',
    w: SLOT_DEFAULTS.w,
    h: SLOT_DEFAULTS.h,
    scale: 1,
    accent: '#8B5CF6',
    accent2: '#06B6D4',
    radius: 16,
    opacity: 0.88,
    glass: true,
    days: 7,
    panels: ['now-playing', 'live', 'session', 'rank-graph'],
    order: ['now-playing', 'live', 'session', 'rank-graph'],
    showMods: true,
    showHitCounts: true,
    showPpIfFc: true,
    compactWhenIdle: false,
    recentBestCount: 5,
    units: 'short',
  });

export const appConfigSchema = z.object({
  osu: z
    .object({
      username: z.string().trim().default(''),
      mode: z.enum(['osu', 'taiko', 'fruits', 'mania']).default('osu'),
      autoDetectMode: z.boolean().default(true),
      clientId: z.string().trim().default(''),
    })
    .default({ username: '', mode: 'osu', autoDetectMode: true, clientId: '' }),
  lazer: z
    .object({
      logsPath: z.string().trim().min(1).default('auto'),
    })
    .default({ logsPath: 'auto' }),
  tosu: z
    .object({
      enabled: z.boolean().default(false),
      url: z
        .string()
        .trim()
        .refine((v) => v.startsWith('ws://') || v.startsWith('wss://'), {
          message: 'tosu.url must start with ws:// or wss://',
        })
        .default('ws://127.0.0.1:24050/websocket/v2'),
    })
    .default({ enabled: false, url: 'ws://127.0.0.1:24050/websocket/v2' }),
  server: z
    .object({
      host: z
        .string()
        .trim()
        .refine((h) => h === '127.0.0.1' || h === 'localhost' || h === '::1', {
          message: 'server.host must be a loopback address (127.0.0.1, localhost, or ::1)',
        })
        .default('127.0.0.1'),
      port: z.number().int().min(0).max(65535).default(3727),
      pollIntervalSeconds: z.number().int().min(15).max(3600).default(60),
    })
    .default({ host: '127.0.0.1', port: 3727, pollIntervalSeconds: 60 }),
  overlay: overlaySchema,
  session: z
    .object({
      autoResetAfterIdleMinutes: z.number().int().min(0).max(10080).default(240),
    })
    .default({ autoResetAfterIdleMinutes: 240 }),
  diagnostics: z
    .object({
      /** Append performance metrics to data/logs/metrics.jsonl (no secrets or usernames). */
      enabled: z.boolean().default(true),
      intervalSeconds: z.number().int().min(10).max(3600).default(60),
    })
    .default({ enabled: true, intervalSeconds: 60 }),
});

export function getDefaultConfig(): AppConfig {
  return appConfigSchema.parse({});
}

export function detectLazerLogsPath(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir(),
): string {
  if (platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Application Support', 'osu', 'logs');
  }
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    return path.join(appData, 'osu', 'logs');
  }
  const xdg = env.XDG_DATA_HOME || path.join(homeDir, '.local', 'share');
  return path.join(xdg, 'osu', 'logs');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function deepMerge(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base };
  for (const [key, val] of Object.entries(patch)) {
    if (val === undefined) continue;
    if (isPlainObject(val) && isPlainObject(result[key])) {
      result[key] = deepMerge(result[key] as Record<string, unknown>, val);
    } else {
      result[key] = val;
    }
  }
  return result;
}

function readJsonFile(filePath: string): Record<string, unknown> | null {
  if (!fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) return null;
  const parsed: unknown = JSON.parse(raw);
  if (!isPlainObject(parsed)) {
    throw new Error(`Expected JSON object in ${path.basename(filePath)}`);
  }
  return parsed;
}

function stripForbiddenSecrets(raw: Record<string, unknown>): Record<string, unknown> {
  const cleaned = { ...raw };
  if (isPlainObject(cleaned.osu)) {
    const osu = { ...cleaned.osu };
    if ('clientSecret' in osu) {
      delete osu.clientSecret;
    }
    cleaned.osu = osu;
  }
  return cleaned;
}

export interface ConfigStoreOptions {
  rootDir?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  homeDir?: string;
}

export class ConfigStore {
  private readonly rootDir: string;
  private readonly configPath: string;
  private readonly localSecretPath: string;
  private readonly altSecretPath: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly platform: NodeJS.Platform;
  private readonly homeDir: string;
  private config: AppConfig;
  private clientSecret: string | null = null;

  constructor(options: ConfigStoreOptions = {}) {
    this.rootDir = options.rootDir ?? process.cwd();
    this.configPath = path.join(this.rootDir, 'config.json');
    this.localSecretPath = path.join(this.rootDir, 'config.local.json');
    this.altSecretPath = path.join(this.rootDir, '.secrets', 'osu.json');
    this.env = options.env ?? process.env;
    this.platform = options.platform ?? process.platform;
    this.homeDir = options.homeDir ?? os.homedir();
    this.config = getDefaultConfig();
    this.reload();
  }

  reload(): void {
    const fileRaw = readJsonFile(this.configPath);
    const cleaned = fileRaw ? stripForbiddenSecrets(fileRaw) : {};
    const parsed = appConfigSchema.safeParse(cleaned);
    if (!parsed.success) {
      const details = parsed.error.issues
        .map((issue) => `${issue.path.join('.') || 'config'}: ${issue.message}`)
        .join('; ');
      throw new Error(`Invalid config.json: ${details}`);
    }

    const nextConfig: AppConfig = parsed.data;
    if (this.env.OSU_CLIENT_ID?.trim()) {
      nextConfig.osu.clientId = this.env.OSU_CLIENT_ID.trim();
    }
    if (this.env.OSU_USERNAME?.trim()) {
      nextConfig.osu.username = this.env.OSU_USERNAME.trim();
    }

    this.config = nextConfig;
    this.clientSecret = this.loadSecret();
  }

  private loadSecret(): string | null {
    const envSecret = this.env.OSU_CLIENT_SECRET?.trim();
    if (envSecret) return envSecret;

    for (const candidate of [this.localSecretPath, this.altSecretPath]) {
      try {
        const raw = readJsonFile(candidate);
        if (!raw) continue;
        const direct = typeof raw.clientSecret === 'string' ? raw.clientSecret.trim() : '';
        const nested =
          isPlainObject(raw.osu) && typeof raw.osu.clientSecret === 'string'
            ? raw.osu.clientSecret.trim()
            : '';
        const found = direct || nested;
        if (found) return found;
      } catch {
        // Ignore malformed optional secret files without crashing startup
      }
    }
    return null;
  }

  getConfig(): AppConfig {
    return structuredClone(this.config);
  }

  getPublicConfig(): PublicConfig {
    return {
      ...structuredClone(this.config),
      hasClientSecret: Boolean(this.clientSecret),
      detectedLogsPath: this.resolveLogsPath(),
    };
  }

  getDisplayConfig(): OverlayDisplayConfig {
    return structuredClone(this.config.overlay);
  }

  getClientSecret(): string | null {
    return this.clientSecret;
  }

  hasCredentials(): boolean {
    return Boolean(
      this.config.osu.username.trim() &&
        this.config.osu.clientId.trim() &&
        this.clientSecret?.trim(),
    );
  }

  /** osu!lazer data directory (holds game.ini); the parent of the logs folder, which also covers custom storage locations. */
  resolveLazerDataDir(): string {
    return path.dirname(path.resolve(this.resolveLogsPath()));
  }

  resolveLogsPath(): string {
    if (this.config.lazer.logsPath && this.config.lazer.logsPath !== 'auto') {
      return this.config.lazer.logsPath;
    }
    return detectLazerLogsPath(this.platform, this.env, this.homeDir);
  }

  updateConfig(patch: Record<string, unknown>, newSecret?: string): PublicConfig {
    const sanitizedPatch = stripForbiddenSecrets(patch);
    const merged = deepMerge(this.config as unknown as Record<string, unknown>, sanitizedPatch);
    const parsed = appConfigSchema.safeParse(merged);
    if (!parsed.success) {
      const details = parsed.error.issues
        .map((issue) => `${issue.path.join('.') || 'config'}: ${issue.message}`)
        .join('; ');
      throw new Error(`Invalid configuration update: ${details}`);
    }

    // Ensure panels & order never hold duplicates
    const dedupePanels = (items: PanelId[]): PanelId[] => [...new Set(items)];
    parsed.data.overlay.panels = dedupePanels(parsed.data.overlay.panels);
    parsed.data.overlay.order = dedupePanels(parsed.data.overlay.order);

    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
    fs.writeFileSync(this.configPath, `${JSON.stringify(parsed.data, null, 2)}\n`, 'utf8');
    this.config = parsed.data;

    if (typeof newSecret === 'string' && newSecret.trim().length > 0) {
      const trimmed = newSecret.trim();
      fs.writeFileSync(
        this.localSecretPath,
        `${JSON.stringify({ osu: { clientSecret: trimmed } }, null, 2)}\n`,
        { encoding: 'utf8', mode: 0o600 },
      );
      this.clientSecret = trimmed;
    }

    return this.getPublicConfig();
  }
}
