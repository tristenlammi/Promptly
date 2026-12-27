import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Bridge } from "./bridge";
import { Connection, cut, type Stand } from "./connection";
import { codeFor, commitment, deviceName, gather, signedBy, vouchFor, type DeviceKey } from "./device";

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
const words = { ask: true, vouches: () => [], vouched: () => {} };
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
    const line = new Connection({ ...words, url: "wss://p/ws", computer: "c1", name: "Chrome on Android", token, key: () => Promise.resolve(key), stand: (s) => stands.push(s), heard: (s) => heard.push(s), ...over });
    return { line, stands, heard, token };
  };

  it("proves itself to an older app, waits for the person's yes, and then passes on what is said", async () => {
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
    await vi.waitFor(() => expect(stands).toHaveLength(2));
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
    const bridge = new Bridge({ ...words, url: "wss://p/ws", computer: "c1", name: "x", token: () => Promise.resolve("t"), key: () => Promise.resolve(key), tell: (m) => told.push(m), stand: (s) => stands.push(s), ready: () => {} });
    return { bridge, told, stands };
  };
  const letIn = async () => {
    await settle();
    last().open();
    const { sent } = last();
    last().pc({ challenge: "abc" });
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    last().pc({ state: "open" });
    await settle();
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

describe("the first words with an app that checks both ways", () => {
  const newKey = async (): Promise<DeviceKey> => {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const b64 = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b)));
    return { key: b64(await crypto.subtle.exportKey("raw", pair.publicKey)), sign: async (t) => b64(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(t))) };
  };
  const heard = (n: number) => JSON.parse(last().sent[n].s as string) as Record<string, string>;
  const meet = async (over: Partial<ConstructorParameters<typeof Connection>[0]> = {}) => {
    vi.useRealTimers();
    const [mine, theirs] = [await newKey(), await newKey()];
    const stands: Stand[] = [];
    const door = vi.fn();
    const vouched = vi.fn();
    const line = new Connection({ ...words, vouched, door, url: "wss://p/ws", computer: "c1", name: "Phone", token: () => Promise.resolve("t"), key: () => Promise.resolve(mine), stand: (s) => stands.push(s), heard: () => {}, ...over });
    await vi.waitFor(() => expect(last()).toBeDefined());
    last().open();
    last().pc({ challenge: "abc", name: "DESK", v: 2 });
    await vi.waitFor(() => expect(last().sent).toHaveLength(2));
    // The number is promised before the computer's is known, and only then told.
    expect(Object.keys(heard(1))).toEqual(["commit"]);
    last().pc({ nonce: "n2", key: theirs.key });
    await vi.waitFor(() => expect(last().sent).toHaveLength(3));
    const proof = heard(2);
    expect(heard(1).commit).toBe(await commitment(mine.key, proof.nonce));
    expect(await signedBy(mine.key, "promptly-projects:v1:c1:abc", proof.sig)).toBe(true);
    const open = async (key = theirs) => last().pc({ state: "open", vouches: [{ by: "x", at: 1, sig: "s" }], sig: await key.sign(`promptly-projects:host:v1:c1:${proof.nonce}:n2`) });
    return { line, stands, door, vouched, mine, theirs, proof, open };
  };

  it("works out the same digits and promise as the app does", async () => {
    // The same words as in `app/crates/feed/src/trust.rs`.
    expect(await codeFor(["KEY", "HOST"], ["abc", "def"])).toBe("009 927");
    expect((await commitment("KEY", "abc")).slice(0, 16)).toBe("5deae584c5bda2f1");
  });

  it("shows digits made from both keys, and takes the computer's word only when it signed it", async () => {
    const { stands, mine, theirs, proof, open, vouched } = await meet();
    last().pc({ state: "asking", code: "000 000" });
    await vi.waitFor(() => expect(stands).toHaveLength(1));
    expect(stands[0]).toEqual({ is: "asking", code: await codeFor([mine.key, theirs.key], [proof.nonce, "n2"]) });
    await open();
    await vi.waitFor(() => expect(stands[1]).toEqual({ is: "open" }));
    expect(vouched).toHaveBeenCalledWith([{ by: "x", at: 1, sig: "s" }]);
  });

  it("does not believe somebody else's yes", async () => {
    const { stands, open, vouched } = await meet();
    await open(await newKey());
    await vi.waitFor(() => expect(stands).toEqual([{ is: "closed", why: "proof" }]));
    expect(vouched).not.toHaveBeenCalled();
  });

  it("only looks when nobody wants in, and answers for another device with its own word", async () => {
    const { line, stands, proof, open, door, mine } = await meet({ ask: false });
    expect(proof).toMatchObject({ quiet: true, door: true });
    await open();
    await vi.waitFor(() => expect(stands).toEqual([{ is: "open" }]));
    line.onlyList();
    expect(heard(3)).toEqual({ door: { only: "list" } });
    const asking = { id: "q1", name: "Office laptop", code: "482 913", device: "d1" };
    last().pc({ door: { asking } });
    expect(door).toHaveBeenLastCalledWith(asking);
    await line.answer(asking, true);
    const { answer } = heard(4).door as unknown as { answer: { id: string; yes: boolean; vouch: { at: number; sig: string } } };
    expect(answer).toMatchObject({ id: "q1", yes: true });
    expect(await signedBy(mine.key, `promptly-projects:vouch:v1:d1:${answer.vouch.at}`, answer.vouch.sig)).toBe(true);
    await line.answer(asking, false);
    expect(heard(5)).toEqual({ door: { answer: { id: "q1", yes: false } } });
  });

  it("keeps the newest word of each, and none that is old", async () => {
    const now = Math.floor(Date.now() / 1000);
    const v = (by: string, at: number) => ({ by, at, sig: "s" });
    expect(gather([v("a", now - 50), v("old", 5)], [v("a", now), v("b", now - 9), { by: 3 }, null])).toEqual([v("a", now), v("b", now - 9)]);
    expect((await vouchFor(await newKey(), "d")).by).toMatch(/^[0-9a-f]{24}$/);
  });
});
