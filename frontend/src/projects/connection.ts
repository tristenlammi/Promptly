/**
 * One connection from this page to one of the person's computers, through
 * Promptly's server (`backend/app/computer_models/projects.py`). The computer
 * first asks this device to prove itself, and the person at it whether to let
 * a new device in; from then on it passes on what is said, unread.
 */
import { API_BASE_URL } from "@/api/client";

import { codeFor, codeOf, commitment, newNonce, signedBy, vouchFor, type DeviceKey, type Vouch } from "./device";

/**
 * Why there is no connection. The computer says the first ones, the others are
 * found out here: `offline` the computer isn't there, `lost` the way to it broke,
 * `busy` too many pages are open on it, `signed_out`, `insecure` no key can be kept.
 * `unknown`: this device has to be let in there, and was only looking (`ask`).
 */
export type Why =
  | "off"
  | "unknown"
  | "proof"
  | "later"
  | "denied"
  | "removed"
  | "again"
  | "ended"
  | "slow"
  | "offline"
  | "lost"
  | "busy"
  | "signed_out"
  | "insecure";

const SAID = new Set<string>(["off", "unknown", "proof", "later", "denied", "removed", "again", "ended", "slow", "offline"]);
/** Trying again by itself would only get the same answer: these wait for the person. */
const FINAL = new Set<Why>(["off", "unknown", "proof", "later", "denied", "removed", "busy", "signed_out", "insecure"]);
export const isFinal = (why: Why): boolean => FINAL.has(why);

export type Stand = { is: "connecting" } | { is: "asking"; code: string } | { is: "open" } | { is: "closed"; why: Why };

export interface Ways {
  url: string;
  computer: string;
  /** The access token; `fresh` when the server turned the last one down. */
  token(fresh: boolean): Promise<string | null>;
  key(): Promise<DeviceKey>;
  name: string;
  /** The person wants in: the computer may ask about this device. Otherwise it only looks. */
  ask: boolean;
  /** The words other devices and computers gave for this one, and the new ones. */
  vouches(): Vouch[];
  vouched(more: unknown): void;
  /** Another device asks there, or no longer does. Leave it out where nobody could be shown it. */
  door?(asking: Asking | null): void;
  stand(stand: Stand): void;
  heard(text: string): void;
}

/** Whoever wants to be let in at a computer this device is let in at. */
export interface Asking {
  /** Of the question. */
  id: string;
  name: string;
  code: string;
  /** Whom it is about. */
  device: string;
}

const DOOR = '{"door":';

/** Characters in one frame. The server takes 512 KB; a character can be three bytes, or two when escaped. */
export const PIECE = 120_000;
const PING_MS = 25_000;
const ANSWER_MS = 6_000;

/** `text` in pieces, never between the two halves of a character. */
export function cut(text: string, most: number = PIECE): string[] {
  const out: string[] = [];
  let at = 0;
  while (text.length - at > most) {
    let end = at + most;
    const half = text.charCodeAt(end - 1);
    if (half >= 0xd800 && half <= 0xdbff) end -= 1;
    out.push(text.slice(at, end));
    at = end;
  }
  out.push(text.slice(at));
  return out;
}

export class Connection {
  stand: Stand = { is: "connecting" };
  private ws: WebSocket | null = null;
  private over = false;
  private pinger: number | undefined;
  private overdue: number | undefined;
  private parts: string[] = [];
  /** What this device has to show when the computer asks about it. */
  private code = "";
  private seen = false;
  private key: DeviceKey | null = null;
  private challenge = "";
  private readonly nonce = newNonce();
  private host: { key: string; nonce: string } | null = null;
  /** What was heard before it was open is taken in one at a time. */
  private order: Promise<void> = Promise.resolve();

  constructor(private readonly ways: Ways) {
    void this.start(false);
  }

  /** Something for the computer. Nothing is kept for later: whoever speaks asks again. */
  say(text: string): void {
    if (this.stand.is !== "open") return;
    this.data(text);
  }

  /** Only what a list of the projects shows, from now on. An app that can't say that says it all. */
  onlyList(): void {
    if (this.host) this.say(JSON.stringify({ door: { only: "list" } }));
  }

  /** The person's answer to another device that asks there. */
  async answer(asking: Asking, yes: boolean): Promise<void> {
    if (!this.key) return;
    const vouch = yes ? { vouch: await vouchFor(this.key, asking.device) } : {};
    this.say(JSON.stringify({ door: { answer: { id: asking.id, yes, ...vouch } } }));
  }

  /** Whether the person is looking: then what happens there is not also sent as a notification. */
  look(on: boolean): void {
    if (this.seen === on) return;
    this.seen = on;
    if (this.stand.is === "open") this.send({ t: "seen", on });
  }

  /** After the phone was asleep a dead connection still looks alive: no answer, no connection. */
  check(): void {
    if (this.over || !this.ws || this.ws.readyState !== WebSocket.OPEN || this.overdue !== undefined) return;
    this.overdue = window.setTimeout(() => this.end("lost"), ANSWER_MS);
    this.send({ t: "ping" });
  }

  end(why: Why): void {
    if (this.over) return;
    this.over = true;
    window.clearInterval(this.pinger);
    window.clearTimeout(this.overdue);
    this.ws?.close();
    this.ws = null;
    this.stands({ is: "closed", why });
  }

