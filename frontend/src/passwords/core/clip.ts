// What was copied, for how long it's still on the clipboard, and whether it's really gone
// (D196). A web page may only write to the clipboard while it's in front, so clearing can
// fail. Then this says so, and tries again the moment the page is in front.
export type ClipState =
  /** Still there, on purpose. `until` is null for something that isn't a secret. */
  | { step: "held"; what: string; until: number | null; at: number }
  | { step: "cleared"; what: string }
  /** It should be gone and isn't: the page wasn't in front. */
  | { step: "stuck"; what: string }
  /** Something else was copied since, so there was nothing to clear. */
  | { step: "replaced"; what: string };

export type ClipIo = {
  write: (text: string, sensitive: boolean) => Promise<void>;
  clear: () => Promise<void>;
  /** What's on it now, only where that can be read without asking. Null: can't tell. */
  read?: () => Promise<string | null>;
  /** Whether a write could work at all right now. */
  inFront?: () => boolean;
};

export class Clip {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private held: { text: string; what: string } | null = null;
  private turn = 0;
  state: ClipState | null = null;

  constructor(private io: ClipIo, private tell: (s: ClipState | null) => void) {}

  private set(s: ClipState | null): void {
    this.state = s;
    this.tell(s);
  }

  /** Throws when the browser won't copy. `seconds` null: not a secret, nothing to clear. */
  async copy(text: string, what: string, seconds: number | null, now = Date.now()): Promise<void> {
    await this.io.write(text, seconds !== null);
    this.turn++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.held = null;
    if (seconds !== null) {
      this.held = { text, what };
      this.timer = setTimeout(() => void this.clear(), seconds * 1000);
    }
    this.set({ step: "held", what, until: seconds === null ? null : now + seconds * 1000, at: now });
  }

  /** Something else was copied on this very page: that's theirs, and stays. */
  replaced(): void {
    if (!this.held) return;
    this.forget("replaced");
  }

  private forget(step: "cleared" | "replaced"): void {
    const what = this.held?.what ?? "";
    this.held = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.set({ step, what });
  }

  /** The time is up, or the person asked. True when it's gone. */
  async clear(): Promise<boolean> {
    if (!this.held) return true;
    const { text, what } = this.held;
    const turn = this.turn;
    try {
      if (this.io.inFront && !this.io.inFront()) throw new Error("not in front");
      const there = this.io.read ? await this.io.read().catch(() => null) : null;
      if (turn !== this.turn) return true;
      if (there !== null && there !== text) {
        this.forget("replaced");
        return true;
      }
      await this.io.clear();
      if (turn === this.turn) this.forget("cleared");
      return true;
    } catch {
      if (turn !== this.turn) return true;
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      this.set({ step: "stuck", what });
      return false;
    }
  }

  /** The page is in front again. Only does something when clearing failed before. */
  async again(): Promise<void> {
    if (this.state?.step === "stuck") await this.clear();
  }

  /** The line under the search box has been seen. */
  dismiss(): void {
    if (this.state && this.state.step !== "stuck") this.set(null);
  }

  get waiting(): boolean {
    return !!this.held;
  }
}
