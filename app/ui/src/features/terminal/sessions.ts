import { call, on } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { Terminal } from "@/protocol";
import { markExited, setSize, takeFresh } from "./store";
import type { TermFactory, TermHandle } from "./xterm";

/** Most xterm instances alive at once. Beyond this the longest-unused hidden one is disposed
 *  and redrawn from the engine's scrollback when its tab is shown again. */
export const MAX_LIVE_TERMS = 8;

const FIT_DELAY_MS = 80;

interface Session {
  id: string;
  info: Terminal;
  term: TermHandle | null;
  creating: boolean;
  /** `terminal.output` is written only once the attach reply has arrived: anything before it
   *  is already in the scrollback that reply carries. */
  attached: boolean;
  /** Scrollback is being written: what xterm answers to the old questions in it is dropped. */
  replaying: boolean;
  fresh: boolean;
  exited: boolean;
  dropped: boolean;
  /** The size the engine knows. */
  cols: number;
  rows: number;
  host: HTMLElement | null;
  wantFocus: boolean;
  lastUsed: number;
}

/**
 * One xterm per terminal tab while the drawer is mounted (at most {@link MAX_LIVE_TERMS}):
 * it is created and attached as soon as the tab is known, so a hidden tab keeps receiving
 * output and is current when shown. Only the shown tab's xterm sits in the page; the others
 * are detached from the DOM (they keep processing output).
 *
 * Order of events for every attach, which the Windows pseudo-terminal needs: `onData` is
 * wired to `terminal.write` before anything is written into xterm, and answers xterm gives
 * while REPLAYING scrollback are not forwarded (they would be typed into the live shell as
 * garbage) unless the terminal was opened a moment ago, where the shell is still waiting for
 * its start-up cursor-position answer.
 */
export class SessionManager {
  private sessions = new Map<string, Session>();
  private offs: Array<() => void> = [];
  private fitTimer: ReturnType<typeof setTimeout> | null = null;
  private tick = 0;
  private disposed = false;

  constructor(
    private factory: TermFactory,
    private copyOnSelect: () => boolean = () => false,
  ) {}

  /** Starts following the engine's output and exit events. */
  start(): void {
    this.offs.push(
      on("terminal.output", (d) => {
        const s = this.sessions.get(d.terminal_id);
        if (s?.term && s.attached) s.term.write(d.data);
      }),
      on("terminal.exited", (d) => {
        markExited(d.terminal_id, d.exit_code ?? null);
        const s = this.sessions.get(d.terminal_id);
        if (!s) return;
        s.exited = true;
        if (s.term && s.attached) {
          const code = d.exit_code == null ? "" : ` with code ${d.exit_code}`;
          s.term.write(`\r\n\x1b[2m[Process exited${code}]\x1b[0m\r\n`);
        }
      }),
    );
  }

  /** Makes sure a terminal has an xterm that is attached and receiving. */
  ensure(t: Terminal): void {
    if (this.disposed) return;
    let s = this.sessions.get(t.id);
    if (!s) {
      s = {
        id: t.id,
        info: t,
        term: null,
        creating: false,
        attached: false,
        replaying: false,
        fresh: takeFresh(t.id),
        exited: t.exit_code != null,
        dropped: false,
        cols: t.cols,
        rows: t.rows,
        host: null,
        wantFocus: false,
        lastUsed: ++this.tick,
      };
      this.sessions.set(t.id, s);
    }
    if (s.term || s.creating) return;
    void this.create(s);
  }

  private async create(s: Session): Promise<void> {
    s.creating = true;
    try {
      const term = await this.factory({ cols: s.cols, rows: s.rows, copyOnSelect: this.copyOnSelect });
      if (s.dropped || this.disposed) {
        term.dispose();
        return;
      }
      s.term = term;
      // First, before any output reaches xterm: what it sends back goes to the shell.
      term.onData((data) => {
        if (s.replaying || s.exited || s.dropped) return;
        void call("terminal.write", { terminal_id: s.id, data }).catch(() => {});
      });
      await this.attach(s, false);
      if (s.host && !s.dropped) this.mount(s);
      this.evict();
    } catch {
      s.term?.dispose();
      s.term = null;
    } finally {
      s.creating = false;
    }
  }

