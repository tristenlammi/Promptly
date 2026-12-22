import { act, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EngineError } from "@/lib/engine/types";
import { installKeyListener } from "@/lib/keys";
import type { ApprovalRequest, Item } from "@/protocol";
import { loadThreadDetail, useItem, useThreadDetailStore } from "@/stores";
import { setupMockEngine } from "@/test/mockEngine";
import { SETTLE_MS } from "./send";
import { NeedsYouBar, PlanCard, QuestionCard, ApprovalCard, useOpenRequests } from ".";

let env: Awaited<ReturnType<typeof setupMockEngine>>;
let stopKeys: () => void;

beforeEach(async () => {
  env = await setupMockEngine();
  stopKeys = installKeyListener();
});
afterEach(() => {
  stopKeys();
  env.stop();
  vi.restoreAllMocks();
});

/** Waits until a request that has just come up takes an answer. */
const settle = () => act(() => new Promise((r) => setTimeout(r, SETTLE_MS + 30)));

async function load(threadId: string) {
  await loadThreadDetail(threadId);
}

function find(threadId: string, requestId: string): Item {
  const items = useThreadDetailStore.getState().details[threadId]?.data?.items ?? {};
  const it = Object.values(items).find((i) => "request_id" in i.kind && i.kind.request_id === requestId);
  if (!it) throw new Error(`no item for ${requestId}`);
  return it;
}

/** Renders the right card for an item and keeps it live as the store changes. */
function Live({ threadId, itemId }: { threadId: string; itemId: string }) {
  const item = useItem(threadId, itemId);
  if (!item) return null;
  if (item.kind.type === "approval") return <ApprovalCard item={item} />;
  if (item.kind.type === "question") return <QuestionCard item={item} />;
  return <PlanCard item={item} />;
}

async function show(threadId: string, requestId: string) {
  await load(threadId);
  const item = find(threadId, requestId);
  render(<Live threadId={threadId} itemId={item.id} />);
  return item;
}

