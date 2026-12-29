import { describe, expect, it } from "vitest";
import { EVENT_NAMES, METHOD_NAMES, type EventName, type Item, type Thread } from "@/protocol";
import type { EventData } from "../types";
import { HELD_THREAD_ID, LONG_THREAD_ID, LONG_THREAD_TURNS, MockEngine, PROJECT_IDS, RUNNING_THREAD_ID, SHOWCASE_THREAD_ID } from "./index";

type Recorded = { event: EventName; data: unknown };

async function open(options: ConstructorParameters<typeof MockEngine>[0] = {}) {
  const engine = new MockEngine({ speed: "instant", ...options });
  const events: Recorded[] = [];
  for (const name of EVENT_NAMES) engine.on(name, (data) => events.push({ event: name, data }));
  engine.connect();
  await waitFor(() => engine.state.status === "open");
  return { engine, events };
}

async function waitFor(check: () => boolean, ms = 3000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}

function of<E extends EventName>(events: Recorded[], event: E, threadId?: string): EventData<E>[] {
  return events
    .filter((e) => e.event === event)
    .map((e) => e.data as EventData<E>)
    .filter((d) => {
      if (!threadId) return true;
      const x = d as { thread_id?: string; id?: string };
      return (x.thread_id ?? x.id) === threadId;
    });
}

async function newThread(engine: MockEngine, access: Thread["access"] = "full_access", mode: Thread["mode"] = "build"): Promise<Thread> {
  return engine.call("threads.create", { project_id: PROJECT_IDS.acme, title: "Test", access, mode, provider_id: null, model: null, effort: null, workspace: null });
}

function lastTurnStatus(events: Recorded[], threadId: string): string | undefined {
  return of(events, "thread.turn", threadId).at(-1)?.turn.status;
}

