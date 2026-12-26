/** Finding words in the PDF. Case and accents don't matter. */

export interface PageText {
  /** One per piece of text, in the order the text layer has them. */
  items: string[];
}

export interface Match {
  page: string;
  /** Piece and place in it, from and to. */
  from: [number, number];
  to: [number, number];
}

function fold(text: string): { text: string; at: number[] } {
  let out = "";
  const at: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const f = text[i].normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
    for (const ch of f) {
      out += /\s/.test(ch) ? " " : ch;
      at.push(i);
    }
  }
  return { text: out, at };
}

export function findIn(page: string, { items }: PageText, query: string): Match[] {
  const q = fold(query).text.trim();
  if (!q) return [];
  let all = "";
  const spots: [number, number][] = [];
  items.forEach((item, n) => {
    const f = fold(item);
    // A word at a line's end and the next line's are two words.
    if (all && !all.endsWith(" ") && f.text && !f.text.startsWith(" ") && item !== "") {
      const glued = /[\p{L}\p{N}]$/u.test(all) && q.includes(" ");
      if (glued) {
        all += " ";
        spots.push([n, 0]);
      }
    }
    all += f.text;
    for (const i of f.at) spots.push([n, i]);
  });
  const out: Match[] = [];
  for (let i = all.indexOf(q); i >= 0; i = all.indexOf(q, i + q.length)) {
    const end = spots[i + q.length - 1];
    out.push({ page, from: spots[i], to: [end[0], end[1] + 1] });
    if (out.length > 2000) break;
  }
  return out;
}
