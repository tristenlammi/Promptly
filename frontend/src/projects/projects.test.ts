import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Bridge } from "./bridge";
import { Connection, cut, type Stand } from "./connection";
import { deviceName } from "./device";

/** A server and a computer behind it, as far as the page can tell. */
class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(s: string) {
    this.sent.push(JSON.parse(s) as Record<string, unknown>);
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  say(frame: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
  pc(msg: unknown) {
    this.say({ t: "data", s: JSON.stringify(msg) });
  }
  drop(code: number) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}
const last = () => FakeSocket.all[FakeSocket.all.length - 1];
const settle = () => vi.advanceTimersByTimeAsync(0);
const key = { key: "KEY", sign: (text: string) => Promise.resolve(`signed ${text}`) };

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.all = [];
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("WebSocket", FakeSocket);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the connection to a computer", () => {
  const start = (over: Partial<ConstructorParameters<typeof Connection>[0]> = {}) => {
    const stands: Stand[] = [];
    const heard: string[] = [];
    const token = vi.fn((fresh: boolean) => Promise.resolve(fresh ? "new" : "old"));
    const line = new Connection({ url: "wss://p/ws", computer: "c1", name: "Chrome on Android", token, key: () => Promise.resolve(key), stand: (s) => stands.push(s), heard: (s) => heard.push(s), ...over });
    return { line, stands, heard, token };
  };

  it("proves itself, waits for the person's yes, and then passes on what is said", async () => {
    const { line, stands, heard } = start();
    line.look(true);
    await settle();
    last().open();
    expect(last().sent[0]).toEqual({ token: "old", computer: "c1" });
    last().pc({ challenge: "abc", name: "DESK" });
    // The code is worked out by the browser's own crypto, which no fake clock moves on.
    await vi.waitFor(() => expect(last().sent).toHaveLength(2));
    expect(JSON.parse(last().sent[1].s as string)).toEqual({ key: "KEY", sig: "signed promptly-projects:v1:c1:abc", name: "Chrome on Android" });
    line.say("too early");
    // Whatever code comes along, the one shown is worked out here: `code` in `app/crates/feed/src/away.rs`.
    last().pc({ state: "asking", code: "000 000" });
    last().pc({ state: "open" });
    await settle();
    expect(stands).toEqual([{ is: "asking", code: "140 800" }, { is: "open" }]);
    expect(last().sent.slice(2)).toEqual([{ t: "seen", on: true }]);
    last().say({ t: "data", s: "one ", more: true });
    last().say({ t: "data", s: "two" });
    expect(heard).toEqual(["one two"]);
    line.say("hello");
    expect(last().sent[last().sent.length - 1]).toEqual({ t: "data", s: "hello" });
  });

  it("asks for a new token once when the old one has run out", async () => {
    const { stands, token } = start();
    await settle();
    last().open();
    last().drop(4401);
    await settle();
    expect(token.mock.calls).toEqual([[false], [true]]);
    expect(FakeSocket.all).toHaveLength(2);
    last().open();
    expect(last().sent[0]).toEqual({ token: "new", computer: "c1" });
    last().drop(4401);
    await settle();
    expect(stands).toEqual([{ is: "closed", why: "signed_out" }]);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it("notices that a connection died while the phone slept", async () => {
    const { line, stands } = start();
    await settle();
    last().open();
    line.check();
    last().say({ t: "pong" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(stands).toEqual([]);
    line.check();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(stands).toEqual([{ is: "closed", why: "lost" }]);
  });

  it("cuts what is long, and never through a character", () => {
    expect(cut("short")).toEqual(["short"]);
    const text = `${"a".repeat(9)}😀${"b".repeat(9)}`;
    const pieces = cut(text, 10);
    expect(pieces.join("")).toBe(text);
    expect(pieces[0]).toBe("a".repeat(9));
    expect(pieces.every((p) => p.length <= 10)).toBe(true);
  });
});

describe("between the page in the frame and the connection", () => {
  const start = () => {
    const told: Record<string, unknown>[] = [];
    const stands: Stand[] = [];
    const bridge = new Bridge({ url: "wss://p/ws", computer: "c1", name: "x", token: () => Promise.resolve("t"), key: () => Promise.resolve(key), tell: (m) => told.push(m), stand: (s) => stands.push(s), ready: () => {} });
    return { bridge, told, stands };
  };
  const letIn = async () => {
    await settle();
    last().open();
    last().pc({ state: "open" });
    await settle();
  };

  it("connects ahead of the page, and hands it the connection when it asks", async () => {
    const { bridge, told } = start();
    await letIn();
    last().say({ t: "data", s: "before anybody listens" });
    expect(told).toEqual([]);
    bridge.heard({ pp: "ready" });
    bridge.heard({ pp: "open" });
    expect(told).toEqual([{ pp: "opened" }]);
    bridge.heard({ pp: "send", s: "hi" });
    expect(last().sent[last().sent.length - 1]).toEqual({ t: "data", s: "hi" });
    last().say({ t: "data", s: "there" });
    expect(told[1]).toEqual({ pp: "said", s: "there" });
    expect(FakeSocket.all).toHaveLength(1);
  });

  it("lets the page try again when the way broke, and connects anew for it", async () => {
    const { bridge, told } = start();
    bridge.heard({ pp: "open" });
    await letIn();
    last().drop(1006);
    expect(told).toEqual([{ pp: "opened" }, { pp: "closed" }]);
    bridge.heard({ pp: "open" });
    await letIn();
    expect(FakeSocket.all).toHaveLength(2);
    expect(told[2]).toEqual({ pp: "opened" });
  });

  it("does not ask again by itself after a no, only when the person wants it", async () => {
    const { bridge, told, stands } = start();
    bridge.heard({ pp: "open" });
    await settle();
    last().open();
    last().say({ t: "close", why: "denied" });
    expect(stands[stands.length - 1]).toEqual({ is: "closed", why: "denied" });
    expect(told).toEqual([]);
    bridge.heard({ pp: "open" });
    await settle();
    expect(FakeSocket.all).toHaveLength(1);
    bridge.retry();
    await letIn();
    expect(FakeSocket.all).toHaveLength(2);
    expect(told).toEqual([{ pp: "opened" }]);
  });

  it("asks a computer that had it switched off again when the person comes back, but not one that said no", async () => {
    const { bridge } = start();
    await settle();
    last().open();
    last().say({ t: "close", why: "off" });
    bridge.look(true);
    await settle();
    expect(FakeSocket.all).toHaveLength(2);
    last().open();
    last().say({ t: "close", why: "denied" });
    bridge.look(true);
    await settle();
    expect(FakeSocket.all).toHaveLength(2);
  });

  it("tells a page that was connected when it is shut out", async () => {
    const { bridge, told } = start();
    bridge.heard({ pp: "open" });
    await letIn();
    last().say({ t: "close", why: "removed" });
    expect(told).toEqual([{ pp: "opened" }, { pp: "closed" }]);
  });
});

it("names a device the way a person would", () => {
  const chrome = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Mobile Safari/537.36";
  const safari = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
  const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
  expect(deviceName(chrome, 5)).toBe("Chrome on Android");
  expect(deviceName(safari, 5)).toBe("Safari on iPhone");
  expect(deviceName(mac, 0)).toBe("Safari on Mac");
  expect(deviceName(mac, 5)).toBe("Safari on iPad");
  expect(deviceName("curl", 0)).toBe("A browser");
});
