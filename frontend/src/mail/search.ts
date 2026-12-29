/** One box to search or ask. */

const ASKING = /^(when|who|whose|what|what's|where|which|how|why|do|does|did|is|are|was|were|has|have|had|am|can|could|will|find me|show me|tell me)\b/i;

/** Reads like a question, not like words to look for. */
export function isQuestion(typed: string): boolean {
  const words = typed.trim();
  return /\?\s*$/.test(words) || (ASKING.test(words) && words.split(/\s+/).length > 2);
}

/** The words you typed, longest first, for marking them. */
function typedWords(typed: string): string[] {
  return [...new Set(typed.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])].filter((w) => w.length > 1).sort((a, b) => b.length - a.length);
}

/** A line cut in pieces, each with whether it's one of the words you typed (from
 *  the start of a word: "inv" marks "invoice", not "coinvent"). */
export function marked(line: string, typed: string): { text: string; hit: boolean }[] {
  const words = typedWords(typed);
  if (words.length === 0 || !line) return [{ text: line, hit: false }];
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "giu");
  const out: { text: string; hit: boolean }[] = [];
  let from = 0;
  for (const m of line.matchAll(pattern)) {
    if (m.index > from) out.push({ text: line.slice(from, m.index), hit: false });
    out.push({ text: m[0], hit: true });
    from = m.index + m[0].length;
  }
  if (from < line.length || out.length === 0) out.push({ text: line.slice(from), hit: false });
  return out;
}
