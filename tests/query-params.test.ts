import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseOverlayQueryParams } from '../src/server/query-params.js';

describe('parseOverlayQueryParams', () => {
  it('parses valid query parameters and ignores unknown or invalid ones', () => {
    const params = new URLSearchParams(
      'layout=slot-compact&w=462&h=256&scale=1.5&theme=vidoxlabs&accent=%238B5CF6&accent2=%2306B6D4&radius=14&opacity=0.9&glass=1&days=30&panels=now-playing,rank-graph,bogus&order=rank-graph,now-playing&hide=live&hideStats=1&lang=en-US&demo=1&debug=0&fps=30&unknown=evil',
    );

    const parsed = parseOverlayQueryParams(params);
    assert.equal(parsed.layout, 'slot-compact');
    assert.equal(parsed.w, 462);
    assert.equal(parsed.h, 256);
    assert.equal(parsed.scale, 1.5);
    assert.equal(parsed.theme, 'vidoxlabs');
    assert.equal(parsed.accent, '#8B5CF6');
    assert.equal(parsed.accent2, '#06B6D4');
    assert.equal(parsed.radius, 14);
    assert.equal(parsed.opacity, 0.9);
    assert.equal(parsed.glass, true);
    assert.equal(parsed.days, 30);
    assert.deepEqual(parsed.panels, ['now-playing', 'rank-graph']);
    assert.deepEqual(parsed.order, ['rank-graph', 'now-playing']);
    assert.deepEqual(parsed.hide, ['live']);
    assert.equal(parsed.hideStats, true);
    assert.equal(parsed.lang, 'en-US');
    assert.equal(parsed.demo, true);
    assert.equal(parsed.debug, false);
    assert.equal(parsed.fps, 30);
    assert.equal('unknown' in parsed, false);
  });

  it('rejects out-of-range numbers and malformed hex colors', () => {
    const params = new URLSearchParams(
      'w=9999&h=50&scale=10&accent=red&accent2=%2312345&days=99&fps=5&theme=invalid',
    );
    const parsed = parseOverlayQueryParams(params);
    assert.deepEqual(parsed, {});
  });
});
