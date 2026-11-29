import WebSocket from 'ws';
import { buildCapabilitiesMatrix, createEmptyLivePlay } from '../core/state-store.js';
import type { LivePlayState } from '../core/types.js';
import type { DataProvider, ProviderContext } from './types.js';

export interface TosuV2Payload {
  state?: { number?: number; name?: string };
  beatmap?: {
    time?: { live?: number; lastObject?: number };
    stats?: { stars?: { total?: number } };
  };
  play?: {
    accuracy?: number;
    combo?: { current?: number; max?: number };
    pp?: { current?: number; fc?: number; maxAchievable?: number };
    hits?: {
      '300'?: number;
      '100'?: number;
      '50'?: number;
      '0'?: number;
      geki?: number;
      katu?: number;
    };
    rank?: { current?: string };
    unstableRate?: number;
    mods?: { name?: string };
  };
}

function parseModsString(modsName: string | undefined): string[] {
  if (!modsName || modsName === 'NM') return [];
  const list: string[] = [];
  for (let i = 0; i < modsName.length; i += 2) {
    const chunk = modsName.slice(i, i + 2).toUpperCase();
    if (chunk.length === 2) list.push(chunk);
  }
  return list;
}

export function mapTosuPayloadToLive(payload: TosuV2Payload): {
  live: LivePlayState;
  modAdjustedStars: number | null;
} {
  const isPlaying = payload.state?.number === 2 || payload.state?.name === 'play';
  const play = payload.play;

  if (!isPlaying || !play) {
    return {
      live: createEmptyLivePlay(),
      modAdjustedStars: payload.beatmap?.stats?.stars?.total ?? null,
    };
  }

  const liveTime = payload.beatmap?.time?.live ?? null;
  const lastObj = payload.beatmap?.time?.lastObject ?? null;
  const progressPct =
    liveTime !== null && lastObj !== null && lastObj > 0
      ? Math.max(0, Math.min(100, Math.round((liveTime / lastObj) * 100)))
      : null;

  const mods = parseModsString(play.mods?.name);

  return {
    live: {
      active: true,
      accuracy: typeof play.accuracy === 'number' ? Math.round(play.accuracy * 100) / 100 : null,
      combo: play.combo?.current ?? null,
      maxCombo: play.combo?.max ?? null,
      currentPp: typeof play.pp?.current === 'number' ? Math.round(play.pp.current) : null,
      ppIfFc: typeof play.pp?.fc === 'number' ? Math.round(play.pp.fc) : null,
      ppIfSs: typeof play.pp?.maxAchievable === 'number' ? Math.round(play.pp.maxAchievable) : null,
      hits: play.hits
        ? {
            count300: play.hits['300'] ?? null,
            count100: play.hits['100'] ?? null,
            count50: play.hits['50'] ?? null,
            countMiss: play.hits['0'] ?? null,
            countGeki: play.hits.geki ?? null,
            countKatu: play.hits.katu ?? null,
          }
        : null,
      grade: play.rank?.current ?? null,
      progressPct,
      unstableRate:
        typeof play.unstableRate === 'number' ? Math.round(play.unstableRate * 10) / 10 : null,
      mods,
      source: 'tosu',
    },
    modAdjustedStars: payload.beatmap?.stats?.stars?.total ?? null,
  };
}

export interface TosuProviderOptions {
  platform?: NodeJS.Platform;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
}

export class TosuProvider implements DataProvider {
  readonly name = 'tosu';
  private readonly platform: NodeJS.Platform;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;

  private ctx: ProviderContext | null = null;
  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private attempt = 0;
  private stopped = false;

  constructor(options: TosuProviderOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.reconnectBaseMs = options.reconnectBaseMs ?? 1000;
    this.reconnectMaxMs = options.reconnectMaxMs ?? 30_000;
  }

  async start(ctx: ProviderContext): Promise<void> {
    this.ctx = ctx;
    this.stopped = false;
    this.attempt = 0;

    const cfg = ctx.getConfig();
    if (!cfg.tosu.enabled) {
      this.updateStatus('disabled', false);
      return;
    }

    if (this.platform === 'darwin') {
      this.updateStatus('unsupported', false);
      return;
    }

    this.connect();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      const socket = this.ws;
      this.ws = null;
      socket.removeAllListeners('open');
      socket.removeAllListeners('message');
      socket.removeAllListeners('close');
      // Keep an error listener attached until close/terminate settles (ws emits error on CONNECTING abort)
      if (socket.listenerCount('error') === 0) {
        socket.on('error', () => {});
      }
      if (socket.readyState === WebSocket.CONNECTING) {
        socket.terminate();
      } else if (socket.readyState === WebSocket.OPEN) {
        socket.close();
      }
    }
    if (this.ctx) {
      this.ctx.stateStore.replaceState((prev) => ({
        ...prev,
        live: prev.live.source === 'tosu' ? createEmptyLivePlay() : prev.live,
      }));
    }
    this.ctx = null;
  }

  private updateStatus(
    tosuStatus: 'connected' | 'disconnected' | 'disabled' | 'unsupported',
    tosuConnected: boolean,
  ): void {
    if (!this.ctx) return;
    const cfg = this.ctx.getConfig();
    this.ctx.stateStore.setConnection({ tosuStatus });
    this.ctx.stateStore.setCapabilities(
      buildCapabilitiesMatrix({
        platform: this.platform,
        tosuEnabled: cfg.tosu.enabled,
        tosuConnected,
      }),
    );
  }

  private connect(): void {
    if (this.stopped || !this.ctx) return;
    const url = this.ctx.getConfig().tosu.url;

    try {
      const ws = new WebSocket(url);
      this.ws = ws;

      ws.on('open', () => {
        this.attempt = 0;
        this.updateStatus('connected', true);
      });

      ws.on('message', (data) => {
        if (this.stopped || !this.ctx) return;
        try {
          const payload = JSON.parse(data.toString()) as TosuV2Payload;
          const mapped = mapTosuPayloadToLive(payload);
          const hasPlayMods = mapped.live.active && payload.play?.mods !== undefined;
          this.ctx.stateStore.replaceState((prev) => ({
            ...prev,
            live: mapped.live,
            currentMap: prev.currentMap
              ? {
                  ...prev.currentMap,
                  stars: mapped.modAdjustedStars ?? prev.currentMap.stars,
                  mods: hasPlayMods ? mapped.live.mods : prev.currentMap.mods,
                }
              : prev.currentMap,
          }));
        } catch {
          // Ignore malformed tosu frames
        }
      });

      ws.on('close', () => {
        this.ws = null;
        if (!this.stopped && this.ctx) {
          this.ctx.stateStore.replaceState((prev) => ({
            ...prev,
            live: prev.live.source === 'tosu' ? createEmptyLivePlay() : prev.live,
          }));
          this.updateStatus('disconnected', false);
          this.scheduleReconnect();
        }
      });

      ws.on('error', () => {
        // Error is followed by close; handled silently for graceful degradation
      });
    } catch {
      this.updateStatus('disconnected', false);
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const exp = Math.min(this.reconnectMaxMs, this.reconnectBaseMs * 2 ** this.attempt);
    const jitter = Math.floor(Math.random() * Math.min(250, Math.max(10, Math.floor(exp * 0.2))));
    this.attempt += 1;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, exp + jitter);
    this.reconnectTimer.unref?.();
  }
}
