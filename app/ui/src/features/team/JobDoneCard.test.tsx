import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { badgeCount } from "@/app/desktop";
import { getLayout } from "@/app/layout";
import { TooltipProvider } from "@/components/ui";
import { NeedsYouBar, QuestionCard } from "@/features/approvals";
import { groupOf } from "@/features/overview/model";
import { usePreviewBus } from "@/features/preview/bus";
import { useReveal } from "@/features/timeline/reveal";
import { needsYou } from "@/lib/needsYou";
import { EngineError } from "@/lib/engine";
import { PROJECT_IDS } from "@/lib/engine/mock";
import { seedTeam, TEAM_MAIN_THREAD_ID } from "@/lib/engine/mock/seed/showcase";
import type { GitStatus, Item, ItemKind, MethodName } from "@/protocol";
import { loadProjects, loadThreadDetail, putGitStatus, useItem, useThreadsStore } from "@/stores";
import { loadThreads } from "@/stores/threads";
import { setupMockEngine } from "@/test/mockEngine";
import { JobDoneCard } from "./JobDoneCard";

let env: Awaited<ReturnType<typeof setupMockEngine>>;
let calls: { method: string; params: Record<string, unknown> }[];
let answers: Partial<Record<MethodName, () => unknown>>;
const workspace = { kind: "thread" as const, thread_id: TEAM_MAIN_THREAD_ID };

beforeEach(async () => {
  env = await setupMockEngine();
  seedTeam(env.engine.data, PROJECT_IDS.notes, Date.now());
  calls = [];
  answers = {};
  const original = env.engine.call.bind(env.engine);
  vi.spyOn(env.engine, "call").mockImplementation(((method: MethodName, params: never, options?: never) => {
    calls.push({ method, params: params as Record<string, unknown> });
    const own = answers[method];
    return own ? Promise.resolve().then(own) : original(method, params, options);
  }) as typeof env.engine.call);
});

afterEach(() => {
  env.stop();
  vi.restoreAllMocks();
  window.location.hash = "";
});

const record = () => env.engine.data.threads.get(TEAM_MAIN_THREAD_ID)!;

/** Puts an item at the end of the thread, as the engine keeps it. */
function add(id: string, kind: ItemKind, status: Item["status"] = "completed") {
  const last = record().items.at(-1)!;
  record().items.push({ ...last, id, seq: last.seq + 1, status, kind, created_at: Date.now() - 60_000, completed_at: status === "completed" ? Date.now() : null });
}

const done = (summary: string | null): ItemKind => ({
  type: "job_done",
  plan: null,
  summary,
  steps: [
    { title: "Collect the notes", helper: "researcher", run: "run-1", done: true },
    { title: "Draft the summary", helper: "writer", run: null, done: false },
  ],
  not_tried: ["Opening it on a phone"],
});
const question: ItemKind = {
  type: "question",
  request_id: "ask:1",
  questions: [{ id: "1", text: "Which licence?", header: null, options: [{ label: "MIT", description: null }, { label: "GPL", description: null }], multi_select: false }],
  answers: null,
};
const git = (patch: Partial<GitStatus>): GitStatus => ({ workspace, is_repo: true, branch: "main", head: "abc", upstream: "origin/main", ahead: 3, behind: 0, has_remote: true, files: [], ...patch });

function Shown({ id }: { id: string }) {
  const item = useItem(TEAM_MAIN_THREAD_ID, id);
  if (!item) return null;
  return item.kind.type === "question" ? <QuestionCard item={item} /> : <JobDoneCard item={item} />;
}

async function open(...ids: string[]) {
  await loadProjects();
  await loadThreads(PROJECT_IDS.notes, false);
  await loadThreadDetail(TEAM_MAIN_THREAD_ID);
  const user = userEvent.setup();
  render(
    <TooltipProvider>
      {ids.map((id) => (
        <Shown key={id} id={id} />
      ))}
      <NeedsYouBar threadId={TEAM_MAIN_THREAD_ID} />
    </TooltipProvider>,
  );
  return user;
}

