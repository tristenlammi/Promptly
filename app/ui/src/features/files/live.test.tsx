import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EngineError } from "@/lib/engine";
import { ACME, NOTES, renderPanel, setup, spyCalls, type Env } from "./testkit";

let env: Env;
beforeEach(async () => {
  env = await setup();
});
afterEach(() => env.stop());

const watchCalls = (calls: ReturnType<typeof spyCalls>, method: "files.watch" | "files.unwatch", projectId: string) =>
  calls.of(method).filter((p) => (p.workspace as { project_id?: string }).project_id === projectId);

describe("watching", () => {
  it("watches while a workspace is shown and unwatches when it changes or the panel goes", async () => {
    const calls = spyCalls(env);
    const r = renderPanel(ACME);
    await waitFor(() => expect(watchCalls(calls, "files.watch", "p-acme-web")).toHaveLength(1));
    expect(watchCalls(calls, "files.unwatch", "p-acme-web")).toHaveLength(0);

    r.setWorkspace(NOTES);
    await waitFor(() => expect(watchCalls(calls, "files.watch", "p-notes")).toHaveLength(1));
    await waitFor(() => expect(watchCalls(calls, "files.unwatch", "p-acme-web")).toHaveLength(1));
    expect(watchCalls(calls, "files.unwatch", "p-notes")).toHaveLength(0);

    r.unmount();
    await waitFor(() => expect(watchCalls(calls, "files.unwatch", "p-notes")).toHaveLength(1));
    expect(watchCalls(calls, "files.watch", "p-acme-web")).toHaveLength(1);
    expect(watchCalls(calls, "files.unwatch", "p-acme-web")).toHaveLength(1);
  });

  it("does not watch without a workspace", async () => {
    const calls = spyCalls(env);
    const r = renderPanel(null);
    r.unmount();
    expect(calls.of("files.watch")).toHaveLength(0);
    expect(calls.of("files.unwatch")).toHaveLength(0);
  });

  it("unwatches once a watch that was still being answered has been, if the panel left first", async () => {
    const real = env.engine.call.bind(env.engine);
    let release: () => void = () => {};
    const gate = new Promise<void>((res) => (release = res));
    const calls = vi.spyOn(env.engine, "call").mockImplementation(((m: string, p: unknown, o: unknown) => {
      if (m === "files.watch") return gate.then(() => ({}));
      return (real as (m: string, p: unknown, o: unknown) => Promise<unknown>)(m, p, o);
    }) as never);
    const r = renderPanel(ACME);
    await waitFor(() => expect(calls.mock.calls.filter((c) => c[0] === "files.watch")).toHaveLength(1));
    r.unmount();
    expect(calls.mock.calls.filter((c) => c[0] === "files.unwatch")).toHaveLength(0);
    release();
    await waitFor(() => expect(calls.mock.calls.filter((c) => c[0] === "files.unwatch")).toHaveLength(1));
  });

  it("does not unwatch a watch the engine refused", async () => {
    const real = env.engine.call.bind(env.engine);
    const calls = vi.spyOn(env.engine, "call").mockImplementation(((m: string, p: unknown, o: unknown) => {
      if (m === "files.watch") return Promise.reject(new EngineError({ code: "internal", message: "No watcher." }));
      return (real as (m: string, p: unknown, o: unknown) => Promise<unknown>)(m, p, o);
    }) as never);
    const r = renderPanel(ACME);
    await waitFor(() => expect(calls.mock.calls.filter((c) => c[0] === "files.watch")).toHaveLength(1));
    await screen.findByRole("treeitem", { name: /^src/ });
    r.unmount();
    await act(async () => {});
    expect(calls.mock.calls.filter((c) => c[0] === "files.unwatch")).toHaveLength(0);
  });

  it("watches again on the new connection after a reconnect", async () => {
    const calls = spyCalls(env);
    renderPanel(ACME);
    await waitFor(() => expect(watchCalls(calls, "files.watch", "p-acme-web")).toHaveLength(1));
    act(() => env.engine.simulateDisconnect());
    await waitFor(() => expect(env.engine.state.status).not.toBe("open"));
    act(() => env.engine.simulateReconnect());
    await waitFor(() => expect(watchCalls(calls, "files.watch", "p-acme-web")).toHaveLength(2));
  });
});
