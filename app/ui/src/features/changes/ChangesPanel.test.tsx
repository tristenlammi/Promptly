import { runCommand } from "@/lib/commands";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { Toaster, TooltipProvider } from "@/components/ui";
import { EngineError } from "@/lib/engine/types";
import { useThreadDetailStore } from "@/stores";
import { setupMockEngine } from "@/test/mockEngine";
import { ChangesPanel } from "./index";
import { useNotesStore } from "./notes";
import { useScopeStore, useViewedStore } from "./memory";

/*
 * The panel against the mock engine. jsdom has no layout: scroll boxes are given a size so the
 * virtual lists draw their rows (each measured row is 0 px tall, so every row is drawn).
 */

let env: Awaited<ReturnType<typeof setupMockEngine>>;
let spy: MockInstance;
const saved = Object.getOwnPropertyDescriptors(HTMLElement.prototype);

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 1000 });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1000 });
});
afterAll(() => {
  for (const k of ["clientHeight", "clientWidth"] as const) {
    const d = saved[k];
    if (d) Object.defineProperty(HTMLElement.prototype, k, d);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[k];
  }
});

beforeEach(async () => {
  env = await setupMockEngine();
  spy = vi.spyOn(env.engine, "call");
  useScopeStore.setState({ byThread: {} });
  useNotesStore.setState({ byThread: {} });
  useViewedStore.setState({ marks: new Map() });
});
afterEach(() => {
  spy.mockRestore();
  env.stop();
});

function callsOf(method: string): Record<string, unknown>[] {
  return spy.mock.calls.filter((c) => c[0] === method).map((c) => c[1] as Record<string, unknown>);
}

function renderPanel(threadId: string | null) {
  return render(
    <TooltipProvider>
      <ChangesPanel threadId={threadId} />
      <Toaster />
    </TooltipProvider>,
  );
}

function turnsOf(threadId: string) {
  const d = useThreadDetailStore.getState().details[threadId]?.data;
  return (d?.turnIds ?? []).map((id) => d!.turns[id]!);
}

/** t-pagination runs a turn right after connect; wait until it has ended. */
async function finishedPagination() {
  renderPanel("t-pagination");
  await waitFor(
    () => {
      const t = turnsOf("t-pagination");
      if (!t.length || t.some((x) => x.status === "running") || !t.some((x) => x.checkpoint_after)) throw new Error("still running");
    },
    { timeout: 5000 },
  );
  await screen.findByRole("button", { name: /Revert all/ });
}