describe("MockEngine", () => {
  it("answers every method of the protocol", async () => {
    const { engine } = await open();
    const names = new Set(engine.methodNames);
    for (const m of METHOD_NAMES) expect(names.has(m), m).toBe(true);
  });

  it("says no more of a chat that was deleted while its agent worked", async () => {
    const { engine, events } = await open();
    await waitFor(() => of(events, "thread.turn", RUNNING_THREAD_ID).length > 0);
    await engine.call("threads.delete", { thread_id: RUNNING_THREAD_ID, remove_worktree: false, force: false });
    await new Promise((r) => setTimeout(r, 30));
    const last = events.filter((e) => e.event.startsWith("thread.") && JSON.stringify(e.data).includes(RUNNING_THREAD_ID)).at(-1);
    expect(last?.event).toBe("thread.deleted");
  });

  it("seeds projects, chats, and a showcase with every kind of item", async () => {
    const { engine } = await open();
    const { projects } = await engine.call("projects.list", {});
    expect(projects).toHaveLength(3);
    const { threads } = await engine.call("threads.list", { project_id: null, include_archived: true });
    expect(threads.length).toBeGreaterThanOrEqual(12);
    for (const t of threads) await engine.call("threads.get", { thread_id: t.id });
    const show = await engine.call("threads.get", { thread_id: SHOWCASE_THREAD_ID });
    const kinds = new Set(show.items.map((i) => i.kind.type));
    for (const k of ["user_message", "assistant_message", "reasoning", "command", "file_change", "file_read", "search", "web", "tool", "todos", "plan", "sub_agent", "approval", "question", "error", "notice"]) {
      expect(kinds.has(k as Item["kind"]["type"]), k).toBe(true);
    }
    const seqs = show.items.map((i) => i.seq);
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);
    const cps = await engine.call("checkpoints.list", { thread_id: SHOWCASE_THREAD_ID });
    const ids = new Set(cps.checkpoints.map((c) => c.id));
    for (const t of show.turns) if (t.checkpoint_before) expect(ids.has(t.checkpoint_before)).toBe(true);
  });

  it("streams a turn: running, user message, deltas, completed items in order, idle", async () => {
    const { engine, events } = await open();
    const thread = await newThread(engine);
    const res = await engine.call("turns.start", { thread_id: thread.id, input: [{ type: "text", text: "Tidy the table" }], model: null, effort: null, mode: null });
    expect(res.queued).toBe(false);
    await waitFor(() => lastTurnStatus(events, thread.id) === "completed");
    const turns = of(events, "thread.turn", thread.id);
    expect(turns[0]?.turn.status).toBe("running");
    const items = of(events, "thread.item", thread.id).map((e) => e.item);
    expect(items[0]?.kind.type).toBe("user_message");
    expect(of(events, "thread.item_delta", thread.id).length).toBeGreaterThan(0);
    const final = new Map<string, Item>();
    for (const i of items) final.set(i.id, i);
    const done = [...final.values()];
    expect(done.every((i) => i.status === "completed")).toBe(true);
    const seqs = done.map((i) => i.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(of(events, "thread.updated", thread.id).at(-1)?.status).toBe("idle");
    const got = await engine.call("threads.get", { thread_id: thread.id });
    const msg = got.items.find((i) => i.kind.type === "assistant_message");
    expect(msg && msg.kind.type === "assistant_message" && msg.kind.text.length > 0).toBe(true);
    const status = await engine.call("git.status", { workspace: { kind: "thread", thread_id: thread.id } });
    expect(status.files.some((f) => f.path === "docs/agent-notes.md")).toBe(true);
  });

  it("asks in a supervised chat and goes on after approval", async () => {
    const { engine, events } = await open();
    const thread = await newThread(engine, "supervised");
    await engine.call("turns.start", { thread_id: thread.id, input: [{ type: "text", text: "Do it" }], model: null, effort: null, mode: null });
    await waitFor(() => of(events, "thread.updated", thread.id).some((t) => t.status === "needs_you"));
    const approval = of(events, "thread.item", thread.id).map((e) => e.item).find((i) => i.kind.type === "approval");
    if (!approval || approval.kind.type !== "approval") throw new Error("no approval");
    await engine.call("turns.approve", { thread_id: thread.id, request_id: approval.kind.request_id, decision: { type: "approve_for_thread" } });
    await waitFor(() => lastTurnStatus(events, thread.id) === "completed");
    const decided = of(events, "thread.item", thread.id).map((e) => e.item).filter((i) => i.id === approval.id).at(-1);
    expect(decided?.kind.type === "approval" && decided.kind.decision?.type).toBe("approve_for_thread");
  });

  it("interrupts: the turn ends interrupted and open items are cancelled", async () => {
    const { engine, events } = await open();
    const thread = await newThread(engine, "supervised");
    await engine.call("turns.start", { thread_id: thread.id, input: [{ type: "text", text: "Do it" }], model: null, effort: null, mode: null });
    await waitFor(() => of(events, "thread.updated", thread.id).some((t) => t.status === "needs_you"));
    await engine.call("turns.interrupt", { thread_id: thread.id });
    await waitFor(() => lastTurnStatus(events, thread.id) === "interrupted");
    const got = await engine.call("threads.get", { thread_id: thread.id });
    expect(got.items.some((i) => i.status === "in_progress")).toBe(false);
    expect(got.items.some((i) => i.kind.type === "approval" && i.status === "cancelled")).toBe(true);
    expect(got.thread.status).toBe("idle");
  });

  it("queues a message sent while a turn runs", async () => {
    const { engine, events } = await open();
    const thread = await newThread(engine, "supervised");
    await engine.call("turns.start", { thread_id: thread.id, input: [{ type: "text", text: "First" }], model: null, effort: null, mode: null });
    const second = await engine.call("turns.start", { thread_id: thread.id, input: [{ type: "text", text: "Second" }], model: null, effort: null, mode: null });
    expect(second.queued).toBe(true);
    await waitFor(() => of(events, "thread.updated", thread.id).some((t) => t.status === "needs_you"));
    await engine.call("turns.interrupt", { thread_id: thread.id });
    await waitFor(() => of(events, "thread.turn", thread.id).some((e) => e.turn.id === second.turn_id));
  });

  it("waits for answers to a question", async () => {
    const { engine, events } = await open();
    const thread = await newThread(engine);
    await engine.call("turns.start", { thread_id: thread.id, input: [{ type: "text", text: "Please ask me first" }], model: null, effort: null, mode: null });
    await waitFor(() => of(events, "thread.item", thread.id).some((e) => e.item.kind.type === "question"));
    const q = of(events, "thread.item", thread.id).map((e) => e.item).find((i) => i.kind.type === "question");
    if (!q || q.kind.type !== "question") throw new Error("no question");
    await engine.call("turns.answer", { thread_id: thread.id, request_id: q.kind.request_id, answers: [{ question_id: "approach", values: ["Smallest change"] }] });
    await waitFor(() => lastTurnStatus(events, thread.id) === "completed");
  });

  it("fails a turn on request", async () => {
    const { engine, events } = await open();
    const thread = await newThread(engine);
    await engine.call("turns.start", { thread_id: thread.id, input: [{ type: "text", text: "make it fail" }], model: null, effort: null, mode: null });
    await waitFor(() => lastTurnStatus(events, thread.id) === "failed");
    expect(of(events, "thread.updated", thread.id).at(-1)?.status).toBe("failed");
  });

  it("refuses a turn for a provider that is signed out", async () => {
    const { engine } = await open();
    await expect(
      engine.call("turns.start", { thread_id: "t-codex-login", input: [{ type: "text", text: "hi" }], model: null, effort: null, mode: null }),
    ).rejects.toMatchObject({ code: "provider_unavailable" });
  });

  it("answers a seeded open approval and finishes the turn once all are answered", async () => {
    const { engine, events } = await open();
    await engine.call("turns.approve", { thread_id: "t-dark-mode", request_id: "req-dark-cmd", decision: { type: "deny", message: "No" } });
    await waitFor(() => lastTurnStatus(events, "t-dark-mode") === "completed");
    await expect(engine.call("turns.approve", { thread_id: "t-dark-mode", request_id: "req-dark-cmd", decision: { type: "approve" } })).rejects.toMatchObject({ code: "conflict" });
  });

  it("merges settings patches; null puts a field back to its default", async () => {
    const { engine, events } = await open();
    let s = await engine.call("settings.update", { patch: { theme: "dark", ui: { sidebar: 280, right: { open: true } } } });
    expect(s.theme).toBe("dark");
    s = await engine.call("settings.update", { patch: { theme: null, ui: { right: { open: null } } } });
    expect(s.theme).toBe("system");
    expect(s.ui).toEqual({ sidebar: 280, right: {} });
    await waitFor(() => of(events, "settings.changed").length === 2);
  });

  it("stages and commits", async () => {
    const { engine } = await open();
    const ws = { kind: "project" as const, project_id: PROJECT_IDS.acme };
    let st = await engine.call("git.status", { workspace: ws });
    expect(st.files.find((f) => f.path === "src/lib/pagination.ts")?.untracked).toBe(true);
    st = await engine.call("git.stage", { workspace: ws, paths: ["src/lib/pagination.ts"] });
    expect(st.files.find((f) => f.path === "src/lib/pagination.ts")?.staged).toBe("added");
    const staged = await engine.call("git.diff", { workspace: ws, against: { kind: "staged" }, path: null, summary_only: false });
    expect(staged.files.some((f) => f.patch?.includes("+export function paginate"))).toBe(true);
    await engine.call("git.commit", { workspace: ws, message: "Add pagination", all: false });
    st = await engine.call("git.status", { workspace: ws });
    expect(st.files.some((f) => f.path === "src/lib/pagination.ts")).toBe(false);
    expect(st.files.some((f) => f.path === "src/components/InvoiceTable.tsx")).toBe(true);
    await expect(engine.call("git.discard", { workspace: ws, paths: [] })).rejects.toMatchObject({ code: "invalid" });
    await expect(engine.call("git.status", { workspace: { kind: "project", project_id: PROJECT_IDS.notes } })).resolves.toMatchObject({ is_repo: false });
  });

  it("finds files loosely and reads them", async () => {
    const { engine } = await open();
    const ws = { kind: "project" as const, project_id: PROJECT_IDS.acme };
    const { entries } = await engine.call("files.search", { workspace: ws, query: "invtab", limit: 5, include_dirs: false });
    expect(entries[0]?.path).toBe("src/components/InvoiceTable.tsx");
    const top = await engine.call("files.list", { workspace: ws, path: "" });
    expect(top.entries[0]?.is_dir).toBe(true);
    expect(top.entries.find((e) => e.name === "node_modules")?.ignored).toBe(true);
    const png = await engine.call("files.read", { workspace: ws, path: "public/logo.png" });
    expect(png.mime).toBe("image/png");
    await expect(engine.call("files.read", { workspace: ws, path: "../etc/passwd" })).rejects.toMatchObject({ code: "invalid" });
  });

  it("echoes in a terminal", async () => {
    const { engine, events } = await open();
    const term = await engine.call("terminal.open", { workspace: { kind: "project", project_id: PROJECT_IDS.acme }, cols: 80, rows: 24, title: null, command: null });
    await engine.call("terminal.write", { terminal_id: term.id, data: "echo hi\r" });
    await waitFor(() => of(events, "terminal.output").some((o) => o.data.includes("hi\r\n")));
    await engine.call("terminal.write", { terminal_id: term.id, data: "exit\r" });
    await waitFor(() => of(events, "terminal.exited").length === 1);
  });

  it("goes away and comes back", async () => {
    const { engine } = await open();
    const states: string[] = [];
    engine.onState((s) => states.push(s.status));
    engine.simulateDisconnect();
    await expect(engine.call("projects.list", {})).rejects.toMatchObject({ code: "disconnected" });
    engine.simulateReconnect();
    await waitFor(() => engine.state.status === "open");
    expect(states).toEqual(["closed", "connecting", "open"]);
  });

  it("queues behind a running turn, tells the list as thread.queued, takes one back", async () => {
    const { engine, events } = await open();
    const thread = await newThread(engine, "supervised");
    const text = (t: string) => [{ type: "text" as const, text: t }];
    await engine.call("turns.start", { thread_id: thread.id, input: text("First"), model: null, effort: null, mode: null });
    const a = await engine.call("turns.start", { thread_id: thread.id, input: text("Second"), model: null, effort: null, mode: null });
    const b = await engine.call("turns.start", { thread_id: thread.id, input: text("Third"), model: null, effort: null, mode: null });
    expect([a.queued, a.steered, b.queued]).toEqual([true, false, true]);
    let got = await engine.call("threads.get", { thread_id: thread.id });
    expect(got.queued?.map((q) => q.turn_id)).toEqual([a.turn_id, b.turn_id]);
    await engine.call("turns.cancel_queued", { thread_id: thread.id, turn_id: a.turn_id });
    await waitFor(() => of(events, "thread.queued", thread.id).at(-1)?.queued.length === 1);
    await expect(engine.call("turns.cancel_queued", { thread_id: thread.id, turn_id: a.turn_id })).rejects.toMatchObject({ code: "conflict" });
    // The next one starts once the running turn ends; the list empties.
    await waitFor(() => of(events, "thread.updated", thread.id).some((t) => t.status === "needs_you"));
    await engine.call("turns.interrupt", { thread_id: thread.id });
    await waitFor(() => of(events, "thread.turn", thread.id).some((e) => e.turn.id === b.turn_id));
    expect(of(events, "thread.queued", thread.id).at(-1)?.queued).toEqual([]);
    got = await engine.call("threads.get", { thread_id: thread.id });
    expect(got.turns.some((t) => t.id === a.turn_id)).toBe(false);
  });

  it("keeps a held message until it is sent", async () => {
    const { engine, events } = await open();
    const got = await engine.call("threads.get", { thread_id: HELD_THREAD_ID });
    const held = got.queued?.[0];
    expect(held?.held).toBe(true);
    if (!held) throw new Error("no held message");
    const res = await engine.call("turns.send_queued", { thread_id: HELD_THREAD_ID, turn_id: held.turn_id });
    expect(res).toMatchObject({ turn_id: held.turn_id, queued: false, steered: false });
    await waitFor(() => of(events, "thread.turn", HELD_THREAD_ID).some((e) => e.turn.id === held.turn_id));
    await expect(engine.call("turns.send_queued", { thread_id: HELD_THREAD_ID, turn_id: held.turn_id })).rejects.toMatchObject({ code: "conflict" });
  });

  it("steers into the running turn where the agent can take it; the demo agent queues instead", async () => {
    const { engine, events } = await open();
    const claude = await newThread(engine, "supervised");
    const first = await engine.call("turns.start", { thread_id: claude.id, input: [{ type: "text", text: "Go" }], model: null, effort: null, mode: null });
    const steered = await engine.call("turns.start", { thread_id: claude.id, input: [{ type: "text", text: "Also this" }], model: null, effort: null, mode: null, steer: true });
    expect(steered).toEqual({ turn_id: first.turn_id, queued: false, steered: true });
    await waitFor(() => of(events, "thread.item", claude.id).filter((e) => e.item.kind.type === "user_message" && e.item.turn_id === first.turn_id).length === 2);

    const demo = await engine.call("threads.create", { project_id: PROJECT_IDS.acme, title: null, access: "supervised", mode: null, provider_id: "fake", model: null, effort: null, workspace: null });
    await engine.call("turns.start", { thread_id: demo.id, input: [{ type: "text", text: "Go" }], model: null, effort: null, mode: null });
    const queued = await engine.call("turns.start", { thread_id: demo.id, input: [{ type: "text", text: "Also this" }], model: null, effort: null, mode: null, steer: true });
    expect(queued).toMatchObject({ queued: true, steered: false });
    // Named from its first message, like the engine.
    expect((await engine.call("threads.get", { thread_id: demo.id })).thread.title).toBe("Go");
  });

  it("rewinds the conversation: a notice, the chat reset, and refuses while a turn runs", async () => {
    const { engine, events } = await open();
    const thread = await newThread(engine);
    const text = (t: string) => [{ type: "text" as const, text: t }];
    await engine.call("turns.start", { thread_id: thread.id, input: text("One"), model: null, effort: null, mode: null });
    await waitFor(() => lastTurnStatus(events, thread.id) === "completed");
    const second = await engine.call("turns.start", { thread_id: thread.id, input: text("Two"), model: null, effort: null, mode: null });
    await expect(
      engine.call("checkpoints.restore", { thread_id: thread.id, checkpoint_id: "nope", paths: null, rewind_conversation: true }),
    ).rejects.toMatchObject({ code: "not_found" });
    await waitFor(() => of(events, "thread.turn", thread.id).some((e) => e.turn.id === second.turn_id && e.turn.status === "completed"));
    const got = await engine.call("threads.get", { thread_id: thread.id });
    const before = got.turns.find((t) => t.id === second.turn_id)?.checkpoint_before;
    if (!before) throw new Error("no saved point");
    await engine.call("checkpoints.restore", { thread_id: thread.id, checkpoint_id: before, paths: null, rewind_conversation: true });
    await waitFor(() => of(events, "thread.reset", thread.id).length === 1);
    const after = await engine.call("threads.get", { thread_id: thread.id });
    expect(after.turns).toHaveLength(1);
    expect(after.items.at(-1)?.kind.type).toBe("notice");
  });

  it("serves back only the pictures turns.attach kept for that chat", async () => {
    const { engine } = await open();
    const a = await newThread(engine);
    const b = await newThread(engine);
    const { path } = await engine.call("turns.attach", { thread_id: a.id, name: "shot.PNG", mime: "image/png", data_base64: "AAAA" });
    expect(await engine.call("turns.read_attachment", { thread_id: a.id, path })).toEqual({ data_base64: "AAAA", mime: "image/png" });
    await expect(engine.call("turns.read_attachment", { thread_id: b.id, path })).rejects.toMatchObject({ code: "not_found" });
    await expect(engine.call("turns.read_attachment", { thread_id: a.id, path: "/etc/passwd" })).rejects.toMatchObject({ code: "not_found" });
  });

  it("clears a chat's model and effort", async () => {
    const { engine } = await open();
    const thread = await newThread(engine);
    const t = await engine.call("threads.update", { thread_id: thread.id, effort: "low", clear: ["model", "effort"] });
    expect([t.model, t.effort]).toEqual([null, null]);
  });

  it("speaks the engine's error codes", async () => {
    const { engine } = await open();
    const notes = { kind: "project" as const, project_id: PROJECT_IDS.notes };
    const acme = { kind: "project" as const, project_id: PROJECT_IDS.acme };
    await expect(engine.call("git.branches", { workspace: notes })).rejects.toMatchObject({ code: "git_not_a_repo" });
    await expect(engine.call("files.open", { workspace: acme, path: "README.md", line: null, with: "editor", editor: null })).rejects.toMatchObject({
      code: "invalid",
      message: "No editor is chosen yet. Pick one in Settings.",
    });
    await engine.call("git.stage", { workspace: acme, paths: [] });
    await expect(engine.call("git.commit", { workspace: acme, message: "Skip the hook", all: false })).rejects.toMatchObject({ code: "git_commit_failed" });
    await expect(engine.call("turns.start", { thread_id: SHOWCASE_THREAD_ID, input: [{ type: "text", text: "  " }], model: null, effort: null, mode: null })).rejects.toMatchObject({
      message: "The message is empty.",
    });
  });

  it("seeds a merge in progress, an svg, an oversized file and a very long chat", async () => {
    const { engine } = await open();
    const billing = await engine.call("git.status", { workspace: { kind: "project", project_id: PROJECT_IDS.billing } });
    expect(billing.busy).toBe("merge");
    expect(billing.files.some((f) => f.conflicted)).toBe(true);
    const acme = { kind: "project" as const, project_id: PROJECT_IDS.acme };
    const svg = await engine.call("files.read", { workspace: acme, path: "public/logo.svg" });
    expect(svg).toMatchObject({ mime: "image/svg+xml", binary: false });
    expect(svg.text).toContain("<svg");
    const big = await engine.call("files.read", { workspace: acme, path: "public/requests.log" });
    expect(big.truncated).toBe(true);
    const long = await engine.call("threads.get", { thread_id: LONG_THREAD_ID });
    expect(long.turns).toHaveLength(LONG_THREAD_TURNS);
    const { providers } = await engine.call("providers.list", {});
    expect(providers.find((p) => p.id === "fake")?.name).toBe("Fake agent");
    expect(providers.some((p) => p.auth.method === "api_key")).toBe(true);
  });
  it("starts empty when asked", async () => {
    const { engine } = await open({ seed: false });
    expect((await engine.call("projects.list", {})).projects).toEqual([]);
  });
});