  /** Reads the scrollback and writes it, then lets live output follow. */
  private async attach(s: Session, reset: boolean): Promise<void> {
    const term = s.term;
    if (!term) return;
    s.attached = false;
    try {
      const r = await call("terminal.attach", { terminal_id: s.id });
      if (s.dropped || s.term !== term) return;
      s.info = r.terminal;
      if (r.terminal.exit_code != null) {
        s.exited = true;
        markExited(s.id, r.terminal.exit_code);
      }
      if (reset) term.reset();
      s.attached = true;
      if (r.scrollback.length > 0) {
        s.replaying = !s.fresh;
        term.write(r.scrollback, () => {
          s.replaying = false;
        });
      }
      s.fresh = false;
    } catch (e) {
      if (!s.dropped) term.write(`\x1b[31mCouldn't connect to this terminal: ${errorMessage(e)}\x1b[0m\r\n`);
    }
  }

  private mount(s: Session): void {
    if (!s.term || !s.host) return;
    s.term.open(s.host);
    this.fit(s);
    if (s.wantFocus) {
      s.wantFocus = false;
      s.term.focus();
    }
  }

  /** Shows a terminal in `host` (and attaches it first if its xterm was disposed). */
  show(id: string, host: HTMLElement, info?: Terminal, focus = false): void {
    let s = this.sessions.get(id);
    if (!s && info) {
      this.ensure(info);
      s = this.sessions.get(id);
    }
    if (!s) return;
    s.host = host;
    s.wantFocus = focus;
    s.lastUsed = ++this.tick;
    if (s.term) this.mount(s);
    else this.ensure(s.info);
  }

  hide(id: string, host?: HTMLElement): void {
    const s = this.sessions.get(id);
    if (!s || (host && s.host !== host)) return;
    s.host = null;
    s.term?.detach();
  }

  focus(id: string | null): void {
    if (id) this.sessions.get(id)?.term?.focus();
  }

  selection(id: string): string {
    return this.sessions.get(id)?.term?.getSelection() ?? "";
  }

  /** The last lines of a terminal's output. */
  tail(id: string, maxLines: number): string {
    return this.sessions.get(id)?.term?.tail(maxLines) ?? "";
  }

  paste(id: string, text: string): void {
    const s = this.sessions.get(id);
    if (s && !s.exited) s.term?.paste(text);
  }

  /** Fits every shown terminal after a short pause (drawer drags and window resizes come fast). */
  requestFit(): void {
    if (this.fitTimer) clearTimeout(this.fitTimer);
    this.fitTimer = setTimeout(() => {
      this.fitTimer = null;
      for (const s of this.sessions.values()) if (s.host) this.fit(s);
    }, FIT_DELAY_MS);
  }

  /** Fits now; tells the engine only when columns or rows really changed. */
  private fit(s: Session): void {
    const dims = s.term?.fit();
    if (!dims) return;
    setSize(dims.cols, dims.rows);
    if (dims.cols === s.cols && dims.rows === s.rows) return;
    s.cols = dims.cols;
    s.rows = dims.rows;
    void call("terminal.resize", { terminal_id: s.id, cols: dims.cols, rows: dims.rows }).catch(() => {});
  }

  /** Forgets a terminal (closed): disposes its xterm. */
  drop(id: string): void {
    const s = this.sessions.get(id);
    if (!s) return;
    s.dropped = true;
    s.term?.dispose();
    this.sessions.delete(id);
  }

  /** Ids of terminals that currently hold an xterm. */
  liveIds(): string[] {
    return [...this.sessions.values()].filter((s) => s.term).map((s) => s.id);
  }

  /** After a reconnect: clear and redraw every live terminal from the engine's scrollback. */
  async reattachAll(): Promise<void> {
    await Promise.all([...this.sessions.values()].filter((s) => s.term).map((s) => this.attach(s, true)));
  }

  /** After a theme change. */
  retheme(): void {
    for (const s of this.sessions.values()) s.term?.retheme();
  }

  private evict(): void {
    for (;;) {
      const live = [...this.sessions.values()].filter((s) => s.term);
      if (live.length <= MAX_LIVE_TERMS) return;
      const victim = live.filter((s) => !s.host).sort((a, b) => a.lastUsed - b.lastUsed)[0];
      if (!victim) return;
      victim.term?.dispose();
      victim.term = null;
      victim.attached = false;
      victim.replaying = false;
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.fitTimer) clearTimeout(this.fitTimer);
    for (const off of this.offs) off();
    this.offs = [];
    for (const s of this.sessions.values()) {
      s.dropped = true;
      s.term?.dispose();
    }
    this.sessions.clear();
  }
}
