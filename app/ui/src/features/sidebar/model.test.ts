import { describe, expect, it } from "vitest";
import { defaultIssuesSetup } from "@/lib/engine/mock/projectSetup";
import type { Project, Thread } from "@/protocol";
import { buildRows as build, foldHelpers, helperTask, HELPERS_SHOWN, matchesFilters, NO_FILTERS, projectStanding, standingLine, threadOrder } from "./model";

function project(id: string, opened: number, mainThread: string | null = null): Project {
  return {
    setup: { main_thread: mainThread, orchestrator_effort: null, memory: null, usage: { preset: "balanced", helpers_at_once: 2, model_choice: "cheapest", slow_at_percent: 80 }, check_command: null,
    notify: "all", plans: "hands_off", helper_loads: { plugins: false, connectors: false, skills: false }, done: true, issues: defaultIssuesSetup() },
    id,
    name: id,
    path: `/code/${id}`,
    exists: true,
    is_git: true,
    created_at: 0,
    last_opened_at: opened,
    default_provider: null,
    default_model: null,
    scripts: [],
    setup_command: null,
    permission_rules: { allow: [], ask: [], deny: [] }, team: [], hooks: [],
  };
}

function thread(id: string, projectId: string, patch: Partial<Thread> = {}): Thread {
  return {
    id,
    project_id: projectId,
    title: `Title ${id}`,
    status: "idle",
    provider_id: "claude",
    model: null,
    effort: null,
    mode: "build",
    access: "auto_edit",
    workspace: { kind: "local", path: "/code", branch: null, base_branch: null },
    created_at: 0,
    updated_at: 0,
    archived: false,
    unread: false,
    usage: null,
    preview: null,
    ...patch,
  };
}

/** Most of these are about what nests under an open project: every project is open unless `open` says otherwise. */
const buildRows = (input: Omit<Parameters<typeof build>[0], "open"> & { open?: Record<string, boolean> }) =>
  build({ open: Object.fromEntries(input.projects.map((p) => [p.id, true])), ...input });

const keys = (rows: ReturnType<typeof buildRows>) => rows.map((r) => r.key);

describe("buildRows", () => {
  const projects = [project("old", 1), project("recent", 9)];
  const threads = [
    thread("a", "old", { updated_at: 5 }),
    thread("b", "old", { updated_at: 8 }),
    thread("c", "recent", { updated_at: 2, status: "needs_you" }),
    thread("d", "recent", { updated_at: 3, archived: true }),
  ];

  it("orders projects by last opened and threads by last update, hiding archived ones", () => {
    const rows = buildRows({ projects, threads, filters: NO_FILTERS });
    expect(keys(rows)).toEqual(["p:recent", "t:c", "p:old", "t:b", "t:a"]);
  });

  it("is one row per project until one is opened up", () => {
    expect(keys(build({ projects, threads, filters: NO_FILTERS, open: {} }))).toEqual(["p:recent", "p:old"]);
    expect(keys(build({ projects, threads, filters: NO_FILTERS, open: { recent: true } }))).toEqual(["p:recent", "t:c", "p:old"]);
  });

  it("shows only archived threads when asked, and expands everything while a filter is on", () => {
    const rows = buildRows({ projects, threads, filters: { ...NO_FILTERS, archived: true }, open: {} });
    expect(keys(rows)).toEqual(["p:recent", "t:d"]);
  });

  it("filters by title, case-insensitively", () => {
    const rows = buildRows({ projects, threads, filters: { ...NO_FILTERS, query: "TITLE B" } });
    expect(keys(rows)).toEqual(["p:old", "t:b"]);
  });

  it("lists the threads in the order shown, without repeats", () => {
    const rows = buildRows({ projects, threads, filters: NO_FILTERS });
    expect(threadOrder(rows).map((t) => t.id)).toEqual(["c", "b", "a"]);
  });

  it("lists a project without chats as its row alone, with nothing nested", () => {
    const rows = buildRows({ projects: [project("x", 1)], threads: [], filters: NO_FILTERS });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "project", main: null, count: 0 });
  });
});

const helper = (id: string, of: string, patch: Partial<Thread> = {}) =>
  thread(id, "p", { title: `reader: Task ${id}`, helper: { of, name: "reader", task: `Task ${id}`, review: "none", in_review: false }, ...patch });

