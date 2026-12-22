import { writeClipboard } from "@/lib/clipboard";
import { dispatchKey } from "@/lib/keys/registry";
import { openExternal } from "@/lib/openExternal";

/**
 * The only file that touches xterm.js. Everything else talks to a {@link TermHandle}, so the
 * logic around it can be tested with a fake (tests mock this module's `createTerm`).
 */
export interface TermHandle {
  /** Writes output; `done` runs once xterm has processed it (and answered any queries in it). */
  write(data: string, done?: () => void): void;
  /** What the terminal sends back (typed keys, pastes, and answers to queries). */
  onData(cb: (data: string) => void): () => void;
  /** Puts the terminal into `el`. The first call opens it; later calls move it back in. */
  open(el: HTMLElement): void;
  /** Takes it out of the page. It keeps processing output. */
  detach(): void;
  /** Fits to its container. `null` when the container is hidden or has no size. */
  fit(): { cols: number; rows: number } | null;
  focus(): void;
  getSelection(): string;
  /** The last `maxLines` lines the terminal holds, as text; a line that wrapped is one line. */
  tail(maxLines: number): string;
  paste(text: string): void;
  reset(): void;
  /** Re-reads the design tokens (after a theme change). */
  retheme(): void;
  dispose(): void;
}

export interface CreateTermOptions {
  cols: number;
  rows: number;
  copyOnSelect: () => boolean;
}

export type TermFactory = (opts: CreateTermOptions) => Promise<TermHandle>;

export const SCROLLBACK_LINES = 5000;

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** The xterm theme from the tokens of the current light or dark theme. */
function themeFromTokens() {
  return {
    background: cssVar("--sidebar"),
    foreground: cssVar("--fg"),
    cursor: cssVar("--accent"),
    cursorAccent: cssVar("--sidebar"),
    selectionBackground: cssVar("--selection"),
    black: cssVar("--fg"),
    red: cssVar("--danger"),
    green: cssVar("--success"),
    yellow: cssVar("--warning"),
    blue: cssVar("--info"),
    magenta: cssVar("--accent"),
    cyan: cssVar("--info-text"),
    white: cssVar("--fg-muted"),
    brightBlack: cssVar("--fg-subtle"),
    brightRed: cssVar("--danger-text"),
    brightGreen: cssVar("--success-text"),
    brightYellow: cssVar("--warning-text"),
    brightBlue: cssVar("--info-text"),
    brightMagenta: cssVar("--accent-text"),
    brightCyan: cssVar("--info-text"),
    brightWhite: cssVar("--fg"),
  };
}

async function copy(text: string) {
  if (!text) return;
  try {
    await writeClipboard(text);
  } catch {
    // The clipboard can be refused; there is nothing useful to tell the person.
  }
}

/** Loads xterm on first use (it stays out of the first bundle) and makes one terminal. */
export const createTerm: TermFactory = async (opts) => {
  const [{ Terminal }, { FitAddon }, { WebLinksAddon }] = await Promise.all([
    import("@xterm/xterm"),
    import("@xterm/addon-fit"),
    import("@xterm/addon-web-links"),
  ]);
  const term = new Terminal({
    cols: opts.cols,
    rows: opts.rows,
    fontFamily: cssVar("--font-mono") || "monospace",
    fontSize: 12,
    cursorBlink: true,
    scrollback: SCROLLBACK_LINES,
    theme: themeFromTokens(),
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon((_e, uri) => openExternal(uri)));
  let opened = false;

  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== "keydown") return true;
    // The app's chords that are meant to work here (toggle the terminal, its tabs, Ctrl+Shift
    // ones) run instead of reaching the shell; everything else is the shell's.
    if (dispatchKey(e)) return false;
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && e.shiftKey && e.code === "KeyC") {
      void copy(term.getSelection());
      return false;
    }
    if (ctrl && e.shiftKey && e.code === "KeyV") {
      void navigator.clipboard
        .readText()
        .then((t) => term.paste(t))
        .catch(() => {});
      return false;
    }
    return true;
  });
  term.onSelectionChange(() => {
    if (opts.copyOnSelect()) void copy(term.getSelection());
  });

  return {
    write: (data, done) => term.write(data, done),
    onData: (cb) => {
      const d = term.onData(cb);
      return () => d.dispose();
    },
    open(el) {
      if (!opened) {
        term.open(el);
        opened = true;
      } else if (term.element && term.element.parentElement !== el) {
        el.appendChild(term.element);
      }
    },
    detach() {
      term.element?.remove();
    },
    fit() {
      const el = term.element?.parentElement;
      if (!opened || !el || el.clientWidth < 8 || el.clientHeight < 8) return null;
      const dims = fit.proposeDimensions();
      if (!dims || !Number.isFinite(dims.cols) || dims.cols < 2 || dims.rows < 1) return null;
      if (dims.cols !== term.cols || dims.rows !== term.rows) term.resize(dims.cols, dims.rows);
      return { cols: term.cols, rows: term.rows };
    },
    focus: () => term.focus(),
    getSelection: () => term.getSelection(),
    tail(maxLines) {
      const buf = term.buffer.active;
      const lines: string[] = [];
      for (let i = 0; i < buf.length; i++) {
        const line = buf.getLine(i);
        if (!line) continue;
        const text = line.translateToString(true);
        if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
        else lines.push(text);
      }
      while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop();
      return lines.slice(-maxLines).join("\n");
    },
    paste: (t) => term.paste(t),
    reset: () => term.reset(),
    retheme() {
      term.options.theme = themeFromTokens();
    },
    dispose: () => term.dispose(),
  };
};
