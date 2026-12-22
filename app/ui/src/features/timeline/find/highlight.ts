import { fold } from "./search";

/**
 * Marks the words looked for where they are drawn, with the CSS Custom Highlight API: ranges
 * over the text already on the page, so nothing in a row is re-rendered or wrapped. Where the
 * browser does not have it, the row's outline alone says where the hit is.
 */
const ALL = "pp-find";
const CURRENT = "pp-find-current";

/** The most ranges marked at once: a common word in a long diff is not worth a slow page. */
const MAX_RANGES = 2000;

interface HighlightRegistry {
  set(name: string, value: unknown): void;
  delete(name: string): void;
}

function registry(): { highlights: HighlightRegistry; make: (ranges: Range[]) => unknown } | null {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS;
  const Ctor = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
  if (!css?.highlights || typeof Ctor !== "function") return null;
  return { highlights: css.highlights, make: (ranges) => new Ctor(...ranges) };
}

/** Whether words can be marked here at all. */
export function canHighlight(): boolean {
  return registry() !== null;
}

/** Every place `query` occurs in the text under `root`, as ranges. */
export function rangesIn(root: Node, query: string, limit = MAX_RANGES): Range[] {
  const q = fold(query.trim());
  const out: Range[] = [];
  if (!q) return out;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node && out.length < limit; node = walker.nextNode()) {
    const text = fold(node.nodeValue ?? "");
    for (let i = text.indexOf(q); i >= 0 && out.length < limit; i = text.indexOf(q, i + q.length)) {
      const r = document.createRange();
      r.setStart(node, i);
      r.setEnd(node, i + q.length);
      out.push(r);
    }
  }
  return out;
}

/**
 * Marks `query` in every element of `rows`, and more strongly in `current`. Returns how many
 * places were marked in the current row (0 when the words are folded away or not drawn).
 */
export function paintHighlights(rows: Iterable<Element>, current: Element | null, query: string): number {
  const reg = registry();
  if (!reg) return 0;
  const all: Range[] = [];
  let inCurrent: Range[] = [];
  for (const el of rows) {
    const found = rangesIn(el, query, MAX_RANGES - all.length - inCurrent.length);
    if (el === current) inCurrent = found;
    else all.push(...found);
  }
  if (all.length) reg.highlights.set(ALL, reg.make(all));
  else reg.highlights.delete(ALL);
  if (inCurrent.length) reg.highlights.set(CURRENT, reg.make(inCurrent));
  else reg.highlights.delete(CURRENT);
  return inCurrent.length;
}

export function clearHighlights(): void {
  const reg = registry();
  reg?.highlights.delete(ALL);
  reg?.highlights.delete(CURRENT);
}
