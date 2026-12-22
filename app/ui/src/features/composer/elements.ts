/**
 * An element of the running app that the person picked in the Preview panel, to tell the
 * agent about: where it is, what it says, how it looks, and the component and source file
 * when the page's framework gives them. It goes with the message as a block of text, so every
 * agent can read it.
 *
 * What arrives from the page is the page's own word: `readPicked` takes only what it
 * expects, as plain capped strings and numbers.
 */
export interface PickedElement {
  /** The page it is on, as the person's dev server knows it (`http://localhost:5173/cart`). */
  url: string;
  title: string;
  selector: string;
  tag: string;
  text: string;
  html: string;
  attributes: Record<string, string>;
  styles: Record<string, string>;
  rect: { x: number; y: number; width: number; height: number };
  viewport: { width: number; height: number };
  component: { name: string | null; file: string | null; line: number | null } | null;
}

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : 0);

function record(v: unknown, maxEntries: number, maxValue: number): Record<string, string> {
  const out: Record<string, string> = {};
  if (!v || typeof v !== "object") return out;
  for (const [k, val] of Object.entries(v as Record<string, unknown>).slice(0, maxEntries)) {
    if (typeof val === "string" && /^[\w-]{1,40}$/.test(k)) out[k] = val.slice(0, maxValue);
  }
  return out;
}

/** The element a page's picker described, or null when the message is not one. `origin` is the dev server's. */
export function readPicked(raw: unknown, origin: string): PickedElement | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const selector = str(r.selector, 600);
  const tag = str(r.tag, 40).toLowerCase();
  if (!selector || !/^[a-z][a-z0-9-]*$/.test(tag)) return null;
  const page = str(r.page, 600);
  const rect = (r.rect ?? {}) as Record<string, unknown>;
  const viewport = (r.viewport ?? {}) as Record<string, unknown>;
  const c = r.component && typeof r.component === "object" ? (r.component as Record<string, unknown>) : null;
  const component = c
    ? { name: str(c.name, 120) || null, file: str(c.file, 400) || null, line: typeof c.line === "number" && c.line > 0 ? Math.round(c.line) : null }
    : null;
  return {
    url: origin + (page.startsWith("/") ? page : "/"),
    title: str(r.title, 160),
    selector,
    tag,
    text: str(r.text, 400),
    html: str(r.html, 1400),
    attributes: record(r.attributes, 16, 240),
    styles: record(r.styles, 24, 160),
    rect: { x: num(rect.x), y: num(rect.y), width: num(rect.width), height: num(rect.height) },
    viewport: { width: num(viewport.width), height: num(viewport.height) },
    component: component && (component.name || component.file) ? component : null,
  };
}

/** A few words for a chip: `button.remove "Remove"`. */
export function pickedLabel(e: PickedElement): string {
  const said = e.text || e.attributes["aria-label"] || e.attributes.alt || e.attributes.placeholder || "";
  const last = e.selector.split(" > ").pop() ?? e.tag;
  const what = e.component?.name ? `${e.component.name} ${e.tag}` : last.length <= 40 ? last : e.tag;
  return said ? `${what} "${said.length > 32 ? `${said.slice(0, 32)}…` : said}"` : what;
}

/** Where its source is, when known: `src/Cart.jsx:14`. */
export function pickedSource(e: PickedElement): string | null {
  const c = e.component;
  if (!c?.file) return null;
  return c.line ? `${c.file}:${c.line}` : c.file;
}

/** The block of text that goes to the agent with the message. */
export function pickedText(e: PickedElement): string {
  const lines = [`[Element picked in the preview of the running app: ${e.url}]`, `Selector: ${e.selector}`];
  if (e.component?.name) lines.push(`Component: ${e.component.name}`);
  const source = pickedSource(e);
  if (source) lines.push(`Source: ${source}`);
  if (e.text) lines.push(`Text: ${e.text}`);
  const attrs = Object.entries(e.attributes).map(([k, v]) => `${k}="${v}"`);
  if (attrs.length) lines.push(`Attributes: ${attrs.join(" ")}`);
  lines.push(`HTML: ${e.html}`);
  lines.push(`Size: ${e.rect.width} × ${e.rect.height} at (${e.rect.x}, ${e.rect.y}) in a ${e.viewport.width} × ${e.viewport.height} view`);
  const styles = Object.entries(e.styles).map(([k, v]) => `${k}: ${v}`);
  if (styles.length) lines.push(`Styles: ${styles.join("; ")}`);
  return lines.join("\n");
}
