/*
 * A small fuzzy scorer for the palette. It prefers the start of the text, then the start of a
 * word, then anywhere inside, then letters in order ("thrpan" finds "ThreadPanel"). Every
 * word of the query must match something; their scores add up.
 */

function isWordChar(c: string | undefined): boolean {
  return c !== undefined && /[\p{L}\p{N}]/u.test(c);
}

/** A boundary: after a non-letter, or a lower-to-upper step in the original text. */
function startsWord(original: string, i: number): boolean {
  if (i === 0) return true;
  const prev = original[i - 1];
  if (!isWordChar(prev)) return true;
  const cur = original[i];
  return prev !== undefined && cur !== undefined && prev === prev.toLowerCase() && cur !== cur.toLowerCase();
}

/** Score of one query word against one text; null when it does not match. */
export function scoreToken(token: string, text: string): number | null {
  if (!token) return 0;
  const lower = text.toLowerCase();
  let best: number | null = null;
  let from = 0;
  for (;;) {
    const i = lower.indexOf(token, from);
    if (i < 0) break;
    let s: number;
    if (i === 0) s = 100;
    else if (startsWord(text, i)) s = 80 - Math.min(i, 30) / 2;
    else s = 40 - Math.min(i, 20) / 2;
    if (best === null || s > best) best = s;
    if (best >= 100) break;
    from = i + 1;
  }
  if (best !== null) return best;
  if (token.length < 2) return null;
  // Letters in order, preferring word starts.
  let pos = 0;
  let gaps = 0;
  let wordStarts = 0;
  for (const ch of token) {
    const j = lower.indexOf(ch, pos);
    if (j < 0) return null;
    gaps += j - pos;
    if (startsWord(text, j)) wordStarts++;
    pos = j + 1;
  }
  return Math.max(1, 14 + wordStarts * 3 - Math.min(gaps, 12));
}

export interface Field {
  text: string;
  /** How much a hit here counts (1 for the main text). */
  weight: number;
}

/** Splits a query into lower-case words. */
export function words(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

/**
 * Score of a query against several fields (title, keywords, group...): each word takes its
 * best field. Null when any word matches nothing. An empty query scores 0.
 */
export function scoreFields(query: string, fields: Field[]): number | null {
  const ws = words(query);
  let total = 0;
  for (const w of ws) {
    let best: number | null = null;
    for (const f of fields) {
      const s = scoreToken(w, f.text);
      if (s === null) continue;
      const v = s * f.weight;
      if (best === null || v > best) best = v;
    }
    if (best === null) return null;
    total += best;
  }
  const main = fields[0]?.text.length ?? 0;
  return total - Math.min(main, 80) / 40;
}