  private stands(stand: Stand): void {
    this.stand = stand;
    this.ways.stand(stand);
  }

  private send(frame: Record<string, unknown>): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(frame));
  }

  private data(text: string): void {
    const pieces = cut(text);
    pieces.forEach((s, i) => this.send(i < pieces.length - 1 ? { t: "data", s, more: true } : { t: "data", s }));
  }

  private async start(fresh: boolean): Promise<void> {
    let token: string | null;
    let key: DeviceKey;
    try {
      token = await this.ways.token(fresh);
    } catch {
      return this.end("lost");
    }
    if (!token) return this.end("signed_out");
    try {
      key = await this.ways.key();
    } catch {
      return this.end("insecure");
    }
    if (this.over) return;
    this.key = key;
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.ways.url);
    } catch {
      return this.end("lost");
    }
    this.ws = ws;
    this.parts = [];
    ws.onopen = () => {
      ws.send(JSON.stringify({ token, computer: this.ways.computer }));
      this.pinger = window.setInterval(() => this.send({ t: "ping" }), PING_MS);
    };
    ws.onmessage = (e) => {
      if (this.ws === ws && typeof e.data === "string") this.frame(e.data);
    };
    ws.onclose = (e) => {
      if (this.ws !== ws || this.over) return;
      this.ws = null;
      window.clearInterval(this.pinger);
      // The token had run out: once more with a new one.
      if (e.code === 4401 && !fresh && this.stand.is === "connecting") return void this.start(true);
      this.end(e.code === 4401 || e.code === 4403 ? "signed_out" : e.code === 4404 ? "offline" : e.code === 4429 ? "busy" : "lost");
    };
  }

  private frame(raw: string): void {
    let msg: { t?: unknown; s?: unknown; more?: unknown; why?: unknown };
    try {
      msg = JSON.parse(raw) as typeof msg;
    } catch {
      return;
    }
    // Anything at all means that the other end is there.
    window.clearTimeout(this.overdue);
    this.overdue = undefined;
    if (msg.t === "close") {
      this.end(typeof msg.why === "string" && SAID.has(msg.why) ? (msg.why as Why) : "ended");
    } else if (msg.t === "data" && typeof msg.s === "string") {
      this.parts.push(msg.s);
      if (msg.more === true) return;
      const whole = this.parts.length === 1 ? this.parts[0] : this.parts.join("");
      this.parts = [];
      if (this.stand.is === "open") this.hear(whole);
      else
        this.order = this.order.then(() => {
          if (this.over || !this.key) return;
          return this.stand.is === "open" ? this.hear(whole) : this.meet(whole, this.key);
        });
    }
  }

  private hear(whole: string): void {
    if (!whole.startsWith(DOOR)) return this.ways.heard(whole);
    try {
      this.ways.door?.((JSON.parse(whole) as { door?: { asking?: Asking | null } }).door?.asking ?? null);
    } catch {
      /* not for us */
    }
  }

  /** The first words, before the computer lets this device in. `app/crates/feed/src/trust.rs` says why they are these. */
  private async meet(raw: string, key: DeviceKey): Promise<void> {
    let said: { challenge?: unknown; v?: unknown; nonce?: unknown; key?: unknown; state?: unknown; sig?: unknown; vouches?: unknown };
    try {
      said = JSON.parse(raw) as typeof said;
    } catch {
      return this.end("proof");
    }
    const { computer, name, ask } = this.ways;
    try {
      if (typeof said.challenge === "string" && !this.challenge) {
        this.challenge = said.challenge;
        if (typeof said.v === "number" && said.v >= 2) return this.data(JSON.stringify({ commit: await commitment(key.key, this.nonce) }));
        // An older app there. It asks whether it was wanted or not, so this is never a mere look at an unknown one.
        this.code = await codeOf(key.key, said.challenge);
        this.data(JSON.stringify({ key: key.key, sig: await key.sign(`promptly-projects:v1:${computer}:${said.challenge}`), name }));
      } else if (typeof said.nonce === "string" && typeof said.key === "string" && this.challenge && !this.host && !this.code) {
        this.host = { key: said.key, nonce: said.nonce };
        this.code = await codeFor([key.key, said.key], [this.nonce, said.nonce]);
        const sig = await key.sign(`promptly-projects:v1:${computer}:${this.challenge}`);
        this.data(JSON.stringify({ key: key.key, sig, nonce: this.nonce, name, quiet: !ask, door: !!this.ways.door, vouches: this.ways.vouches() }));
      } else if (said.state === "asking" && this.code) {
        this.stands({ is: "asking", code: this.code });
      } else if (said.state === "open" && this.code) {
        if (this.host) {
          const words = `promptly-projects:host:v1:${computer}:${this.nonce}:${this.host.nonce}`;
          if (typeof said.sig !== "string" || !(await signedBy(this.host.key, words, said.sig))) return this.end("proof");
          this.ways.vouched(said.vouches);
        }
        if (this.over) return;
        this.stands({ is: "open" });
        if (this.seen) this.send({ t: "seen", on: true });
      }
    } catch {
      this.end("insecure");
    }
  }
}

export function socketUrl(): string {
  const url = new URL(`${API_BASE_URL.replace(/\/$/, "")}/computer-models/projects/ws`, window.location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
}
