import { describe, expect, it } from "vitest";
import type { Command } from "@/lib/commands";
import type { Project, Thread } from "@/protocol";
import { LIMITS, buildSections } from "./build";
import { scoreFields, scoreToken } from "./match";
import { parseQuery } from "./modes";

const cmd = (id: string, title: string, extra: Partial<Command> = {}): Command => ({ id, title, run: () => {}, ...extra });

function thread(i: number, title: string): Thread {
  return {
    id: `t${i}`,
    project_id: "p1",
    title,
    status: "idle",
    provider_id: "x",
    mode: "build",
    access: "supervised",
    workspace: { kind: "local", path: "/p" },
    created_at: 0,
    updated_at: 1_000_000 - i,
    archived: false,
    unread: false,
  };
}

const project = { id: "p1", name: "Acme Web", path: "/work/acme", last_opened_at: 1 } as Project;

describe("scoreToken", () => {
  it("ranks start, word start, inside, then letters in order", () => {
    const start = scoreToken("thread", "Thread panel") ?? 0;
    const word = scoreToken("panel", "Thread panel") ?? 0;
    const inside = scoreToken("read", "Thread panel") ?? 0;
    const loose = scoreToken("thpan", "Thread panel") ?? 0;
    expect(start).toBeGreaterThan(word);
    expect(word).toBeGreaterThan(inside);
    expect(inside).toBeGreaterThan(loose);
    expect(loose).toBeGreaterThan(0);
  });
  it("finds camel-case word starts and rejects non-matches", () => {
    expect(scoreToken("panel", "ThreadPanel")).toBeGreaterThan(60);
    expect(scoreToken("zzz", "Thread panel")).toBeNull();
    expect(scoreToken("q", "Thread panel")).toBeNull();
  });
  it("needs every word of a query", () => {
    expect(scoreFields("new thr", [{ text: "New thread", weight: 1 }])).not.toBeNull();
    expect(scoreFields("new xyz", [{ text: "New thread", weight: 1 }])).toBeNull();
  });
});

describe("parseQuery", () => {
  it("reads the prefix", () => {
    expect(parseQuery(">git")).toEqual({ mode: "commands", text: "git" });
    expect(parseQuery("@ fix")).toEqual({ mode: "threads", text: "fix" });
    expect(parseQuery("#acme")).toEqual({ mode: "projects", text: "acme" });
    expect(parseQuery("/src")).toEqual({ mode: "files", text: "src" });
    expect(parseQuery("?")).toEqual({ mode: "shortcuts", text: "" });
    expect(parseQuery("plain")).toEqual({ mode: "all", text: "plain" });
  });
  it("treats / as text when files cannot be opened", () => {
    expect(parseQuery("/src", false)).toEqual({ mode: "all", text: "/src" });
  });
});

describe("buildSections", () => {
  const base = { text: "", commands: [] as Command[], recents: [] as string[], threads: [] as Thread[], projects: [project], actions: [] };
  const name = () => "Acme Web";

  it("ranks recently used commands first, among equal matches", () => {
    const commands = [cmd("a.one", "Deploy one"), cmd("a.two", "Deploy two"), cmd("a.three", "Deploy six")];
    const none = buildSections({ ...base, mode: "commands", text: "deploy", commands }, name)[0]!.rows.map((r) => r.key);
    const recent = buildSections({ ...base, mode: "commands", text: "deploy", commands, recents: ["a.three"] }, name)[0]!.rows.map((r) => r.key);
    expect(none[0]).not.toBe("cmd:a.three");
    expect(recent[0]).toBe("cmd:a.three");
  });

  it("puts recent commands in their own section when nothing is typed", () => {
    const commands = [cmd("a.one", "One", { group: "G" }), cmd("a.two", "Two", { group: "G" })];
    const s = buildSections({ ...base, mode: "commands", commands, recents: ["a.two"] }, name);
    expect(s[0]).toMatchObject({ heading: "Recently used" });
    expect(s[0]!.rows.map((r) => r.key)).toEqual(["cmd:a.two"]);
    expect(s[1]).toMatchObject({ heading: "G" });
    expect(s[1]!.rows.map((r) => r.key)).toEqual(["cmd:a.one"]);
  });

  it("caps what is rendered for thousands of threads and says how many were left out", () => {
    const threads = Array.from({ length: 5000 }, (_, i) => thread(i, `Thread number ${i}`));
    const t0 = performance.now();
    const s = buildSections({ ...base, mode: "threads", text: "thread", threads }, name);
    expect(performance.now() - t0).toBeLessThan(500);
    expect(s[0]!.rows).toHaveLength(LIMITS.single);
    expect(s[0]!.more).toBe(4900);
    const mixed = buildSections({ ...base, mode: "all", text: "thread", threads }, name);
    expect(mixed.find((x) => x.id === "threads")!.rows).toHaveLength(LIMITS.mixedThreads);
  });

  it("matches a thread by its project name too", () => {
    const s = buildSections({ ...base, mode: "threads", text: "acme", threads: [thread(1, "Something else")] }, name);
    expect(s[0]!.rows).toHaveLength(1);
  });

  it("shows a project's 'Go to' command once when searching everything", () => {
    const commands = [cmd("goto.project.p1", "Go to Acme Web")];
    const s = buildSections({ ...base, mode: "all", text: "acme", commands }, name);
    expect(s.find((x) => x.id === "commands")).toBeUndefined();
    expect(s.find((x) => x.id === "projects")!.rows).toHaveLength(1);
  });
});
