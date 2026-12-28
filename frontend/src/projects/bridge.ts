/**
 * Between the Projects page in its frame and the connection to the computer.
 * That page comes from the computer and has no origin of its own, so it can't
 * reach Promptly; it only trades these messages with this one (its side is
 * `app/ui/src/lib/engine/frame.ts`):
 *
 *   frame -> { pp: "ready" } | { pp: "open" } | { pp: "send", s } | { pp: "close" }
 *   here  -> { pp: "opened" } | { pp: "said", s } | { pp: "closed" } | { pp: "wake" }
 *            { pp: "thread", id } | { pp: "theme", theme }
 *
 * Where the list of projects is this page's (`bare`; the app there may be too old for it):
 *
 *   frame -> { pp: "at", project, thread } | { pp: "back" } | { pp: "sidebar" }
 *   here  -> { pp: "project", id } | { pp: "around", sidebar }
 *
 * The frame tries again by itself, with longer and longer waits, whenever it is
 * told "closed". Where that would be no use (`isFinal`) it is told nothing, and
 * the person is asked instead.
 */
import { Connection, isFinal, type Stand, type Ways } from "./connection";

export type BridgeWays = Omit<Ways, "stand" | "heard"> & {
  /** Says something to the frame. */
  tell(msg: Record<string, unknown>): void;
  stand(stand: Stand): void;
  /** The page in the frame is up. `bare`: without a list of its own. */
  ready(bare: boolean): void;
  /** What it shows now. */
  at?(project: string | null, thread: string | null): void;
  back?(): void;
  sidebar?(): void;
};

export class Bridge {
  private line: Connection | null = null;
  private up = false;
  /** The frame waits to be told that it is connected. */
  private wanted = false;
  /** The frame holds the connection that is open. */
  private held = false;
  private looking = false;
  private gone = false;

  constructor(private readonly ways: BridgeWays) {
    // Not only when the page is up: a new device's question comes at once then.
    this.connect();
  }

  heard(data: unknown): void {
    const msg = data as { pp?: unknown; s?: unknown; bare?: unknown; project?: unknown; thread?: unknown } | null;
    if (!msg || typeof msg !== "object") return;
    switch (msg.pp) {
      case "ready":
        // A page that starts over knows nothing of the connection before it.
        if (this.held) this.line?.end("again");
        this.up = true;
        this.ways.ready(msg.bare === true);
        break;
      case "open":
        this.wanted = true;
        if (this.line?.stand.is === "open" && !this.held) this.hand();
        else if (!this.line || (this.line.stand.is === "closed" && !isFinal(this.line.stand.why))) this.connect();
        break;
      case "send":
        if (typeof msg.s === "string" && this.held) this.line?.say(msg.s);
        break;
      case "at":
        this.ways.at?.(typeof msg.project === "string" ? msg.project : null, typeof msg.thread === "string" ? msg.thread : null);
        break;
      case "back":
        this.ways.back?.();
        break;
      case "sidebar":
        this.ways.sidebar?.();
        break;
      case "close":
        this.wanted = false;
        this.line?.end("ended");
        break;
    }
  }

  /** The person asks to try again. */
  retry(): void {
    if (this.line?.stand.is !== "closed") return;
    this.connect();
  }

  look(on: boolean): void {
    this.looking = on;
    this.line?.look(on);
    if (!on) return;
    // It may well have been switched on, or free again, since the person last looked.
    const stand = this.line?.stand;
    if (stand?.is === "closed" && (stand.why === "off" || stand.why === "busy")) this.connect();
    this.line?.check();
    if (this.up) this.ways.tell({ pp: "wake" });
  }

  thread(id: string): void {
    this.ways.tell({ pp: "thread", id });
  }

  project(id: string): void {
    this.ways.tell({ pp: "project", id });
  }

  around(sidebar: boolean): void {
    this.ways.tell({ pp: "around", sidebar });
  }

  theme(theme: "light" | "dark"): void {
    this.ways.tell({ pp: "theme", theme });
  }

  stop(): void {
    this.gone = true;
    this.line?.end("ended");
  }

  private hand(): void {
    this.wanted = false;
    this.held = true;
    this.ways.tell({ pp: "opened" });
  }

  private connect(): void {
    if (this.gone) return;
    this.held = false;
    const line: Connection = new Connection({
      ...this.ways,
      stand: (stand) => {
        // Told while the constructor still runs only if it ended there, which it does not.
        if (this.gone || line !== this.line) return;
        if (stand.is === "open" && this.wanted) this.hand();
        // What a frame that held it still waits for won't come any more, whatever the reason.
        if (stand.is === "closed" && (this.held || (this.wanted && !isFinal(stand.why)))) {
          this.held = false;
          this.wanted = false;
          this.ways.tell({ pp: "closed" });
        }
        this.ways.stand(stand);
      },
      heard: (s) => {
        if (this.held) this.ways.tell({ pp: "said", s });
      },
    });
    this.line = line;
    this.ways.stand(line.stand);
    line.look(this.looking);
  }
}