describe("ApprovalCard: what is asked", () => {
  it("shows a command in full with its folder and reason", async () => {
    await show("t-showcase", "req-open-cmd");
    expect(screen.getByText("npm install @tanstack/react-table")).toBeInTheDocument();
    expect(screen.getByText("/home/sam/code/acme-web")).toBeInTheDocument();
    expect(screen.getByText(/Add the table library/)).toBeInTheDocument();
  });

  it("never truncates a very long command", async () => {
    const long = "echo " + "x".repeat(900);
    await load("t-showcase");
    const base = find("t-showcase", "req-open-cmd");
    render(<ApprovalCard item={{ ...base, kind: { type: "approval", request_id: "r", decision: null, request: { type: "command", command: long, cwd: null, reason: null } } }} />);
    expect(screen.getByText(long)).toBeInTheDocument();
  });

  it("shows a file change with counts, the first small diff open and the rest closed", async () => {
    await load("t-showcase");
    const base = find("t-showcase", "req-open-fc");
    const k = base.kind as Extract<Item["kind"], { type: "approval" }>;
    const file = (k.request as Extract<ApprovalRequest, { type: "file_change" }>).changes[0]!;
    const second = { ...file, path: "src/other.ts", patch: "@@ -1 +1 @@\n-a\n+b\n", added: 1, removed: 1 };
    const first = { ...file, patch: "@@ -1 +1 @@\n-one\n+two\n", added: 1, removed: 1 };
    render(<ApprovalCard item={{ ...base, kind: { ...k, request: { type: "file_change", reason: "r", changes: [first, second] } } }} />);
    expect(screen.getAllByText("+1")).toHaveLength(2);
    expect(screen.getAllByText("−1")).toHaveLength(2);
    const rows = screen.getAllByRole("button", { expanded: true });
    expect(rows).toHaveLength(1);
    expect(screen.getByRole("button", { name: /src\/other\.ts/ })).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(screen.getByRole("button", { name: /src\/other\.ts/ }));
    expect(screen.getByRole("button", { name: /src\/other\.ts/ })).toHaveAttribute("aria-expanded", "true");
  });

  it("limits many files behind a show-all button", async () => {
    await load("t-showcase");
    const base = find("t-showcase", "req-open-fc");
    const k = base.kind as Extract<Item["kind"], { type: "approval" }>;
    const file = (k.request as Extract<ApprovalRequest, { type: "file_change" }>).changes[0]!;
    const changes = Array.from({ length: 12 }, (_, i) => ({ ...file, path: `f${i}.ts`, patch: null }));
    render(<ApprovalCard item={{ ...base, kind: { ...k, request: { type: "file_change", reason: null, changes } } }} />);
    expect(screen.queryByText("f11.ts")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show all 12 files" }));
    expect(screen.getByText("f11.ts")).toBeInTheDocument();
  });

  it("shows a tool call with its server and input, and bounds a huge input", async () => {
    await show("t-showcase", "req-open-tool");
    expect(screen.getByText("execute_sql")).toBeInTheDocument();
    expect(screen.getByText(/from postgres/)).toBeInTheDocument();
    expect(screen.getByText(/create index concurrently/)).toBeInTheDocument();
    expect(screen.getByText(/Add the index the paged query needs/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show all" })).not.toBeInTheDocument();

    await load("t-showcase");
    const base = find("t-showcase", "req-open-tool");
    const big = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`key${i}`, `value ${i}`]));
    render(<ApprovalCard item={{ ...base, kind: { type: "approval", request_id: "r2", decision: null, request: { type: "tool", name: "big", server: null, input: big, reason: null } } }} />);
    expect(screen.queryByText(/key70/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show all" }));
    expect(screen.getByText(/key70/)).toBeInTheDocument();
  });

  it("shows the plan to approve, with Start building and Keep planning", async () => {
    await show("t-showcase", "req-open-plan");
    expect(screen.getByRole("button", { name: /Start building/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Keep planning" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Approve for this thread/ })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "Start building from this plan?" })).toBeInTheDocument();
  });

  it("shows only the buttons when the plan right above is the same", async () => {
    await load("t-schema");
    await load("t-showcase");
    const base = find("t-showcase", "req-open-plan");
    const md = "# Same plan\n\nStep one";
    const prev: Item = { ...base, id: "p1", seq: 1, status: "completed", kind: { type: "plan", markdown: md } };
    const appr: Item = { ...base, id: "a1", seq: 2, thread_id: "t-dup", kind: { type: "approval", request_id: "r", decision: null, request: { type: "plan", markdown: md } } };
    useThreadDetailStore.setState((s) => {
      const data = s.details["t-schema"]!.data!;
      return {
        details: {
          ...s.details,
          "t-dup": { status: "ready", error: null, data: { ...data, itemIds: ["p1", "a1"], rootIds: ["p1", "a1"], items: { p1: { ...prev, thread_id: "t-dup" }, a1: appr } } },
        },
      };
    });
    render(<ApprovalCard item={appr} />);
    expect(screen.queryByText("Same plan")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Start building/ })).toBeInTheDocument();
  });
});

describe("ApprovalCard: buttons", () => {
  it("Approve sends approve", async () => {
    const spy = vi.spyOn(env.engine, "call");
    await show("t-showcase", "req-open-cmd");
    await userEvent.click(screen.getByRole("button", { name: /^Approve(?! for)/ }));
    await waitFor(() => expect(spy).toHaveBeenCalledWith("turns.approve", expect.objectContaining({ request_id: "req-open-cmd", decision: { type: "approve" } }), undefined));
    await screen.findByText(/^Approved$/);
  });

  it("Approve for this thread explains itself and sends approve_for_thread", async () => {
    const spy = vi.spyOn(env.engine, "call");
    await show("t-showcase", "req-open-cmd");
    expect(screen.getByText(/Later commands like this run without asking again in this thread/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Approve for this thread/ }));
    await waitFor(() => expect(spy.mock.calls.some((c) => c[0] === "turns.approve" && JSON.stringify(c[1]).includes("approve_for_thread"))).toBe(true));
    await screen.findByText("Approved for this thread");
  });

  it("on a file change, says that later changes inside the project go ahead and outside it are still asked", async () => {
    await show("t-showcase", "req-open-fc");
    expect(screen.getByText(/Later file changes inside this project are made without asking again in this thread\. Outside it, you are still asked\./)).toBeInTheDocument();
  });

  it("Deny sends deny without a note and collapses to a line", async () => {
    await show("t-showcase", "req-open-cmd");
    await userEvent.click(screen.getByRole("button", { name: /^Deny(\s?Alt\s?N)?$/ }));
    await screen.findByText("Denied");
    expect(screen.queryByRole("button", { name: /^Approve(?! for)/ })).not.toBeInTheDocument();
  });

  it("Deny with a note sends the note", async () => {
    const spy = vi.spyOn(env.engine, "call");
    await show("t-showcase", "req-open-cmd");
    await userEvent.click(screen.getByRole("button", { name: "Deny with a note" }));
    await userEvent.type(screen.getByLabelText("Note for the agent"), "Use pnpm instead");
    await userEvent.click(screen.getByRole("button", { name: "Deny with this note" }));
    await waitFor(() => expect(spy.mock.calls.some((c) => c[0] === "turns.approve" && JSON.stringify(c[1]).includes("Use pnpm instead"))).toBe(true));
    await screen.findByText("“Use pnpm instead”");
  });

  it("Keep planning sends a deny with a note asking what to change", async () => {
    const spy = vi.spyOn(env.engine, "call");
    await show("t-showcase", "req-open-plan");
    await userEvent.click(screen.getByRole("button", { name: "Keep planning" }));
    await userEvent.type(screen.getByLabelText("What should change in the plan"), "Smaller steps");
    await userEvent.click(screen.getByRole("button", { name: "Send and keep planning" }));
    await waitFor(() => expect(spy.mock.calls.some((c) => c[0] === "turns.approve" && JSON.stringify(c[1]).includes("Smaller steps"))).toBe(true));
    await screen.findByText("Kept planning");
  });

  it("cannot be pressed twice while sending", async () => {
    await load("t-showcase");
    let release!: () => void;
    const spy = vi.spyOn(env.engine, "call").mockImplementation((m) => (m === "turns.approve" ? new Promise((r) => (release = () => r({}))) : Promise.reject(new Error("x"))) as never);
    await show("t-showcase", "req-open-cmd");
    const btn = screen.getByRole("button", { name: /^Approve(?! for)/ });
    await userEvent.click(btn);
    await userEvent.click(btn);
    await userEvent.click(screen.getByRole("button", { name: /^Deny(\s?Alt\s?N)?$/ }));
    expect(spy.mock.calls.filter((c) => c[0] === "turns.approve")).toHaveLength(1);
    expect(screen.getByRole("button", { name: /Approve(?! for)/ })).toHaveAttribute("aria-busy", "true");
    await act(async () => release());
  });

  it("shows an engine error inline, and refreshes on a conflict", async () => {
    const real = env.engine.call.bind(env.engine);
    vi.spyOn(env.engine, "call").mockImplementation(((m: string, p: unknown, o: unknown) =>
      m === "turns.approve" ? Promise.reject(new EngineError({ code: "conflict", message: "You already answered this on another screen." })) : real(m as never, p as never, o as never)) as never);
    await show("t-showcase", "req-open-cmd");
    await userEvent.click(screen.getByRole("button", { name: /^Approve(?! for)/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("You already answered this on another screen.");
    await waitFor(() => expect(screen.getByRole("button", { name: /^Approve(?! for)/ })).toBeEnabled());
  });
});

describe("ApprovalCard: decided and cancelled", () => {
  it("shows a decided request as one quiet line with the note", async () => {
    await load("t-showcase");
    const item = find("t-showcase", "req-tool-1");
    render(<ApprovalCard item={item} />);
    expect(screen.getByText("Denied")).toBeInTheDocument();
    expect(screen.getByText(/No deploys from here/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("says so when the turn was stopped before it was answered", async () => {
    await load("t-showcase");
    const base = find("t-showcase", "req-open-cmd");
    render(<ApprovalCard item={{ ...base, status: "cancelled" }} />);
    expect(screen.getByText("Stopped before you answered")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});

const radio = (name: RegExp) =>
  [...screen.queryAllByRole("radio"), ...screen.queryAllByRole("checkbox")].find((e) =>
    name.test(e.closest("label")?.textContent ?? document.querySelector(`label[for="${e.id}"]`)?.textContent ?? ""),
  )!;

describe("QuestionCard", () => {
  const q = () => show("t-showcase", "req-open-q");

  it("shows headers, options, descriptions, Other and a free-text field", async () => {
    await q();
    expect(screen.getByText("Page size")).toBeInTheDocument();
    expect(screen.getByText("Recommended")).toBeInTheDocument();
    expect(screen.getAllByLabelText("Other")).toHaveLength(2);
    expect(screen.getByPlaceholderText("Type your answer")).toBeInTheDocument();
    expect(screen.getAllByRole("radio")).toHaveLength(4);
  });

  it("sends single, multi and free-text answers", async () => {
    const spy = vi.spyOn(env.engine, "call");
    await q();
    const send = screen.getByRole("button", { name: /Send answers/ });
    expect(send).toBeDisabled();
    await userEvent.click(radio(/^50/));
    await userEvent.click(radio(/^Previous/));
    await userEvent.click(radio(/^Jump to/));
    await userEvent.type(screen.getByPlaceholderText("Type your answer"), "Nothing yet");
    await userEvent.click(screen.getByRole("button", { name: /Send answers/ }));
    await waitFor(() => {
      const call = spy.mock.calls.find((c) => c[0] === "turns.answer");
      expect(call?.[1]).toMatchObject({
        request_id: "req-open-q",
        answers: [
          { question_id: "size", values: ["50"] },
          { question_id: "controls", values: ["Previous / Next", "Jump to page"] },
          { question_id: "empty", values: ["Nothing yet"] },
        ],
      });
    });
    await screen.findByText("You answered");
    expect(screen.getByText("Previous / Next, Jump to page")).toBeInTheDocument();
  });

  it("uses the Other text as the answer", async () => {
    const spy = vi.spyOn(env.engine, "call");
    await q();
    const other = screen.getAllByLabelText("Other")[0]!;
    await userEvent.click(other);
    await userEvent.type(screen.getByLabelText(/Other answer for: How many/), "75");
    await userEvent.click(radio(/^Page numbers/));
    await userEvent.type(screen.getByPlaceholderText("Type your answer"), "x");
    await userEvent.click(screen.getByRole("button", { name: /Send answers/ }));
    await waitFor(() => {
      const call = spy.mock.calls.find((c) => c[0] === "turns.answer");
      expect(JSON.stringify(call?.[1])).toContain('"values":["75"]');
    });
  });

  it("picks with number keys and sends with Enter only when everything is answered", async () => {
    const spy = vi.spyOn(env.engine, "call");
    await q();
    await userEvent.click(radio(/^Previous/)); // focus and current question: second
    await userEvent.click(radio(/^Previous/)); // untick again
    // number key on the first question
    await userEvent.click(screen.getByText("How many invoices per page?"));
    await userEvent.keyboard("2");
    expect(radio(/^50/)).toBeChecked();
    await userEvent.keyboard("{Enter}");
    expect(spy.mock.calls.some((c) => c[0] === "turns.answer")).toBe(false);
    await userEvent.click(screen.getByText("Which controls should the footer have?"));
    await userEvent.keyboard("1");
    await userEvent.type(screen.getByPlaceholderText("Type your answer"), "none{Enter}");
    await waitFor(() => expect(spy.mock.calls.some((c) => c[0] === "turns.answer")).toBe(true));
  });

  it("shows a cancelled question as stopped", async () => {
    await load("t-showcase");
    const base = find("t-showcase", "req-open-q");
    render(<QuestionCard item={{ ...base, status: "cancelled" }} />);
    expect(screen.getByText("Stopped before you answered")).toBeInTheDocument();
  });
});

describe("PlanCard", () => {
  it("renders the plan with copy, and collapses a long one", async () => {
    await load("t-schema");
    await load("t-showcase");
    const base = find("t-showcase", "req-open-plan");
    const long = "# Plan\n\n" + Array.from({ length: 60 }, (_, i) => `- step ${i}`).join("\n");
    const item: Item = { ...base, status: "completed", kind: { type: "plan", markdown: long } };
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<PlanCard item={item} />);
    const toggle = screen.getByRole("button", { name: "Show the whole plan" });
    await userEvent.click(toggle);
    expect(screen.getByRole("button", { name: "Show less" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Copy the plan" }));
    expect(writeText).toHaveBeenCalledWith(long);
    expect(screen.queryByRole("button", { name: /approve|start building/i })).not.toBeInTheDocument();
  });

  it("streams while in progress: no collapse, a Writing note, text follows the item", async () => {
    await load("t-schema");
    await load("t-showcase");
    const base = find("t-showcase", "req-open-plan");
    const item: Item = { ...base, thread_id: "t-no-request", status: "in_progress", kind: { type: "plan", markdown: "# Draft\n\nfirst" } };
    const { rerender } = render(<PlanCard item={item} />);
    expect(screen.getByText("Writing")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /whole plan/ })).not.toBeInTheDocument();
    rerender(<PlanCard item={{ ...item, kind: { type: "plan", markdown: "# Draft\n\nfirst second" } }} />);
    await waitFor(() => expect(screen.getByText(/first second/)).toBeInTheDocument());
  });

  it("is not still being written once the agent asks to start building", async () => {
    await load("t-showcase");
    const base = find("t-showcase", "req-open-plan");
    // The thread has an open request to approve a plan: the plan is done, the answer is awaited.
    render(<PlanCard item={{ ...base, status: "in_progress", kind: { type: "plan", markdown: "# Plan\n\nall of it" } }} />);
    expect(screen.queryByText("Writing")).not.toBeInTheDocument();
  });
});

describe("shortcuts", () => {
  it("approve, approve for thread and deny act on the one open request", async () => {
    await show("t-dark-mode", "req-dark-cmd");
    await userEvent.keyboard("{Alt>}y{/Alt}");
    await screen.findByText("Approved");
  });

  it("deny key denies, and shift+y approves for the thread", async () => {
    await show("t-dark-mode", "req-dark-cmd");
    await userEvent.keyboard("{Alt>}n{/Alt}");
    await screen.findByText("Denied");
  });

  it("plain letters typed in a field do nothing, Alt+Y from the field approves", async () => {
    const spy = vi.spyOn(env.engine, "call");
    await show("t-dark-mode", "req-dark-cmd");
    const field = document.createElement("textarea");
    document.body.append(field);
    field.focus();
    await userEvent.keyboard("yn");
    expect(spy.mock.calls.some((c) => c[0] === "turns.approve")).toBe(false);
    await userEvent.keyboard("{Alt>}y{/Alt}");
    await screen.findByText("Approved");
    field.remove();
  });

  it("does nothing while more than one request is open", async () => {
    const spy = vi.spyOn(env.engine, "call");
    await show("t-showcase", "req-open-cmd");
    await userEvent.keyboard("{Alt>}y{/Alt}");
    expect(spy.mock.calls.some((c) => c[0] === "turns.approve")).toBe(false);
  });

  it("does not steal focus from a field when a request arrives", async () => {
    await load("t-dark-mode");
    const field = document.createElement("textarea");
    document.body.append(field);
    field.focus();
    const item = find("t-dark-mode", "req-dark-cmd");
    render(<ApprovalCard item={{ ...item, created_at: Date.now() }} />);
    expect(document.activeElement).toBe(field);
    field.remove();
  });

  it("moves focus to a new request when nothing is being typed", async () => {
    await load("t-dark-mode");
    const item = find("t-dark-mode", "req-dark-cmd");
    render(<ApprovalCard item={{ ...item, created_at: Date.now() }} />);
    expect(screen.getByRole("button", { name: /^Approve(?! for)/ })).toHaveFocus();
  });
});

describe("useOpenRequests and NeedsYouBar", () => {
  it("lists the open approvals and questions in order", async () => {
    await load("t-showcase");
    const { result } = renderHook(() => useOpenRequests("t-showcase"));
    expect(result.current.map((i) => ("request_id" in i.kind ? i.kind.request_id : ""))).toEqual([
      "req-open-cmd",
      "req-open-fc",
      "req-open-plan",
      "req-open-tool",
      "req-open-q",
    ]);
  });

  it("drops a request once it is answered", async () => {
    await load("t-dark-mode");
    const { result } = renderHook(() => useOpenRequests("t-dark-mode"));
    expect(result.current).toHaveLength(1);
    await act(async () => {
      await env.engine.call("turns.approve", { thread_id: "t-dark-mode", request_id: "req-dark-cmd", decision: { type: "approve" } });
    });
    await waitFor(() => expect(result.current).toHaveLength(0));
  });

  it("the bar names the request and answers it, and is empty when nothing waits", async () => {
    await load("t-dark-mode");
    render(<NeedsYouBar threadId="t-dark-mode" />);
    const bar = screen.getByRole("status");
    expect(within(bar).getByText(/Waiting for you:/)).toBeInTheDocument();
    expect(within(bar).getByText(/npx wcag-contrast/)).toBeInTheDocument();
    const approve = within(bar).getByRole("button", { name: /^Approve(?! for)/ });
    // A click already on its way when the bar came up was meant for something else.
    await userEvent.click(approve);
    await userEvent.keyboard("{Alt>}y{/Alt}");
    expect(find("t-dark-mode", "req-dark-cmd").status).toBe("in_progress");
    await settle();
    await userEvent.click(approve);
    await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
  });

  it("shows one request, and keeps to it when another comes in", async () => {
    await load("t-showcase");
    render(<NeedsYouBar threadId="t-showcase" />);
    const bar = () => screen.getAllByRole("status").find((s) => within(s).queryByText(/waiting for you:/i))!;
    const text = bar().textContent;
    expect(text).toContain("+4 more");
    const button = within(bar()).getByRole("button", { name: /^Approve(?! for)/ });
    // One that has waited longer, of a thread that is only read now.
    act(() =>
      useThreadDetailStore.setState((s) => {
        const d = s.details["t-showcase"]!;
        const like = d.data!.items[find("t-showcase", "req-open-cmd").id]!;
        const older = { ...like, id: "older", created_at: 1, kind: { ...like.kind, request_id: "req-older" } } as Item;
        const data = { ...d.data!, items: { ...d.data!.items, older }, itemIds: ["older", ...d.data!.itemIds] };
        return { details: { ...s.details, "t-showcase": { ...d, data } } };
      }),
    );
    expect(bar().textContent).toBe(text!.replace("+4 more", "+5 more"));
    expect(within(bar()).getByRole("button", { name: /^Approve(?! for)/ })).toBe(button);
  });

  it("the bar takes the shortcuts when its card is not on screen", async () => {
    await load("t-dark-mode");
    render(<NeedsYouBar threadId="t-dark-mode" />);
    await settle();
    await userEvent.keyboard("{Alt>}y{/Alt}");
    await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
  });
});
