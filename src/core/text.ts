const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/**
 * Decode HTML entities in display text. Some osu! API responses (notably scores served right
 * after submission) carry HTML-escaped names such as `Mike Ace &amp; Shin's`; the overlay
 * escapes text itself, so leaving them in would show a literal "&amp;" on stream.
 */
export function decodeHtmlEntities(text: string): string {
  // Repeat for double-escaped input (`&amp;amp;`), bounded so hostile input can't loop.
  let out = text;
  for (let i = 0; i < 3 && out.includes('&'); i += 1) {
    const next = decodeOnce(out);
    if (next === out) break;
    out = next;
  }
  return out;
}

function decodeOnce(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body: string) => {
    if (body[0] === '#') {
      const code =
        body[1] === 'x' || body[1] === 'X'
          ? Number.parseInt(body.slice(2), 16)
          : Number(body.slice(1));
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? match;
  });
}
