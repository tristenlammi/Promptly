import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Toaster, TooltipProvider } from "@/components/ui";
import { getDraft, resetComposerStore } from "@/features/composer/draftStore";
import type { MethodName } from "@/protocol";
import { setupMockEngine } from "@/test/mockEngine";
import { EditResendDialog, draftOf, forkThread } from ".";

let env: Awaited<ReturnType<typeof setupMockEngine>>;
let calls: { method: string; params: Record<string, unknown> }[];

beforeEach(async () => {
  window.location.hash = "#/";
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
});

const callsOf = (m: string) => calls.filter((c) => c.method === m);
const THREAD = "t-readme";

describe("a sent message, back in the box", () => {
  it("keeps the words and the mentions in their places, and leaves a picked element out", () => {
    expect(
      draftOf([
        { type: "text", text: "What does " },
        { type: "mention", path: "src/cart.js" },
        { type: "text", text: " export?" },
        { type: "text", text: "[Element picked in the preview of the running app: http://localhost:5173/]\nSelector: button" },
        { type: "image", path: "C:/x/pic.png", mime: "image/png" },
      ]),
    ).toEqual({ text: "What does @src/cart.js export?", mentions: [{ path: "src/cart.js", isDir: false }] });
  });
});

describe("forking a thread", () => {
  it("makes a copy up to the last finished turn and opens it; the thread is as it was", async () => {
    render(<Toaster />);
    const before = structuredClone(env.engine.data.threads.get(THREAD)!.items.map((i) => i.id));
    const id = await forkThread(THREAD);
    expect(id).toBeTruthy();
    expect(callsOf("threads.fork")[0]!.params).toEqual({ thread_id: THREAD, turn_id: null });
    expect(window.location.hash).toBe(`#/t/${id}`);
    const fork = env.engine.data.threads.get(id!)!;
    expect(fork.thread.title).toMatch(/ \(fork\)$/);
    expect(fork.turns.length).toBeGreaterThan(0);
    expect(fork.items.length).toBeGreaterThan(0);
    expect(fork.items.every((i) => i.thread_id === id)).toBe(true);
    expect(env.engine.data.threads.get(THREAD)!.items.map((i) => i.id)).toEqual(before);
    expect(await screen.findByText("Forked")).toBeInTheDocument();
  });

  it("says why when the agent can't be picked up part of the way", async () => {
    render(<Toaster />);
    env.engine.data.providers.find((p) => p.id === env.engine.data.threads.get(THREAD)!.thread.provider_id)!.capabilities.fork = false;
    expect(await forkThread(THREAD)).toBeNull();
    expect(await screen.findByText(/can't pick a conversation up/)).toBeInTheDocument();
    env.engine.data.providers.find((p) => p.id === env.engine.data.threads.get(THREAD)!.thread.provider_id)!.capabilities.fork = true;
  });
});

describe("edit and resend", () => {
  async function open(remembers = true) {
    const rec = env.engine.data.threads.get(THREAD)!;
    const turn = rec.turns[0]!;
    const message = rec.items.find((i) => i.turn_id === turn.id && i.kind.type === "user_message")!;
    const parts = message.kind.type === "user_message" ? message.kind.parts : [];
    const user = userEvent.setup();
    render(
      <TooltipProvider>
        <EditResendDialog threadId={THREAD} turn={turn} parts={parts} remembers={remembers} open onOpenChange={() => {}} />
      </TooltipProvider>,
    );
    return { user, rec, turn, parts, dialog: await screen.findByRole("dialog") };
  }

  it("takes the conversation back, leaves the files, and puts the message in the box", async () => {
    const { user, rec, turn, parts, dialog } = await open();
    expect(within(dialog).getByText(/the agent no longer remembers them/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Edit and resend" }));
    await waitFor(() => expect(callsOf("threads.rewind")).toHaveLength(1));
    expect(callsOf("threads.rewind")[0]!.params).toEqual({ thread_id: THREAD, before_turn_id: turn.id });
    expect(callsOf("checkpoints.restore")).toHaveLength(0);
    await waitFor(() => expect(getDraft(THREAD).text).toBe(draftOf(parts).text));
    expect(getDraft(THREAD).text.length).toBeGreaterThan(0);
    expect(rec.turns.some((t) => t.id === turn.id)).toBe(false);
  });

  it("puts the files back too when asked, through the saved point before the message", async () => {
    const { user, turn, dialog } = await open();
    if (!turn.checkpoint_before) return;
    await user.click(within(dialog).getByRole("radio", { name: "Put the files back too" }));
    await user.click(within(dialog).getByRole("button", { name: "Edit and resend" }));
    await waitFor(() => expect(callsOf("checkpoints.restore")).toHaveLength(1));
    expect(callsOf("checkpoints.restore")[0]!.params).toMatchObject({
      thread_id: THREAD,
      checkpoint_id: turn.checkpoint_before,
      rewind_conversation: true,
      before_turn_id: turn.id,
    });
    expect(callsOf("threads.rewind")).toHaveLength(0);
  });

  it("says the agent starts afresh when it can't be taken back part of the way", async () => {
    const { dialog } = await open(false);
    expect(within(dialog).getByText(/starts afresh and remembers none of the thread/)).toBeInTheDocument();
  });
});
