import { describe, expect, it } from "vitest";
import { dockProjects } from "@/app/dockPrefs";
import type { Project, Thread } from "@/protocol";
import { NOT_ORGANISED } from "@/stores/organising";
import { brief, greeting, startPage } from "./model";

const project = (id: string, over: Partial<Project> = {}) => ({ id, name: id, exists: true, created_at: 1, last_opened_at: 1, setup: { main_thread: `${id}-main` }, ...over }) as unknown as Project;
const thread = (id: string, project_id: string, over: Partial<Thread> = {}) => ({ id, project_id, title: id, status: "idle", archived: false, unread: false, updated_at: 1, ...over }) as unknown as Thread;
const here = (projects: Project[], threads: Thread[], organising = NOT_ORGANISED) => startPage([{ there: null, projects, threads, organising }]);
const ids = (items: { thread: Thread }[]) => items.map((i) => i.thread.id);

describe("the start page", () => {
  it("puts each chat in one place: what waits, what works, what is new, what to go on with", () => {
    const s = here(
      [project("a")],
      [
        thread("a-main", "a", { status: "needs_you", waits_for: "question", updated_at: 5 }),
        thread("w", "a", { status: "running" }),
        thread("n", "a", { unread: true }),
        thread("old", "a", { updated_at: 2 }),
        thread("older", "a", { updated_at: 1 }),
        thread("gone", "a", { archived: true }),
      ],
    );
    expect([ids(s.needs), ids(s.running), ids(s.news), ids(s.goOn)]).toEqual([["a-main"], ["w"], ["n"], ["old", "older"]]);
    expect(s.needs[0]!.main).toBe(true);
  });

  it("counts a chat and the helpers that work for it as one thing that is going on", () => {
    const s = here([project("a")], [thread("a-main", "a", { status: "running" }), thread("h", "a", { status: "running", helper: { of: "a-main", name: "tester", task: "x" } as Thread["helper"] })]);
    expect(ids(s.running)).toEqual(["a-main"]);
  });

  it("leaves an archived project out, but never what waits in it", () => {
    const s = here([project("a")], [thread("x", "a", { status: "needs_you" }), thread("y", "a")], { ...NOT_ORGANISED, archived: { a: 1 } });
    expect(s.places).toEqual([]);
    expect(ids(s.needs)).toEqual(["x"]);
    expect(s.goOn).toEqual([]);
  });

  it("takes in the projects of another computer, and says where they are", () => {
    const s = startPage([
      { there: null, projects: [project("a")], threads: [], organising: NOT_ORGANISED },
      { there: "pc2", projects: [project("b")], threads: [thread("x", "b", { status: "needs_you" })], organising: NOT_ORGANISED },
    ]);
    expect(s.needs[0]!.there).toBe("pc2");
    expect(s.places.map((p) => p.there)).toEqual([null, "pc2"]);
  });

  it("says it in a sentence", () => {
    const say = (threads: Thread[]) => brief(here([project("a")], threads), (i) => i.thread.id).map((s) => s.map((p) => p.text).join("")).join(" ");
    expect(say([])).toBe("Nothing is waiting for you.");
    expect(say([thread("x", "a", { status: "needs_you" }), thread("w", "a", { status: "running" })])).toBe("x is waiting for you. w is being worked on.");
    expect(say(["x", "y", "z"].map((id) => thread(id, "a", { status: "needs_you" })))).toBe("Three chats are waiting for you.");
    expect([3, 9, 14, 20].map(greeting)).toEqual(["Good evening", "Good morning", "Good afternoon", "Good evening"]);
  });
});

describe("the projects in the dock", () => {
  const all = [project("a", { created_at: 1, last_opened_at: 10 }), project("b", { created_at: 2, last_opened_at: 40 }), project("c", { created_at: 3, last_opened_at: 30 }), project("d", { created_at: 4, last_opened_at: 20 })];
  const shown = (open: string | null, room: number, over = {}) => dockProjects(all, { ...NOT_ORGANISED, ...over }, open, room).map((p) => p.id);

  it("shows those used last, in an order that a visit does not change", () => {
    expect(shown(null, 3)).toEqual(["b", "c", "d"]);
    expect(shown("d", 3)).toEqual(["b", "c", "d"]);
  });
  it("has the pinned ones first, and no archived ones", () => {
    expect(shown(null, 3, { pinned: { d: 1 }, archived: { b: 1 } })).toEqual(["d", "a", "c"]);
  });
  it("gives the open one a place at the end when it has none", () => {
    expect(shown("a", 3)).toEqual(["b", "c", "a"]);
    expect(shown("a", 1)).toEqual(["a"]);
  });
});
