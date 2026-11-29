import {
  type OverlayLayout,
  type PanelId,
  SLOT_DEFAULTS,
  type ThemePreset,
} from '../core/types.js';

export interface ValidatedOverlayParams {
  layout?: OverlayLayout;
  w?: number;
  h?: number;
  scale?: number;
  theme?: ThemePreset;
  accent?: string;
  accent2?: string;
  radius?: number;
  opacity?: number;
  glass?: boolean;
  days?: 7 | 14 | 30;
  panels?: PanelId[];
  order?: PanelId[];
  hide?: PanelId[];
  hideStats?: boolean;
  lang?: string;
  demo?: boolean;
  debug?: boolean;
  fps?: number;
}

const VALID_LAYOUTS = new Set<OverlayLayout>([
  'slot',
  'slot-compact',
  'wide',
  'compact',
  'minimal',
]);
const VALID_THEMES = new Set<ThemePreset>([
  'vidoxlabs',
  'dark-glass',
  'osu-pink',
  'minimal-transparent',
]);
const VALID_PANELS = new Set<PanelId>([
  'now-playing',
  'live',
  'session',
  'recent-best',
  'rank-graph',
]);
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const LANG_RE = /^[a-zA-Z]{2}(?:-[a-zA-Z0-9]{2,4})?$/;

function parseBoundedInt(raw: string | null, min: number, max: number): number | undefined {
  if (raw === null || raw.trim() === '') return undefined;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < min || num > max) return undefined;
  return num;
}

function parseBoundedFloat(raw: string | null, min: number, max: number): number | undefined {
  if (raw === null || raw.trim() === '') return undefined;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < min || num > max) return undefined;
  return num;
}

function parseBoolFlag(raw: string | null): boolean | undefined {
  if (raw === '1' || raw === 'true') return true;
  if (raw === '0' || raw === 'false') return false;
  return undefined;
}

function parsePanelList(raw: string | null): PanelId[] | undefined {
  if (raw === null || raw.trim() === '') return undefined;
  const parsed = raw
    .split(',')
    .map((item) => item.trim() as PanelId)
    .filter((item) => VALID_PANELS.has(item));
  const unique = [...new Set(parsed)];
  return unique.length > 0 ? unique : undefined;
}

export function parseOverlayQueryParams(searchParams: URLSearchParams): ValidatedOverlayParams {
  const result: ValidatedOverlayParams = {};

  const layout = searchParams.get('layout') as OverlayLayout | null;
  if (layout && VALID_LAYOUTS.has(layout)) {
    result.layout = layout;
  }

  const w = parseBoundedInt(searchParams.get('w'), SLOT_DEFAULTS.minW, SLOT_DEFAULTS.maxW);
  if (w !== undefined) result.w = w;

  const h = parseBoundedInt(searchParams.get('h'), SLOT_DEFAULTS.minH, SLOT_DEFAULTS.maxH);
  if (h !== undefined) result.h = h;

  const scale = parseBoundedFloat(searchParams.get('scale'), 0.25, 4);
  if (scale !== undefined) result.scale = scale;

  const theme = searchParams.get('theme') as ThemePreset | null;
  if (theme && VALID_THEMES.has(theme)) {
    result.theme = theme;
  }

  const accent = searchParams.get('accent');
  if (accent && HEX_COLOR_RE.test(accent)) {
    result.accent = accent;
  }

  const accent2 = searchParams.get('accent2');
  if (accent2 && HEX_COLOR_RE.test(accent2)) {
    result.accent2 = accent2;
  }

  const radius = parseBoundedInt(searchParams.get('radius'), 0, 32);
  if (radius !== undefined) result.radius = radius;

  const opacity = parseBoundedFloat(searchParams.get('opacity'), 0, 1);
  if (opacity !== undefined) result.opacity = opacity;

  const glass = parseBoolFlag(searchParams.get('glass'));
  if (glass !== undefined) result.glass = glass;

  const daysRaw = parseBoundedInt(searchParams.get('days'), 7, 30);
  if (daysRaw === 7 || daysRaw === 14 || daysRaw === 30) {
    result.days = daysRaw;
  }

  const panels = parsePanelList(searchParams.get('panels'));
  if (panels) result.panels = panels;

  const order = parsePanelList(searchParams.get('order'));
  if (order) result.order = order;

  const hide = parsePanelList(searchParams.get('hide'));
  if (hide) result.hide = hide;

  const hideStats = parseBoolFlag(searchParams.get('hideStats'));
  if (hideStats !== undefined) result.hideStats = hideStats;

  const lang = searchParams.get('lang');
  if (lang && LANG_RE.test(lang)) {
    result.lang = lang;
  }

  const demo = parseBoolFlag(searchParams.get('demo'));
  if (demo !== undefined) result.demo = demo;

  const debug = parseBoolFlag(searchParams.get('debug'));
  if (debug !== undefined) result.debug = debug;

  const fps = parseBoundedInt(searchParams.get('fps'), 10, 60);
  if (fps !== undefined) result.fps = fps;

  return result;
}
