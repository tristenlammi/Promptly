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
