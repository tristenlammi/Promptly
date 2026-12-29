/*
 * "3/4" in the teacher's words, set as a child writes it: the three above the
 * four. Works on the page's own tree after Markdown, so code, links and maths
 * set by KaTeX stay as they are.
 */

interface Node {
  type: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: Node[];
}

// Not part of a longer row (2/3/2026, 1/2/3), a path or a decimal.
const FRACTION = /(?<![\w/.,\\-])(\d{1,3})\/(\d{1,3})(?![\w/\\]|[.,-]\d)/g;
// Written with a stroke, but never meant as one number over another.
const NOT = new Set(["24/7", "9/11", "50/50", "20/20"]);
const LEAVE = new Set(["code", "pre", "a", "svg"]);

const el = (tagName: string, properties: Record<string, unknown>, children: Node[]): Node => ({ type: "element", tagName, properties, children });
const text = (value: string): Node => ({ type: "text", value });

// $\frac{1}{2} + \frac{1}{4}$: a sum with nothing in it that needs real maths setting.
const SUM = /^(?:\\[dt]?frac\s?\{\d{1,3}\}\{\d{1,3}\}|\\(?:times|div|cdot)\b|[\d\s+=<>?-])+$/;

/** Plain sums out of $…$, so fractions look the same wherever they stand. */
export function plainSums(md: string): string {
  if (!md.includes("frac")) return md;
  return md.replace(/\$([^$\n]{1,120})\$/g, (all, sum: string) =>
    SUM.test(sum) && sum.includes("frac")
      ? sum
          .replace(/(\d)\s*(?=\\[dt]?frac)/g, "$1 ")
          .replace(/\\[dt]?frac\s?\{(\d+)\}\{(\d+)\}/g, "$1/$2")
          .replace(/\\times\b|\\cdot\b/g, "×")
          .replace(/\\div\b/g, "÷")
          .replace(/-/g, "−")
          .trim()
      : all,
  );
}

export function splitFractions(value: string): Node[] {
  const out: Node[] = [];
  let at = 0;
  for (const m of value.matchAll(FRACTION)) {
    if (NOT.has(m[0]) || Number(m[2]) < 2) continue;
    if (m.index > at) out.push(text(value.slice(at, m.index)));
    out.push(
      el("span", { className: ["sf-in"] }, [
        el("span", { className: ["sr-only"] }, [text(m[0])]),
        el("span", { className: ["sf-fr"], ariaHidden: "true" }, [el("b", {}, [text(m[1])]), el("b", {}, [text(m[2])])]),
      ]),
    );
    at = m.index + m[0].length;
  }
  if (!out.length) return [text(value)];
  if (at < value.length) out.push(text(value.slice(at)));
  return out;
}

function walk(node: Node): void {
  if (!node.children) return;
  const cls = node.properties?.className;
  if ((node.tagName && LEAVE.has(node.tagName)) || (Array.isArray(cls) && cls.some((c) => String(c).startsWith("katex")))) return;
  node.children = node.children.flatMap((c) => (c.type === "text" && c.value?.includes("/") ? splitFractions(c.value) : (walk(c), [c])));
}

export const rehypeFractions = () => (tree: unknown) => walk(tree as Node);
