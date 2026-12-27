import { afterEach, expect, it, vi } from "vitest";
import { FrameSocket, listenToPromptly } from "./frame";
import { SocketEngine } from "./socket";

const say = (data: unknown, source: Window | null = window.parent) => window.dispatchEvent(new MessageEvent("message", { data, source }));
let stop = () => {};
afterEach(() => {
  stop();
  vi.restoreAllMocks();
});

it("carries requests and answers through the page around it, and from nobody else", async () => {
  const sent = vi.spyOn(window.parent, "postMessage").mockImplementation(() => {});
  const on = { wake: vi.fn(), thread: vi.fn(), theme: vi.fn() };
  stop = listenToPromptly(on);
  expect(sent).toHaveBeenLastCalledWith({ pp: "ready", bare: false }, "*");
  const engine = new SocketEngine("promptly:", { WebSocketImpl: FrameSocket as unknown as typeof WebSocket });
  engine.connect();
  expect(sent).toHaveBeenLastCalledWith({ pp: "open" }, "*");
  say({ pp: "opened" }, null);
  expect(engine.state.status).toBe("connecting");
  say({ pp: "opened" });
  expect(engine.state.status).toBe("open");

  const asked = engine.call("projects.list", {});
  const frame = sent.mock.lastCall![0] as { pp: string; s: string };
  expect(frame.pp).toBe("send");
  const { id } = JSON.parse(frame.s) as { id: number };
  say({ pp: "said", s: JSON.stringify({ id, result: { projects: [] } }) });
  await expect(asked).resolves.toEqual({ projects: [] });

  say({ pp: "thread", id: "t1" });
  say({ pp: "theme", theme: "dark" });
  say({ pp: "theme", theme: "javascript:" });
  expect(on.thread).toHaveBeenCalledWith("t1");
  expect(on.theme.mock.calls).toEqual([["dark"]]);

  say({ pp: "closed" });
  expect(engine.state.status).toBe("closed");
  engine.close();
});
