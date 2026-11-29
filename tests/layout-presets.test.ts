import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { appConfigSchema } from '../src/core/config-store.js';
import { SLOT_DEFAULTS } from '../src/core/types.js';
import { parseOverlayQueryParams } from '../src/server/query-params.js';

const PRESETS = [
  { layout: 'slot', w: SLOT_DEFAULTS.w, h: SLOT_DEFAULTS.h },
  { layout: 'slot-compact', w: SLOT_DEFAULTS.compactW, h: SLOT_DEFAULTS.compactH },
  { layout: 'wide', w: SLOT_DEFAULTS.wideW, h: SLOT_DEFAULTS.wideH },
  { layout: 'compact', w: 360, h: 120 },
  { layout: 'minimal', w: 360, h: 56 },
] as const;

describe('Layout presets consistency', () => {
  it('all layout presets pass Zod config schema, query parser, and dashboard min/max bounds', () => {
    const indexHtml = fs.readFileSync(path.resolve(process.cwd(), 'web', 'index.html'), 'utf8');
    const hInputMatch = /id="overlay-h"[^>]*min="(\d+)"[^>]*max="(\d+)"/.exec(indexHtml);
    assert.ok(hInputMatch, 'Expected overlay-h min/max attributes in web/index.html');
    const htmlMinH = Number(hInputMatch[1]);
    const htmlMaxH = Number(hInputMatch[2]);
    assert.equal(htmlMinH, SLOT_DEFAULTS.minH);
    assert.equal(htmlMaxH, SLOT_DEFAULTS.maxH);

    for (const preset of PRESETS) {
      const cfg = appConfigSchema.safeParse({ overlay: preset });
      assert.equal(cfg.success, true, `Schema rejected ${preset.layout}`);

      const qs = parseOverlayQueryParams(
        new URLSearchParams(`layout=${preset.layout}&w=${preset.w}&h=${preset.h}`),
      );
      assert.equal(qs.layout, preset.layout);
      assert.equal(qs.w, preset.w);
      assert.equal(qs.h, preset.h);
      assert.ok(preset.h >= htmlMinH && preset.h <= htmlMaxH);
    }
  });
});
