import { decodeHtmlEntities } from '../core/text.js';
import type { ScreenState } from '../core/types.js';

export const LAZER_LOG_PATTERN_VERSION = '2026.1';

export const SCREEN_EVENT_RE =
  /OsuScreenStack#\d+\([^)]*\)\s+(entered|resume to|suspended\s+[^\s]+\s+\(waiting on)\s+(SoloPlayer|MultiplayerPlayer|PlaylistPlayer|SoloResultsScreen|SoloSongSelect|MainMenu)#/;

export const HOST_STATE_RE = /Host execution state changed to (Stopped|Stopping|Running)/;

export const SCORE_SUBMITTED_RE = /Score submission completed!\s*\(token:(\d+)\s+id:(\d+)\)/;

export const WORKING_BEATMAP_RE =
  /Invalidating working beatmap cache for (.+?) - (.+?) \(([^)]+)\) \[([^\]]+)\]/;

export const NETWORK_BEATMAP_RE =
  /https:\/\/osu\.ppy\.sh\/api\/v2\/beatmaps\/(\d+)\/(?:solo\/)?scores/;

export const NETWORK_BEATMAPSET_RE = /https:\/\/osu\.ppy\.sh\/api\/v2\/beatmapsets\/(\d+)/;

export type RuntimeLogEvent =
  | { type: 'screen'; screenState: ScreenState; lazerRunning: boolean }
  | { type: 'host-stopped' }
  | { type: 'score-submitted'; token: string; scoreId: number }
  | {
      type: 'beatmap-fallback';
      artist: string;
      title: string;
      mapper: string;
      difficulty: string;
    };

export type NetworkLogEvent =
  | { type: 'beatmap-id'; beatmapId: number }
  | { type: 'beatmapset-id'; beatmapSetId: number };

export function parseRuntimeLine(line: string): RuntimeLogEvent | null {
  const screenMatch = SCREEN_EVENT_RE.exec(line);
  if (screenMatch?.[2]) {
    const screen = screenMatch[2];
    if (screen === 'SoloPlayer' || screen === 'MultiplayerPlayer' || screen === 'PlaylistPlayer') {
      // Leaving results unwinds the stack through the finished Player ("resume to SoloPlayer"
      // then "resume to SoloSongSelect"); only entering a Player means a play started.
      if (screenMatch[1] === 'resume to') return null;
      return { type: 'screen', screenState: 'PLAYING', lazerRunning: true };
    }
    if (screen === 'SoloResultsScreen') {
      return { type: 'screen', screenState: 'RESULTS', lazerRunning: true };
    }
    if (screen === 'SoloSongSelect') {
      return { type: 'screen', screenState: 'BROWSING', lazerRunning: true };
    }
    if (screen === 'MainMenu') {
      return { type: 'screen', screenState: 'IDLE', lazerRunning: true };
    }
  }

  const hostMatch = HOST_STATE_RE.exec(line);
  if (hostMatch?.[1] === 'Stopped' || hostMatch?.[1] === 'Stopping') {
    return { type: 'host-stopped' };
  }

  const scoreMatch = SCORE_SUBMITTED_RE.exec(line);
  if (scoreMatch?.[1] && scoreMatch[2]) {
    const scoreId = Number(scoreMatch[2]);
    if (Number.isFinite(scoreId)) {
      return { type: 'score-submitted', token: scoreMatch[1], scoreId };
    }
  }

  const mapMatch = WORKING_BEATMAP_RE.exec(line);
  if (mapMatch?.[1] && mapMatch[2] && mapMatch[3] && mapMatch[4]) {
    return {
      type: 'beatmap-fallback',
      artist: decodeHtmlEntities(mapMatch[1].trim()),
      title: decodeHtmlEntities(mapMatch[2].trim()),
      mapper: decodeHtmlEntities(mapMatch[3].trim()),
      difficulty: decodeHtmlEntities(mapMatch[4].trim()),
    };
  }

  return null;
}

export function parseNetworkLine(line: string): NetworkLogEvent | null {
  const mapMatch = NETWORK_BEATMAP_RE.exec(line);
  if (mapMatch?.[1]) {
    const beatmapId = Number(mapMatch[1]);
    if (Number.isFinite(beatmapId) && beatmapId > 0) {
      return { type: 'beatmap-id', beatmapId };
    }
  }

  const setMatch = NETWORK_BEATMAPSET_RE.exec(line);
  if (setMatch?.[1]) {
    const beatmapSetId = Number(setMatch[1]);
    if (Number.isFinite(beatmapSetId) && beatmapSetId > 0) {
      return { type: 'beatmapset-id', beatmapSetId };
    }
  }

  return null;
}
