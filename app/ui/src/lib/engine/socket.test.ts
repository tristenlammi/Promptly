import { afterEach, describe, expect, it, vi } from "vitest";
import { SocketEngine } from "./socket";
import { EngineError } from "./types";

class FakeSocket {
  static last: FakeSocket | null = null;
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  constructor(public url: string) {
    FakeSocket.last = this;
  }
  send(s: string) {
    this.sent.push(s);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(obj: unknown) {
    this.onmessage?.({ data: JSON.stringify(obj) });
  }
}

const make = (opts = {}) =>
  new SocketEngine("ws://x", { WebSocketImpl: FakeSocket as unknown as typeof WebSocket, minRetryMs: 10, ...opts });

afterEach(() => vi.useRealTimers());

describe("SocketEngine", () => {
  it("sends requests and resolves or rejects with the engine's answer", async () => {
    const e = make();
    e.connect();
    FakeSocket.last!.open();
    expect(e.state.status).toBe("open");
    const p = e.call("projects.list", {});
    const req = JSON.parse(FakeSocket.last!.sent[0]!);
    expect(req).toMatchObject({ method: "projects.list", params: {} });
    FakeSocket.last!.receive({ id: req.id, result: { projects: [] } });
    await expect(p).resolves.toEqual({ projects: [] });

    const q = e.call("threads.get", { thread_id: "nope" });
    const req2 = JSON.parse(FakeSocket.last!.sent[1]!);
    FakeSocket.last!.receive({ id: req2.id, error: { code: "not_found", message: "No such thread." } });
    await expect(q).rejects.toBeInstanceOf(EngineError);
    await expect(q).rejects.toMatchObject({ code: "not_found", message: "No such thread." });
  });

  it("stays closed when whoever hears that it closed ends it", () => {
    vi.useFakeTimers();
    const e = make();
    e.onState((st) => {
      if (st.status === "closed" && st.retryAt) e.close();
    });
    e.connect();
    const first = FakeSocket.last!;
    first.open();
    first.close();
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.last).toBe(first);
    expect(e.state.status).toBe("closed");
  });

  it("delivers events to listeners", () => {
    const e = make();
    e.connect();
    FakeSocket.last!.open();
    const seen: unknown[] = [];
    e.on("projects.changed", (d) => seen.push(d));
    FakeSocket.last!.receive({ event: "projects.changed", data: { projects: [] } });
    expect(seen).toEqual([{ projects: [] }]);
  });

  it("times out, fails pending calls on close, and reconnects with backoff", async () => {
    vi.useFakeTimers();
    const e = make({ timeoutMs: 50 });
    e.connect();
    const first = FakeSocket.last!;
    first.open();
    const slow = e.call("app.info", {});
    vi.advanceTimersByTime(60);
    await expect(slow).rejects.toMatchObject({ code: "timeout" });

    const pending = e.call("app.info", {});
    first.close();
    await expect(pending).rejects.toMatchObject({ code: "disconnected" });
    expect(e.state.status).toBe("closed");
    expect(e.state.status === "closed" && e.state.retryAt).toBeTruthy();

    vi.advanceTimersByTime(100);
    expect(FakeSocket.last).not.toBe(first);
    expect(e.state.status).toBe("connecting");
    FakeSocket.last!.open();
    expect(e.state.status).toBe("open");
    e.close();
    expect(e.state.status).toBe("closed");
  });

  it("refuses calls while not connected", async () => {
    const e = make();
    await expect(e.call("app.info", {})).rejects.toMatchObject({ code: "disconnected" });
  });
});
