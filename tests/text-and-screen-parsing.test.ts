import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeHtmlEntities } from '../src/core/text.js';
import { parseRuntimeLine } from '../src/providers/lazer-log-patterns.js';
import { beatmapIdentityKey } from '../src/providers/osu-api-provider.js';

describe('decodeHtmlEntities', () => {
  it('decodes named and numeric entities', () => {
    assert.equal(
      decodeHtmlEntities("Mike Ace &amp; Shin's 4K Hyper"),
      "Mike Ace & Shin's 4K Hyper",
    );
    assert.equal(decodeHtmlEntities('A &lt;3 B &quot;x&quot; &#39;y&#x27;'), 'A <3 B "x" \'y\'');
  });

  it('decodes double-escaped text', () => {
    assert.equal(decodeHtmlEntities('A &amp;amp; B'), 'A & B');
  });

  it('leaves plain text and unknown entities untouched', () => {
    assert.equal(decodeHtmlEntities('Tom & Jerry'), 'Tom & Jerry');
    assert.equal(decodeHtmlEntities('&bogus; &#0;'), '&bogus; &#0;');
  });

  it('makes escaped and plain names share an identity key', () => {
    assert.equal(
      beatmapIdentityKey('HHH', 'Ignited Night', '[4K] Mike Ace &amp; Shin&#39;s Hyper'),
      beatmapIdentityKey('HHH', 'Ignited Night', "Mike Ace & Shin's Hyper"),
    );
  });
});

describe('parseRuntimeLine screen events', () => {
  const line = (rest: string) =>
    `2026-12-05 07:19:53 [verbose]: 📺 OsuScreenStack#1(depth:5) ${rest}`;

  it('treats entering a Player as PLAYING', () => {
    assert.deepEqual(parseRuntimeLine(line('entered SoloPlayer#573')), {
      type: 'screen',
      screenState: 'PLAYING',
      lazerRunning: true,
    });
    assert.equal(
      parseRuntimeLine(line('suspended PlayerLoader#572 (waiting on SoloPlayer#573)'))?.type,
      'screen',
    );
  });

  it('ignores the stack unwinding through a finished Player after results', () => {
    assert.equal(parseRuntimeLine(line('resume to SoloPlayer#573')), null);
    assert.deepEqual(parseRuntimeLine(line('resume to SoloSongSelect#216')), {
      type: 'screen',
      screenState: 'BROWSING',
      lazerRunning: true,
    });
  });

  it('decodes entities in log beatmap names', () => {
    const ev = parseRuntimeLine(
      '2026-12-05 07:22:41 [verbose]: Invalidating working beatmap cache for A &amp; B - Song (Mapper) [Hard]',
    );
    assert.equal(ev?.type === 'beatmap-fallback' ? ev.artist : null, 'A & B');
  });
});
