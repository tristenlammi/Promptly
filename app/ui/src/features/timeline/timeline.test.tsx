import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Toaster, TooltipProvider } from "@/components/ui";
import { EngineError } from "@/lib/engine/types";
import { SHOWCASE_THREAD_ID } from "@/lib/engine/mock";
import type { Item } from "@/protocol";
import { applyTimelineEvents, useThreadDetailStore } from "@/stores";
import { setupMockEngine } from "@/test/mockEngine";
import { Timeline } from "./index";
import type * as ItemBodyNs from "./items/ItemBody";
import { resetCollapse } from "./model/collapse";

type ItemBodyModule = typeof ItemBodyNs;

/** Renders of each item's body, by item id: to prove a delta re-renders only its item. */
const renders = new Map<string, number>();

vi.mock("./items/ItemBody", async (importOriginal) => {
  const actual = await importOriginal<ItemBodyModule>();
  return {
    ItemBody: (props: { item: Item; superseded?: boolean }) => {
      renders.set(props.item.id, (renders.get(props.item.id) ?? 0) + 1);
      return actual.ItemBody(props);
    },
  };
});

// jsdom lays nothing out. Give elements a tall viewport so the virtualiser draws every row
// (rows themselves measure 0 high).
const sizes = {
  clientHeight: Object.getOwnPropertyDescriptor(Element.prototype, "clientHeight"),
  clientWidth: Object.getOwnPropertyDescriptor(Element.prototype, "clientWidth"),
};
beforeAll(() => {
  Object.defineProperty(Element.prototype, "clientHeight", { configurable: true, get: () => 20_000 });
  Object.defineProperty(Element.prototype, "clientWidth", { configurable: true, get: () => 800 });
});
afterAll(() => {
  if (sizes.clientHeight) Object.defineProperty(Element.prototype, "clientHeight", sizes.clientHeight);
  if (sizes.clientWidth) Object.defineProperty(Element.prototype, "clientWidth", sizes.clientWidth);
});

let env: Awaited<ReturnType<typeof setupMockEngine>>;
beforeEach(async () => {
  env = await setupMockEngine();
  resetCollapse();
  renders.clear();
});
afterEach(() => env.stop());

function show(threadId = SHOWCASE_THREAD_ID) {
  return render(
    <TooltipProvider>
      <div style={{ height: 800 }}>
        <Timeline threadId={threadId} />
      </div>
    </TooltipProvider>,
  );
}

async function ready() {
  await screen.findByText(/Can you get me oriented/);
}

/** Opens every folded stretch of work. */
async function openWork(user: ReturnType<typeof userEvent.setup>) {
  for (const line of screen.getAllByTitle("Show every step")) await user.click(line);
}

