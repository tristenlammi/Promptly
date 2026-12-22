/**
 * Terminal output with ANSI colours, turned into styled spans that use the design tokens (no
 * hard-coded colours: red is the danger text colour, green the success one, and so on, so it
 * reads in light and dark). Cursor movement and other control sequences are dropped; a
 * carriage return overwrites its line, as a terminal would show a progress bar.
 */

export type AnsiColor = "black" | "red" | "green" | "yellow" | "blue" | "magenta" | "cyan" | "white" | "gray";

export interface AnsiStyle {
  fg?: AnsiColor;
  bg?: AnsiColor;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
}

export interface AnsiSpan extends AnsiStyle {
  text: string;
}

const BASIC: AnsiColor[] = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];

// CSI (ESC [ ... final byte), OSC (ESC ] ... BEL or ESC \), and lone two-byte escapes.
// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b\[([0-9;?]*)([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

/** Applies carriage returns: each line keeps only what was written after its last `\r`. */
export function applyCarriageReturns(text: string): string {
  if (!text.includes("\r")) return text;
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => {
      // A trailing \r alone (progress bar before its next write) keeps the line as it was.
      const trimmed = line.endsWith("\r") ? line.slice(0, -1) : line;
      const at = trimmed.lastIndexOf("\r");
      return at < 0 ? trimmed : trimmed.slice(at + 1);
    })
    .join("\n");
}

/** The text without any escape sequences (for copying). */
export function stripAnsi(text: string): string {
  return applyCarriageReturns(text).replace(ESCAPES, "");
}

function color256(n: number): AnsiColor | undefined {
  if (n < 8) return BASIC[n];
  if (n < 16) return n === 8 ? "gray" : BASIC[n - 8];
  if (n >= 232) return n < 244 ? "gray" : "white";
  // The 6×6×6 cube: pick the strongest channel.
  const c = n - 16;
  const r = Math.floor(c / 36);
  const g = Math.floor((c % 36) / 6);
  const b = c % 6;
  if (r === g && g === b) return r < 3 ? "gray" : "white";
  if (r >= g && r >= b) return g >= 3 ? "yellow" : b >= 3 ? "magenta" : "red";
  if (g >= r && g >= b) return b >= 3 ? "cyan" : "green";
  return r >= 3 ? "magenta" : "blue";
}

function applySgr(style: AnsiStyle, params: string): AnsiStyle {
  const codes = params === "" ? [0] : params.split(";").map((p) => (p === "" ? 0 : Number(p)));
  let s = { ...style };
  for (let i = 0; i < codes.length; i++) {
    const c = codes[i]!;
    if (c === 0) s = {};
    else if (c === 1) s.bold = true;
    else if (c === 2) s.dim = true;
    else if (c === 3) s.italic = true;
    else if (c === 4) s.underline = true;
    else if (c === 22) s.bold = s.dim = false;
    else if (c === 23) s.italic = false;
    else if (c === 24) s.underline = false;
    else if (c >= 30 && c <= 37) s.fg = BASIC[c - 30];
    else if (c === 39) s.fg = undefined;
    else if (c >= 40 && c <= 47) s.bg = BASIC[c - 40];
    else if (c === 49) s.bg = undefined;
    else if (c >= 90 && c <= 97) s.fg = c === 90 ? "gray" : BASIC[c - 90];
    else if (c >= 100 && c <= 107) s.bg = c === 100 ? "gray" : BASIC[c - 100];
    else if (c === 38 || c === 48) {
      const mode = codes[i + 1];
      let col: AnsiColor | undefined;
      if (mode === 5) {
        col = color256(codes[i + 2] ?? 0);
        i += 2;
      } else if (mode === 2) {
        // Truecolor: no token fits a free colour; keep the default.
        i += 4;
      }
      if (c === 38) s.fg = col;
      else s.bg = col;
    }
  }
  return s;
}

/** Splits output into styled spans. Adjacent text with the same style is one span. */
export function parseAnsi(input: string): AnsiSpan[] {
  const text = applyCarriageReturns(input);
  const spans: AnsiSpan[] = [];
  let style: AnsiStyle = {};
  let last = 0;
  const push = (chunk: string) => {
    if (!chunk) return;
    const prev = spans[spans.length - 1];
    if (prev && sameStyle(prev, style)) prev.text += chunk;
    else spans.push({ ...style, text: chunk });
  };
  ESCAPES.lastIndex = 0;
  for (let m = ESCAPES.exec(text); m; m = ESCAPES.exec(text)) {
    push(text.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[2] === "m") style = applySgr(style, m[1] ?? "");
  }
  push(text.slice(last));
  return spans;
}

function sameStyle(a: AnsiStyle, b: AnsiStyle): boolean {
  return a.fg === b.fg && a.bg === b.bg && !!a.bold === !!b.bold && !!a.dim === !!b.dim && !!a.italic === !!b.italic && !!a.underline === !!b.underline;
}

/** Token classes for a colour. */
export const FG_CLASS: Record<AnsiColor, string> = {
  black: "text-fg-subtle",
  red: "text-danger-text",
  green: "text-success-text",
  yellow: "text-warning-text",
  blue: "text-info-text",
  magenta: "text-accent-text",
  cyan: "text-info-text",
  white: "text-fg",
  gray: "text-fg-subtle",
};

export const BG_CLASS: Record<AnsiColor, string> = {
  black: "bg-muted",
  red: "bg-danger-soft",
  green: "bg-success-soft",
  yellow: "bg-warning-soft",
  blue: "bg-info-soft",
  magenta: "bg-accent-soft",
  cyan: "bg-info-soft",
  white: "bg-muted",
  gray: "bg-muted",
};

/** Keeps the last `max` lines; says how many were left out. */
export function tailLines(text: string, max: number): { text: string; hidden: number } {
  let count = 0;
  let i = text.length;
  // Ignore one trailing newline.
  if (text.endsWith("\n")) i--;
  while (i > 0) {
    const at = text.lastIndexOf("\n", i - 1);
    if (at < 0) break;
    count++;
    if (count >= max) {
      const hidden = countLines(text.slice(0, at));
      return { text: text.slice(at + 1), hidden };
    }
    i = at;
  }
  return { text, hidden: 0 };
}

function countLines(s: string): number {
  if (!s) return 0;
  let n = 1;
  for (let i = s.indexOf("\n"); i >= 0; i = s.indexOf("\n", i + 1)) n++;
  return n;
}
