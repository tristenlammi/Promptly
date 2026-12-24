import { waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { call } from "@/lib/engine";
import type { PpShell } from "@/lib/shell";
import { loadSettings, loadThreads, useSettingsStore, useThreadsStore } from "@/stores";
import { loadProjects, useProjectsStore } from "@/stores/projects";
import { setupMockEngine } from "@/test/mockEngine";
import { badgeCount, levelAllows, startDesktop } from "./desktop";

let env: Awaited<ReturnType<typeof setupMockEngine>>;
let shell: { notify: ReturnType<typeof vi.fn>; setBadge: ReturnType<typeof vi.fn> };
let stop: () => void;

beforeEach(async () => {
  env = await setupMockEngine();
  await Promise.all([loadSettings(), loadThreads(null, true)]);
  shell = { notify: vi.fn().mockResolvedValue(undefined), setBadge: vi.fn().mockResolvedValue(undefined) };
  stop = startDesktop(env.engine, shell as unknown as PpShell);
  window.location.hash = "#/";
  // No approvals: the scripted turns run to their end.
  for (const id of ["t-readme", "t-flaky"]) env.engine.data.threads.get(id)!.thread.access = "full_access";
});
afterEach(() => {
  stop();
  env.stop();
  window.location.hash = "";
});

describe("desktop", () => {
  it("keeps the badge equal to the threads that are unread or need the person", async () => {
    const expected = badgeCount(Object.values(useThreadsStore.getState().byId));
    expect(expected).toBeGreaterThan(0);
    expect(shell.setBadge).toHaveBeenLastCalledWith(expected);
    await call("threads.update", { thread_id: "t-readme", unread: true });
    await call("threads.update", { thread_id: "t-showcase", archived: true });
    await waitFor(() => expect(shell.setBadge).toHaveBeenLastCalledWith(badgeCount(Object.values(useThreadsStore.getState().byId))));
  });

  it("notifies when a turn ends in a thread the person is not looking at, and not when they are", async () => {
    await call("turns.start", { thread_id: "t-readme", input: [{ type: "text", text: "tidy" }] });
    await waitFor(() => expect(shell.notify).toHaveBeenCalledWith(expect.any(String), expect.any(String), "t-readme"));

    shell.notify.mockClear();
    window.location.hash = "#/t/t-flaky";
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    await call("turns.start", { thread_id: "t-flaky", input: [{ type: "text", text: "again" }] });
    await waitFor(() => expect(env.engine.data.threads.get("t-flaky")!.turns.at(-1)!.status).not.toBe("running"));
    await new Promise((r) => setTimeout(r, 50));
    expect(shell.notify.mock.calls.filter((c) => c[2] === "t-flaky")).toHaveLength(0);
  });

  it("tells of a question left open once, in place of the turn having finished", async () => {
    const rec = env.engine.data.threads.get("t-readme")!;
    const change = (patch: object) => {
      Object.assign(rec.thread, patch);
      useThreadsStore.setState((s) => ({ byId: { ...s.byId, "t-readme": { ...rec.thread } } }));
    };
    change({ status: "idle", waits_for: null });
    shell.notify.mockClear();
    change({ waits_for: "question" });
    change({ title: "Another" });
    expect(shell.notify.mock.calls).toEqual([[expect.any(String), "It has a question for you.", "t-readme"]]);
  });

  it("stays quiet when notifications are off", async () => {
    useSettingsStore.setState((s) => ({ settings: s.settings ? { ...s.settings, notifications: false } : null }));
    await call("turns.start", { thread_id: "t-readme", input: [{ type: "text", text: "tidy" }] });
    await waitFor(() => expect(env.engine.data.threads.get("t-readme")!.turns.at(-1)!.status).not.toBe("running"));
    await new Promise((r) => setTimeout(r, 50));
    expect(shell.notify).not.toHaveBeenCalled();
  });

  it("lets through only what a project's level allows", async () => {
    expect(levelAllows("all", "news")).toBe(true);
    expect(levelAllows(undefined, "news")).toBe(true);
    expect(levelAllows("needs_you", "news")).toBe(false);
    expect(levelAllows("needs_you", "needs_you")).toBe(true);
    expect(levelAllows("off", "needs_you")).toBe(false);

    // A project set to "only what needs me" says nothing when a turn simply finishes.
    await loadProjects();
    const projectId = env.engine.data.threads.get("t-readme")!.thread.project_id;
    useProjectsStore.setState((s) => ({ projects: s.projects.map((p) => (p.id === projectId ? { ...p, setup: { ...p.setup, notify: "needs_you" as const } } : p)) }));
    await call("turns.start", { thread_id: "t-readme", input: [{ type: "text", text: "tidy" }] });
    await waitFor(() => expect(env.engine.data.threads.get("t-readme")!.turns.at(-1)!.status).not.toBe("running"));
    await new Promise((r) => setTimeout(r, 50));
    expect(shell.notify.mock.calls.filter((c) => c[2] === "t-readme")).toHaveLength(0);
  });

  it("opens the thread a notification was clicked for", () => {
    window.dispatchEvent(new CustomEvent("pp-shell:open-thread", { detail: { threadId: "t-flaky" } }));
    expect(window.location.hash).toBe("#/t/t-flaky");
  });
});
