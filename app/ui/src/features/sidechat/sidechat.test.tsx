import { act, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { resetComposerStore } from "@/features/composer/draftStore";
import type { MethodName } from "@/protocol";
import { loadThreadDetail, loadThreads, useProvidersStore, useThreads, useThreadsStore } from "@/stores";
import { setupMockEngine } from "@/test/mockEngine";
import { SideChatPanel } from "./index";

let env: Awaited<ReturnType<typeof setupMockEngine>>;
let calls: { method: string; params: Record<string, unknown> }[];

beforeEach(async () => {
  localStorage.clear();
  resetComposerStore();
  env = await setupMockEngine();
  calls = [];
  const original = env.engine.call.bind(env.engine);
  vi.spyOn(env.engine, "call").mockImplementation(((method: MethodName, params: never, options?: never) => {
    calls.push({ method, params: params as Record<string, unknown> });
    return original(method, params, options);
  }) as typeof env.engine.call);
});

afterEach(() => {
  env.stop();
  vi.restoreAllMocks();
  localStorage.clear();
});

const THREAD = "t-readme";
const sideOf = (id: string) => Object.values(useThreadsStore.getState().byId).find((t) => t.side_of === id);

async function renderPanel(threadId: string) {
  await loadThreadDetail(threadId);
  await waitFor(() => expect(useProvidersStore.getState().status).toBe("ready"));
  const user = userEvent.setup();
  render(
    <TooltipProvider>
      <SideChatPanel threadId={threadId} />
    </TooltipProvider>,
  );
  return user;
}

describe("the side chat", () => {
  it("starts beside the thread, takes a question, and leaves the thread as it was", async () => {
    const before = env.engine.data.threads.get(THREAD)!.items.length;
    const user = await renderPanel(THREAD);
    await user.click(screen.getByRole("button", { name: "Ask a question" }));
    await waitFor(() => expect(sideOf(THREAD)).toBeDefined());
    const side = sideOf(THREAD)!;
    expect(side.access).toBe("supervised");

    const box = await screen.findByRole("textbox", { name: "Message" });
    expect(box).toHaveAttribute("placeholder", "Ask about this thread…");
    // A side chat answers: it has a model to pick, and no mode or access of its own.
    expect(screen.queryByRole("button", { name: /^Access:/ })).not.toBeInTheDocument();
    await user.click(box);
    await user.keyboard("why that file?{Enter}");
    await waitFor(() => expect(calls.filter((c) => c.method === "turns.start")).toHaveLength(1));
    expect(calls.find((c) => c.method === "turns.start")!.params.thread_id).toBe(side.id);
    expect(await screen.findByText("why that file?")).toBeInTheDocument();
    expect(env.engine.data.threads.get(THREAD)!.items.length).toBe(before);
  });

  it("is in no thread list, and a new one replaces it", async () => {
    const user = await renderPanel(THREAD);
    await user.click(screen.getByRole("button", { name: "Ask a question" }));
    await waitFor(() => expect(sideOf(THREAD)).toBeDefined());
    const first = sideOf(THREAD)!.id;

    await act(() => loadThreads(null));
    const { result } = renderHook(() => useThreads(null));
    expect(result.current.threads.some((t) => t.id === THREAD)).toBe(true);
    expect(result.current.threads.some((t) => t.side_of)).toBe(false);

    await user.click(screen.getByRole("button", { name: "New" }));
    await waitFor(() => expect(sideOf(THREAD)?.id).not.toBe(first));
    expect(useThreadsStore.getState().byId[first]).toBeUndefined();
  });

  it("says so when the agent can't branch a conversation", async () => {
    await waitFor(() => expect(useProvidersStore.getState().status).toBe("ready"));
    useProvidersStore.setState((s) => ({
      providers: s.providers.map((p) => (p.id === "claude" ? { ...p, capabilities: { ...p.capabilities, side_chat: false } } : p)),
    }));
    await renderPanel(THREAD);
    expect(screen.getByText("This agent can't answer on the side")).toBeInTheDocument();
    expect(within(document.body).queryByRole("button", { name: "Ask a question" })).not.toBeInTheDocument();
  });
});
