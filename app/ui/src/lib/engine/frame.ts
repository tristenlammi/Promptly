import type { AwayTheme } from "@/lib/away";

/**
 * The engine as a page inside Promptly reaches it. That page has the sign-in, the device's key
 * and the socket; this one runs in a frame without an origin and only trades messages with it:
 *
 *   here  -> { pp: "ready" }                   the page is up and listens
 *            { pp: "open" }                    connect, please
 *            { pp: "send", s }  { pp: "close" }
 *   there -> { pp: "opened" }  { pp: "said", s }  { pp: "closed" }
 *            { pp: "wake" }                    the person is back: do not wait to try again
 *            { pp: "thread", id }  { pp: "theme", theme }
 *
 * The other side of it is `frontend/src/projects/bridge.ts`.
 */

type FromPromptly =
  | { pp: "opened" }
  | { pp: "said"; s: string }
  | { pp: "closed" }
  | { pp: "wake" }
  | { pp: "thread"; id: string }
  | { pp: "theme"; theme: AwayTheme };

function tell(msg: { pp: "ready" | "open" | "close" } | { pp: "send"; s: string }): void {
  // The parent's address is not known here. Only Promptly's own page can be it: the server
  // lets no other frame this one (`frame-ancestors`).
  window.parent.postMessage(msg, "*");
}

let live: FrameSocket | null = null;

function adopt(socket: FrameSocket): void {
  live = socket;
}

/** As much of a WebSocket as `SocketEngine` uses. One at a time. */
export class FrameSocket {
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor() {
    adopt(this);
    tell({ pp: "open" });
  }

  send(s: string): void {
    if (this.readyState === 1) tell({ pp: "send", s });
  }

  close(): void {
    if (this.readyState === 3) return;
    tell({ pp: "close" });
    this.ended();
  }

  ended(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    if (live === this) live = null;
    this.onclose?.();
  }
}

/** Listens to Promptly's page. Returns the function that stops it. */
export function listenToPromptly(on: { wake(): void; thread(id: string): void; theme(theme: AwayTheme): void }): () => void {
  const heard = (e: MessageEvent) => {
    if (e.source !== window.parent) return;
    const msg = e.data as FromPromptly | null;
    if (!msg || typeof msg !== "object") return;
    switch (msg.pp) {
      case "opened":
        if (live && live.readyState === 0) {
          live.readyState = 1;
          live.onopen?.();
        }
        break;
      case "said":
        if (live?.readyState === 1) live.onmessage?.({ data: msg.s });
        break;
      case "closed":
        live?.ended();
        break;
      case "wake":
        on.wake();
        break;
      case "thread":
        if (typeof msg.id === "string") on.thread(msg.id);
        break;
      case "theme":
        if (msg.theme === "light" || msg.theme === "dark") on.theme(msg.theme);
        break;
    }
  };
  window.addEventListener("message", heard);
  tell({ pp: "ready" });
  return () => window.removeEventListener("message", heard);
}