describe("the project row as Main, and what nests under it", () => {
  it("makes the project's row its Main chat: Main is no row of its own, the other threads nest under the project", () => {
    const rows = buildRows({
      projects: [project("p", 1, "main")],
      threads: [thread("main", "p", { title: "Main", updated_at: 1 }), thread("a", "p", { updated_at: 9 })],
      filters: NO_FILTERS,
    });
    expect(keys(rows)).toEqual(["p:p", "t:a"]);
    expect(rows[0]).toMatchObject({ kind: "project", main: { id: "main" }, count: 1, expanded: true });
  });

  it("copes with a project that has no setup, and with a Main thread that is gone", () => {
    const bare = { ...project("p", 1), setup: undefined } as unknown as Project;
    const noSetup = buildRows({ projects: [bare], threads: [thread("a", "p")], filters: NO_FILTERS });
    expect(keys(noSetup)).toEqual(["p:p", "t:a"]);
    expect(noSetup[0]).toMatchObject({ main: null });
    const gone = buildRows({ projects: [project("p", 1, "gone")], threads: [thread("a", "p")], filters: NO_FILTERS });
    expect(keys(gone)).toEqual(["p:p", "t:a"]);
    expect(gone[0]).toMatchObject({ main: null });
  });

  it("nests Main's helpers first (newest first), then the other threads, each with its own helpers a level deeper", () => {
    const rows = buildRows({
      projects: [project("p", 1, "main")],
      threads: [
        thread("main", "p", { title: "Main", updated_at: 5 }),
        helper("h1", "main", { updated_at: 3, status: "running" }),
        helper("h2", "main", { updated_at: 7 }),
        thread("other", "p", { updated_at: 4 }),
        thread("newer", "p", { updated_at: 99 }),
        helper("oh", "other", { updated_at: 50 }),
      ],
      filters: NO_FILTERS,
    });
    expect(keys(rows)).toEqual(["p:p", "h:h2", "h:h1", "t:newer", "t:other", "h:oh"]);
    expect(rows.find((r) => r.kind === "project")).toMatchObject({ count: 5 });
    expect(rows[1]).toMatchObject({ kind: "helper", depth: 1, parentKey: "p:p" });
    expect(rows[5]).toMatchObject({ kind: "helper", depth: 2, parentKey: "t:other" });
    // Next/previous walks Main (the project's row) first, then what is nested.
    expect(threadOrder(rows).map((t) => t.id)).toEqual(["main", "h2", "h1", "newer", "other", "oh"]);
  });

  it("folds archived helpers, and idle ones past the newest five, into one row that opens in place", () => {
    const helpers = [
      ...Array.from({ length: HELPERS_SHOWN + 2 }, (_, i) => helper(`i${i}`, "main", { updated_at: 100 - i })),
      helper("busy", "main", { updated_at: 1, status: "running" }),
      helper("gone", "main", { updated_at: 99.5, archived: true }),
    ];
    const input = { projects: [project("p", 1, "main")], threads: [thread("main", "p"), ...helpers], filters: NO_FILTERS };
    const closed = buildRows(input);
    // "gone" is second newest, so it takes one of the five places and four idle ones show.
    expect(keys(closed)).toEqual(["p:p", "h:i0", "h:i1", "h:i2", "h:i3", "h:busy", "x:main"]);
    expect(closed.at(-1)).toMatchObject({ kind: "earlier", count: 4, expanded: false, parentKey: "p:p" });
    const open = buildRows({ ...input, earlierOpen: { main: true } });
    expect(keys(open).slice(-5)).toEqual(["x:main", "h:gone", "h:i4", "h:i5", "h:i6"]);
    expect(open.find((r) => r.kind === "earlier")).toMatchObject({ expanded: true });
  });

  it("shows no fold for five helpers or fewer", () => {
    const { shown, earlier } = foldHelpers(Array.from({ length: HELPERS_SHOWN }, (_, i) => helper(`i${i}`, "main", { updated_at: i })));
    expect(shown).toHaveLength(HELPERS_SHOWN);
    expect(earlier).toHaveLength(0);
  });

  it("keeps a project in a filtered list when Main, a nested thread or a helper is the match, open or not", () => {
    const threads = [thread("main", "p"), helper("h", "main", { status: "running" }), helper("idle", "main"), thread("other", "p")];
    const running = { ...NO_FILTERS, running: true };
    expect(keys(buildRows({ projects: [project("p", 1, "main")], threads, filters: running, open: {} }))).toEqual(["p:p", "h:h"]);
    // Main itself is the match: the row alone.
    const mainRuns = [thread("main", "p", { status: "running" }), thread("other", "p")];
    expect(keys(buildRows({ projects: [project("p", 1, "main")], threads: mainRuns, filters: running }))).toEqual(["p:p"]);
    // Nothing matches: the project is left out.
    expect(buildRows({ projects: [project("p", 1, "main")], threads: [thread("main", "p"), thread("other", "p")], filters: running })).toEqual([]);
    // A helper of a nested thread keeps that thread, and so the project.
    const deep = [thread("main", "p"), thread("other", "p"), helper("h", "other", { status: "running" })];
    expect(keys(buildRows({ projects: [project("p", 1, "main")], threads: deep, filters: running }))).toEqual(["p:p", "t:other", "h:h"]);
  });

  it("finds a project by its name in a search", () => {
    const rows = buildRows({ projects: [project("alpha", 2, "main"), project("beta", 1)], threads: [thread("main", "alpha", { title: "Main" })], filters: { ...NO_FILTERS, query: "ALP" } });
    expect(keys(rows)).toEqual(["p:alpha"]);
  });

  it("hides what is nested under a folded project, and still says there is something", () => {
    const rows = buildRows({ projects: [project("p", 1, "main")], threads: [thread("main", "p"), helper("h", "main"), thread("a", "p")], filters: NO_FILTERS, open: {} });
    expect(keys(rows)).toEqual(["p:p"]);
    expect(rows[0]).toMatchObject({ expanded: false, count: 2 });
  });

  it("calls a helper's thread by its task", () => {
    expect(helperTask(helper("h", "main"))).toBe("Task h");
    expect(helperTask(thread("x", "p", { title: "Renamed", helper: { of: "main", name: "reader", task: "Old", review: "none", in_review: false } }))).toBe("Renamed");
  });
});

