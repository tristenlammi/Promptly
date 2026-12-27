import { getShell, type PpAtTheDoor, type PpSaid } from "@/lib/shell";

/** The shell's calls for the other computers, when it has them. */
export const there = (op: string, args?: Record<string, unknown>): Promise<unknown> => getShell()?.promptly?.there?.(op, args) ?? Promise.reject(new Error("This app can't open other computers' projects."));

export interface Ways {
  /** Why it ended; told before `onclose`. */
  closed(why: string): void;
  /** Somebody asks there whether they may open the projects, or no longer does. */
  door?(asking: PpAtTheDoor | null, answer: (yes: boolean) => void): void;
}

/** As much of a WebSocket as `SocketEngine` uses, over the shell's connection to one computer. */
export class ThereSocket {
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private readonly id: Promise<number>;

  constructor(
    computer: string,
    private readonly ways: Ways,
  ) {
    const open = getShell()?.promptly?.openThere;
    this.id = open ? open(computer, false, (said) => this.heard(said)) : Promise.reject(new Error("not here"));
    this.id.catch(() => this.ended("lost"));
  }

  send(text: string): void {
    this.tell("say", { text });
  }

  look(on: boolean): void {
    this.tell("look", { on });
  }

  close(): void {
    if (this.readyState === 3) return;
    this.tell("close");
    this.ended("ended");
  }

  private tell(op: string, args: Record<string, unknown> = {}): void {
    void this.id.then((id) => there(op, { id, ...args })).catch(() => {});
  }

  private heard(said: PpSaid): void {
    if (this.readyState === 3) return;
    if ("open" in said) {
      this.readyState = 1;
      this.onopen?.();
    } else if ("text" in said) this.onmessage?.({ data: said.text });
    else if ("closed" in said) this.ended(said.closed);
    else if ("door" in said) {
      const asking = said.door?.asking ?? null;
      this.ways.door?.(asking, (yes) => asking && this.tell("answer", { question: asking.id, device: asking.device, yes }));
    }
  }

  private ended(why: string): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.ways.closed(why);
    this.onclose?.();
  }
}