describe("the end of a job", () => {
  it("says what was done and what nobody has tried, and starts the app from the chat's folder", async () => {
    add("done", done("You can read the week at a glance."));
    answers["running.start"] = () => ({ url: "http://localhost:4567" });
    const user = await open("done");
    expect(screen.getByText("You can read the week at a glance.")).toBeInTheDocument();
    expect(screen.getByText("Opening it on a phone")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "1 of 2 steps done" }));
    expect(screen.getByRole("link", { name: "researcher" })).toHaveAttribute("href", expect.stringContaining("run-1"));

    await user.click(screen.getByRole("button", { name: "Try it" }));
    await waitFor(() => expect(usePreviewBus.getState().open).toEqual({ threadId: TEAM_MAIN_THREAD_ID, url: "http://localhost:4567" }));
    expect(calls.find((c) => c.method === "running.start")?.params).toEqual({ project_id: PROJECT_IDS.notes, restart: false, thread_id: TEAM_MAIN_THREAD_ID });
    expect(getLayout()).toMatchObject({ rightOpen: true, rightTab: "preview" });
  });

  it("says why the app did not start, and opens a terminal for a command-line tool", async () => {
    add("done", done(null));
    answers["running.start"] = () => {
      throw new EngineError({ code: "invalid", message: "The app does not know yet how this project is started." });
    };
    const user = await open("done");
    expect(screen.getByText(/^Every step of the plan is finished/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try it" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("does not know yet");

    answers["running.start"] = () => ({ url: null, terminal: "node tool.js" });
    await user.click(screen.getByRole("button", { name: "Try it" }));
    await waitFor(() => expect(calls.find((c) => c.method === "terminal.open")?.params).toMatchObject({ workspace, command: "node tool.js" }));
  });

  it("pushes what is not pushed yet, and says so when there is nothing to push or nowhere to", async () => {
    add("done", done("Ready."));
    answers["git.status"] = () => git({});
    answers["git.push"] = () => {
      putGitStatus(git({ ahead: 0 }));
      return { branch: "main", remote: "origin", output: "" };
    };
    const user = await open("done");
    await user.click(await screen.findByRole("button", { name: "Push 3 commits" }));
    expect(await screen.findByText("Everything is pushed")).toBeInTheDocument();
    expect(calls.find((c) => c.method === "git.push")?.params).toEqual({ workspace });
    act(() => putGitStatus(git({ upstream: null, ahead: 0 })));
    expect(screen.getByRole("button", { name: "Publish main" })).toBeInTheDocument();
    act(() => putGitStatus(git({ has_remote: false, upstream: null })));
    expect(screen.queryByRole("button", { name: /Push|Publish/ })).toBeNull();
    expect(screen.getByText(/^Kept on this computer only/)).toBeInTheDocument();
  });

  it("offers its buttons only while it is the latest", async () => {
    add("done", done("First."));
    add("done-2", done("Second."));
    await open("done", "done-2");
    expect(screen.getAllByRole("button", { name: "Try it" })).toHaveLength(1);
  });
});

describe("a question that stays open", () => {
  it("marks its chat as needing the person, though nothing runs in it", async () => {
    const t = { ...record().thread, status: "idle" as const, unread: false };
    expect([needsYou(t), groupOf(t, null), badgeCount([t])]).toEqual([false, "idle", 0]);
    const asking = { ...t, waits_for: "question" as const };
    expect([needsYou(asking), groupOf(asking, null), badgeCount([asking])]).toEqual([true, "needs_you", 1]);
  });

  it("is asked above the message box and on the end card, brought into view, and left to the agent", async () => {
    record().thread.status = "idle";
    record().thread.waits_for = "question";
    add("q", question, "in_progress");
    add("done", done("Ready."));
    const user = await open("done");
    // Its card is far up and not drawn: both buttons ask the timeline for it.
    expect(screen.getByText("Which licence?")).toBeInTheDocument();
    expect(screen.getByText("A question is still open for you")).toBeInTheDocument();
    const n = useReveal.getState().n;
    for (const b of screen.getAllByRole("button", { name: "Answer" })) await user.click(b);
    expect(useReveal.getState()).toEqual({ threadId: TEAM_MAIN_THREAD_ID, itemId: "q", n: n + 2 });
  });

  it("can be left to the agent", async () => {
    record().thread.status = "idle";
    record().thread.waits_for = "question";
    add("q", question, "in_progress");
    const user = await open("q");
    await new Promise((r) => setTimeout(r, 450));
    await user.click(screen.getByRole("button", { name: "You decide" }));
    expect(await screen.findByText("No longer asked")).toBeInTheDocument();
    expect(calls.find((c) => c.method === "turns.answer")?.params).toEqual({ thread_id: TEAM_MAIN_THREAD_ID, request_id: "ask:1", answers: [] });
    await waitFor(() => expect(useThreadsStore.getState().byId[TEAM_MAIN_THREAD_ID]?.waits_for).toBeNull());
  });
});