describe("how a project stands", () => {
  const p = project("p", 1, "main");
  const main = (patch: Partial<Thread> = {}) => thread("main", "p", { title: "Main", ...patch });
  const line = (threads: Thread[], of: Project = p) => standingLine(of, projectStanding(threads, of.setup.main_thread ?? null));

  it("says the most pressing thing: what waits, then what works, what failed, what is new, else how many chats", () => {
    const asks = thread("a", "p", { status: "needs_you", updated_at: 1 });
    const works = thread("b", "p", { status: "running", updated_at: 2 });
    const failed = thread("c", "p", { status: "failed", unread: true, updated_at: 3 });
    const news = thread("d", "p", { unread: true, updated_at: 4 });
    expect(line([main(), asks, works, failed, news])).toEqual({ tone: "waiting", text: "Needs you: Title a" });
    expect(line([main(), works, failed, news])).toEqual({ tone: "running", text: "Working" });
    expect(line([main(), failed, news])).toEqual({ tone: "failed", text: "Failed: Title c" });
    expect(line([main(), news])).toEqual({ tone: "unread", text: "To read: Title d" });
    expect(line([main(), thread("e", "p")])).toEqual({ tone: "idle", text: "1 chat" });
    expect(line([main()])).toEqual({ tone: "idle", text: "Nothing running" });
    expect(line([])).toEqual({ tone: "idle", text: "Nothing running" });
    expect(line([main(), asks], { ...p, exists: false })).toEqual({ tone: "missing", text: "Folder missing" });
  });

  it("counts when there are several, and calls Main by its name", () => {
    expect(line([main({ status: "needs_you" })]).text).toBe("Needs you");
    expect(line([main({ status: "needs_you" }), thread("a", "p", { status: "needs_you" })]).text).toBe("2 need you");
    expect(line([main({ status: "running" }), helper("h", "main", { status: "running" })]).text).toBe("2 working");
    expect(line([main({ unread: true })]).text).toBe("To read: Main");
    expect(line([main({ unread: true }), thread("a", "p", { unread: true })]).text).toBe("2 to read");
  });

  it("counts a helper's question once, though the thread it works for is marked as waiting too", () => {
    const s = projectStanding([main({ status: "needs_you", updated_at: 9 }), helper("h", "main", { status: "needs_you", updated_at: 3 })], "main");
    expect(s.waiting.map((t) => t.id)).toEqual(["h"]);
  });

  it("leaves out archived threads, and a failure that has been looked at unless it is Main's", () => {
    const s = projectStanding([thread("a", "p", { status: "needs_you", archived: true, updated_at: 99 }), thread("b", "p", { status: "failed", updated_at: 5 })], "main");
    expect(s).toMatchObject({ waiting: [], failed: null, chats: 1, updated_at: 5 });
    expect(projectStanding([main({ status: "failed" })], "main").failed?.id).toBe("main");
  });
});

describe("matchesFilters", () => {
  it("treats Running and Unread as alternatives", () => {
    const f = { ...NO_FILTERS, running: true, unread: true };
    expect(matchesFilters(thread("a", "p", { status: "running" }), f)).toBe(true);
    expect(matchesFilters(thread("a", "p", { unread: true }), f)).toBe(true);
    expect(matchesFilters(thread("a", "p"), f)).toBe(false);
  });
});