describe("Timeline against the showcase thread", () => {
  it("renders every item kind", async () => {
    const user = userEvent.setup();
    const { container } = show();
    await ready();
    await openWork(user);
    // Reads and searches sit in the "Explored" group: open it.
    await user.click(screen.getByRole("button", { name: /Explored 4 files, 1 search/ }));
    const kinds = new Set([...container.querySelectorAll("[data-kind]")].map((e) => e.getAttribute("data-kind")));
    for (const k of [
      "user_message",
      "assistant_message",
      "reasoning",
      "command",
      "file_change",
      "file_read",
      "search",
      "web",
      "tool",
      "todos",
      "plan",
      "sub_agent",
      "approval",
      "question",
      "error",
      "notice",
    ]) {
      expect(kinds, k).toContain(k);
    }
    // Designed, not dumped: a few things a person would read.
    expect(screen.getAllByText("Thought for 800ms").length).toBeGreaterThan(0);
    expect(screen.getByText("Edited 5 files")).toBeInTheDocument();
    expect(screen.getByText("exit 1")).toBeInTheDocument();
    expect(screen.getByText("Count invoices per currency")).toBeInTheDocument();
    expect(screen.getByText("3 of 5 done")).toBeInTheDocument();
  });

  it("groups by turn: each finished turn ends with a footer, the running one with the working line", async () => {
    show();
    await ready();
    expect(screen.getAllByText(/^Worked for /)).toHaveLength(3);
    // The working line (a live status); the approval and question cards say it too, now that
    // the real ones render in place of the slot's placeholders.
    const working = screen.getAllByRole("status").find((el) => el.getAttribute("aria-live") === "polite");
    expect(working).toHaveTextContent("Waiting for you");
    expect(screen.getByRole("button", { name: /5 files changed/ })).toBeInTheDocument();
    // A turn runs, so nothing can be rewound.
    expect(screen.queryByRole("button", { name: "Rewind to before this" })).toBeNull();
  });

  it("groups a sub-agent's items inside it", async () => {
    const user = userEvent.setup();
    const { container } = show();
    await ready();
    await openWork(user);
    const toggle = screen.getByRole("button", { name: /Helper agent test-investigator/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    const card = toggle.closest("[data-sub-agent]") as HTMLElement;
    const inner = [...card.querySelectorAll("[data-kind]")].map((e) => e.getAttribute("data-kind"));
    expect(inner).toEqual(["file_read", "command", "assistant_message"]);
    // The children are not also drawn at the top level.
    expect(container.querySelectorAll('[data-kind="assistant_message"]').length).toBeGreaterThan(0);
    expect(within(card).getByText(/Found it/)).toBeInTheDocument();
  });

  it("collapses a finished turn by default and remembers what the person opens", async () => {
    const user = userEvent.setup();
    show();
    await ready();
    // The steps are behind one line; the answer is in view.
    expect(screen.queryByRole("button", { name: "Command: npm test" })).toBeNull();
    await openWork(user);
    const npmTest = screen.getByRole("button", { name: "Command: npm test" });
    const lint = screen.getByRole("button", { name: "Command: npm run lint" });
    expect(npmTest).toHaveAttribute("aria-expanded", "false");
    // Failed: open so the reason shows.
    expect(lint).toHaveAttribute("aria-expanded", "true");
    await user.click(npmTest);
    expect(screen.getByRole("button", { name: "Command: npm test" })).toHaveAttribute("aria-expanded", "true");
  });

  it("re-renders only the item a delta changes", async () => {
    show();
    await ready();
    const data = useThreadDetailStore.getState().details[SHOWCASE_THREAD_ID]!.data!;
    const target = data.itemIds.map((id) => data.items[id]!).find((i) => i.kind.type === "assistant_message" && !i.parent_id)!;
    const before = new Map(renders);
    act(() => {
      applyTimelineEvents([{ type: "delta", threadId: SHOWCASE_THREAD_ID, delta: { thread_id: SHOWCASE_THREAD_ID, item_id: target.id, field: "text", text: " One more line." } }]);
    });
    await screen.findByText(/One more line\./);
    const changed = [...renders].filter(([id, n]) => n !== (before.get(id) ?? 0)).map(([id]) => id);
    expect(changed).toEqual([target.id]);
  });
});

describe("Rewind", () => {
  it("asks files only or files and conversation, calls checkpoints.restore with the turn's saved point, then reloads", async () => {
    // Let the showcase's last turn be finished so rewinding is offered.
    const rec = env.engine.data.threads.get(SHOWCASE_THREAD_ID)!;
    const last = rec.turns[rec.turns.length - 1]!;
    last.status = "completed";
    last.completed_at = last.started_at + 1000;
    const spy = vi.spyOn(env.engine, "call");
    const user = userEvent.setup();
    show();
    await ready();
    const buttons = await screen.findAllByRole("button", { name: "Rewind to before this" });
    expect(buttons).toHaveLength(4);
    await user.click(buttons[1]!);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("radio", { name: "Files and conversation" }));
    const loadsBefore = spy.mock.calls.filter(([m]) => m === "threads.get").length;
    await user.click(within(dialog).getByRole("button", { name: "Rewind" }));
    await waitFor(() => expect(spy.mock.calls.map((c) => c[0])).toContain("checkpoints.restore"));
    const restore = spy.mock.calls.find((c) => c[0] === "checkpoints.restore");
    expect(restore?.[1]).toEqual({
      thread_id: SHOWCASE_THREAD_ID,
      checkpoint_id: `${SHOWCASE_THREAD_ID}-cp3`,
      paths: null,
      rewind_conversation: true,
      before_turn_id: `${SHOWCASE_THREAD_ID}-turn2`,
    });
    await waitFor(() => expect(spy.mock.calls.filter(([m]) => m === "threads.get").length).toBe(loadsBefore + 1));
    // Turns 2 to 4 are gone.
    await waitFor(() => expect(screen.queryByText(/Run the tests and the linter/)).toBeNull());
    expect(screen.getByText(/Can you get me oriented/)).toBeInTheDocument();
  });
});

describe("Rewind, when the engine says more", () => {
  function finishShowcase() {
    const rec = env.engine.data.threads.get(SHOWCASE_THREAD_ID)!;
    const last = rec.turns[rec.turns.length - 1]!;
    last.status = "completed";
    last.completed_at = last.started_at + 1000;
  }
  async function openRewind(user: ReturnType<typeof userEvent.setup>) {
    render(
      <TooltipProvider>
        <Toaster />
        <div style={{ height: 800 }}>
          <Timeline threadId={SHOWCASE_THREAD_ID} />
        </div>
      </TooltipProvider>,
    );
    await ready();
    const buttons = await screen.findAllByRole("button", { name: "Rewind to before this" });
    await user.click(buttons[1]!);
    return await screen.findByRole("dialog");
  }

  it("says the conversation could not be rewound when only the files went back, and still offers the undo", async () => {
    finishShowcase();
    const original = env.engine.call.bind(env.engine);
    const spy = vi.spyOn(env.engine, "call").mockImplementation(((method: string, params: unknown) => {
      if (method === "checkpoints.restore" && (params as { rewind_conversation: boolean }).rewind_conversation) {
        return Promise.resolve({ restored: 2, not_restored: [], undo_checkpoint_id: "cp-undo", rewind_error: "The agent's own record of this conversation is gone." });
      }
      return (original as (m: string, p: unknown) => Promise<unknown>)(method, params);
    }) as typeof env.engine.call);
    const user = userEvent.setup();
    const dialog = await openRewind(user);
    await user.click(within(dialog).getByRole("radio", { name: "Files and conversation" }));
    await user.click(within(dialog).getByRole("button", { name: "Rewind" }));
    expect(await screen.findByText("The files were rewound, but the conversation could not be")).toBeInTheDocument();
    expect(screen.getByText("The agent's own record of this conversation is gone.")).toBeInTheDocument();
    await user.click(within(screen.getByText("The files were rewound, but the conversation could not be").closest<HTMLElement>("[role=status]")!).getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(spy.mock.calls.filter((c) => c[0] === "checkpoints.restore").at(-1)?.[1]).toEqual({
        thread_id: SHOWCASE_THREAD_ID,
        checkpoint_id: "cp-undo",
        paths: null,
        rewind_conversation: false,
      }),
    );
  });

  it("shows the engine's refusal inside the dialog when a turn is running in another thread of the folder", async () => {
    finishShowcase();
    const sentence = "A turn is running in this folder (in this thread or another thread of the project). Stop it before going back to a saved point.";
    const original = env.engine.call.bind(env.engine);
    vi.spyOn(env.engine, "call").mockImplementation(((method: string, params: unknown) => {
      if (method === "checkpoints.restore") return Promise.reject(new EngineError({ code: "conflict", message: sentence }));
      return (original as (m: string, p: unknown) => Promise<unknown>)(method, params);
    }) as typeof env.engine.call);
    const user = userEvent.setup();
    const dialog = await openRewind(user);
    await user.click(within(dialog).getByRole("button", { name: "Rewind" }));
    expect(await within(dialog).findByText(sentence)).toBeInTheDocument();
  });
});

describe("Rewind over work that was committed since", () => {
  it("says so, and leaves the files alone unless told otherwise", async () => {
    const rec = env.engine.data.threads.get(SHOWCASE_THREAD_ID)!;
    const last = rec.turns[rec.turns.length - 1]!;
    last.status = "completed";
    last.completed_at = last.started_at + 1000;
    const real = env.engine.call.bind(env.engine);
    const spy = vi.spyOn(env.engine, "call").mockImplementation(((method: string, params: unknown, opts: unknown) =>
      method === "checkpoints.commits_since" ? Promise.resolve({ commits: 2, latest: "Import servers" }) : real(method as never, params as never, opts as never)) as never);
    const user = userEvent.setup();
    show();
    await ready();
    await user.click((await screen.findAllByRole("button", { name: "Rewind to before this" }))[1]!);
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(within(dialog).getByRole("radio", { name: "Conversation only" })).toBeChecked());
    expect(dialog).toHaveTextContent("2 commits were made since then, the newest “Import servers”. That work stays as it is.");
    await user.click(within(dialog).getByRole("radio", { name: "Files only" }));
    expect(dialog).toHaveTextContent("your next commit could undo it");
    await user.click(within(dialog).getByRole("radio", { name: "Conversation only" }));
    expect(dialog).toHaveTextContent("This turn and the 2 turns after it will be removed");
    await user.click(within(dialog).getByRole("button", { name: "Rewind" }));
    await waitFor(() => expect(spy.mock.calls.map((c) => c[0])).toContain("threads.rewind"));
    expect(spy.mock.calls.map((c) => c[0])).not.toContain("checkpoints.restore");
  });
});

describe("States", () => {
  it("shows a skeleton while loading and an empty state for a new thread", async () => {
    const thread = await env.engine.call("threads.create", { project_id: "p-acme-web", provider_id: null, model: null, effort: null, mode: null, access: null, workspace: null, title: null });
    show(thread.id);
    expect(screen.getByRole("status", { name: "Loading the thread" })).toBeInTheDocument();
    expect(await screen.findByText("What should we work on?")).toBeInTheDocument();
  });
});