describe("ChangesPanel", () => {
  it("says so when no thread is open", () => {
    renderPanel(null);
    expect(screen.getByText("No thread open")).toBeInTheDocument();
  });

  it("fetches the thread's summary first, then each file's patch on its own", async () => {
    renderPanel("t-showcase");
    await screen.findAllByText("src/components/");
    const first = turnsOf("t-showcase").find((t) => t.checkpoint_before)!;
    const diffs = callsOf("checkpoints.diff");
    expect(diffs[0]).toEqual({
      thread_id: "t-showcase",
      from: { kind: "checkpoint", id: first.checkpoint_before },
      to: { kind: "working" },
      path: null,
      summary_only: true,
    });
    await waitFor(() => expect(callsOf("checkpoints.diff").filter((p) => p.path).length).toBeGreaterThan(0));
    for (const p of callsOf("checkpoints.diff").slice(1)) {
      expect(p.summary_only).toBe(false);
      expect(typeof p.path).toBe("string");
    }
    expect(callsOf("checkpoints.diff").filter((p) => p.path === null)).toHaveLength(1);
  });

  it("switches scope from the picker: last turn, git uncommitted, against the default branch", async () => {
    const user = userEvent.setup();
    renderPanel("t-showcase");
    await screen.findAllByText("src/components/");
    const turns = turnsOf("t-showcase").filter((t) => t.checkpoint_before);
    const last = turns[turns.length - 1]!;

    await user.click(screen.getByRole("button", { name: /Compare:/ }));
    await user.click(await screen.findByRole("option", { name: /Last turn/ }));
    await waitFor(() =>
      expect(callsOf("checkpoints.diff")).toContainEqual({
        thread_id: "t-showcase",
        from: { kind: "checkpoint", id: last.checkpoint_before },
        to: last.checkpoint_after ? { kind: "checkpoint", id: last.checkpoint_after } : { kind: "working" },
        path: null,
        summary_only: true,
      }),
    );

    await user.click(screen.getByRole("button", { name: /Compare:/ }));
    await user.click(await screen.findByRole("option", { name: /Uncommitted/ }));
    await waitFor(() =>
      expect(callsOf("git.diff")).toContainEqual({ workspace: { kind: "thread", thread_id: "t-showcase" }, against: { kind: "head" }, path: null, summary_only: true }),
    );

    await user.click(screen.getByRole("button", { name: /Compare:/ }));
    await user.click(await screen.findByRole("option", { name: /Against main/ }));
    await waitFor(() =>
      expect(callsOf("git.diff")).toContainEqual({
        workspace: { kind: "thread", thread_id: "t-showcase" },
        against: { kind: "branch", branch: "main" },
        path: null,
        summary_only: true,
      }),
    );
  });

  it("says which files the saved points leave out, so rewind won't put them back", async () => {
    renderPanel("t-showcase");
    const note = await screen.findByRole("note", { name: "Not covered by rewind" });
    expect(note).toHaveTextContent(/1 file larger than 50 MB \(assets\/demo-recording\.mp4\)/);
    expect(note).toHaveTextContent(/2 paths that couldn't be read \(private\/, data\/locked\.db\)/);
  });

  it("opens on one turn when another feature asks (changes.showTurn)", async () => {
    renderPanel("t-showcase");
    await screen.findAllByText("src/components/");
    const turn = turnsOf("t-showcase").filter((t) => t.checkpoint_before && t.checkpoint_after)[1]!;
    act(() => {
      expect(runCommand("changes.showTurn", { threadId: "t-showcase", turnId: turn.id })).toBe(true);
    });
    await waitFor(() =>
      expect(callsOf("checkpoints.diff")).toContainEqual({
        thread_id: "t-showcase",
        from: { kind: "checkpoint", id: turn.checkpoint_before },
        to: { kind: "checkpoint", id: turn.checkpoint_after },
        path: null,
        summary_only: true,
      }),
    );
    expect(screen.getByRole("button", { name: "Compare: Turn 2" })).toBeInTheDocument();
  });

  it("filters the file list and moves through it with the keyboard", async () => {
    const user = userEvent.setup();
    renderPanel("t-showcase");
    const list = await screen.findByRole("tree", { name: "Changed files" });
    const fileCount = () => within(list).queryAllByRole("treeitem").filter((e) => e.getAttribute("aria-expanded") === null).length;
    const before = fileCount();
    expect(before).toBeGreaterThan(1);

    const filter = screen.getByRole("textbox", { name: "Filter files" });
    filter.focus();
    await user.keyboard("README");
    await waitFor(() => expect(fileCount()).toBe(1));
    await user.clear(filter);
    await waitFor(() => expect(fileCount()).toBe(before));

    list.focus();
    await user.keyboard("j");
    const firstActive = list.getAttribute("aria-activedescendant");
    expect(firstActive).toBeTruthy();
    await user.keyboard("j");
    expect(list.getAttribute("aria-activedescendant")).not.toBe(firstActive);
    await user.keyboard("k");
    expect(list.getAttribute("aria-activedescendant")).toBe(firstActive);
  });

  it("can't revert while a turn is running", async () => {
    renderPanel("t-showcase");
    const btn = await screen.findByRole("button", { name: /Revert all/ });
    expect(btn).toBeDisabled();
  });

  it("reverts everything with one restore of the thread's first saved point, and undoes it", async () => {
    const user = userEvent.setup();
    await finishedPagination();
    const first = turnsOf("t-pagination").find((t) => t.checkpoint_before)!;
    await user.click(screen.getByRole("button", { name: /Revert all/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/The whole folder goes back/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: /^Revert \d+ files?$/ }));
    await waitFor(() =>
      expect(callsOf("checkpoints.restore")[0]).toEqual({ thread_id: "t-pagination", checkpoint_id: first.checkpoint_before, paths: null, rewind_conversation: false }),
    );
    const undo = await screen.findByRole("button", { name: "Undo" });
    const res = (await spy.mock.results.find((_r, i) => spy.mock.calls[i]![0] === "checkpoints.restore")!.value) as { undo_checkpoint_id: string };
    await user.click(undo);
    await waitFor(() =>
      expect(callsOf("checkpoints.restore")[1]).toEqual({ thread_id: "t-pagination", checkpoint_id: res.undo_checkpoint_id, paths: null, rewind_conversation: false }),
    );
  });

  it("shows the engine's sentence in the dialog when a turn is running in another thread of the same folder", async () => {
    const sentence = "A turn is running in this folder (in this thread or another thread of the project). Stop it before going back to a saved point.";
    const user = userEvent.setup();
    await finishedPagination();
    const original = env.engine.call.bind(env.engine);
    spy.mockImplementation(((method: string, params: unknown, opts: unknown) => {
      if (method === "checkpoints.restore") return Promise.reject(new EngineError({ code: "conflict", message: sentence }));
      return (original as (m: string, p: unknown, o: unknown) => Promise<unknown>)(method, params, opts);
    }) as typeof env.engine.call);
    await user.click(screen.getByRole("button", { name: /Revert all/ }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /^Revert \d+ files?$/ }));
    expect(await within(dialog).findByText(sentence)).toBeInTheDocument();
    // Nothing was reverted, so no "Reverted" toast and no Undo.
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("reverts one file (with paths) from its menu", async () => {
    const user = userEvent.setup();
    await finishedPagination();
    const first = turnsOf("t-pagination").find((t) => t.checkpoint_before)!;
    const menus = await screen.findAllByRole("button", { name: /^Actions for / });
    const path = menus[0]!.getAttribute("aria-label")!.replace("Actions for ", "");
    await user.click(menus[0]!);
    await user.click(await screen.findByRole("menuitem", { name: /Revert this file/ }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Revert file" }));
    await waitFor(() =>
      expect(callsOf("checkpoints.restore")[0]).toEqual({ thread_id: "t-pagination", checkpoint_id: first.checkpoint_before, paths: [path], rewind_conversation: false }),
    );
    expect(await screen.findByRole("button", { name: "Undo" })).toBeInTheDocument();
  });

  it("collects notes from the gutter and sends them as one message", async () => {
    const user = userEvent.setup();
    await finishedPagination();
    const gutters = await screen.findAllByRole("button", { name: /^Add a note on line/ });
    fireEvent.mouseDown(gutters[0]!, { button: 0 });
    fireEvent.mouseUp(window);
    const box = await screen.findByRole("textbox", { name: "Note for the agent" });
    box.focus();
    await user.keyboard("Please explain this.");
    await user.click(screen.getByRole("button", { name: "Add note" }));
    expect(await screen.findByRole("button", { name: "1 note" })).toBeInTheDocument();
    expect(useNotesStore.getState().byThread["t-pagination"]).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: /Send to agent/ }));
    await waitFor(() => expect(callsOf("turns.start")).toHaveLength(1));
    const sent = callsOf("turns.start")[0]!;
    expect(sent.thread_id).toBe("t-pagination");
    const text = (sent.input as { type: string; text: string }[])[0]!.text;
    expect(text).toMatch(/^I have a note on your changes/);
    expect(text).toContain("Please explain this.");
    expect(text).toMatch(/```diff\n[+ -]/);
    await waitFor(() => expect(useNotesStore.getState().byThread["t-pagination"]).toHaveLength(0));
  });

  it("marks a file viewed, which folds its diff", async () => {
    const user = userEvent.setup();
    await finishedPagination();
    const boxes = await screen.findAllByRole("checkbox");
    const before = screen.queryAllByRole("button", { name: /^Add a note on/ }).length;
    expect(before).toBeGreaterThan(0);
    await user.click(boxes[0]!);
    expect(boxes[0]).toHaveAttribute("data-state", "checked");
    await waitFor(() => expect(screen.queryAllByRole("button", { name: /^Add a note on/ }).length).toBeLessThan(before));
    expect(useViewedStore.getState().marks.size).toBe(1);
  });
});
