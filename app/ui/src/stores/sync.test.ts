import { waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { call } from "@/lib/engine";
import { setupMockEngine } from "@/test/mockEngine";
import { useConnectionStore } from "./connection";
import { loadGitStatus, useGitStore } from "./git";
import { useProjectsStore } from "./projects";
import { updateSettings, useSettingsStore } from "./settings";
import { loadThreadDetail, useThreadDetailStore } from "./threadDetail";
import { loadThreads, useThreadsStore } from "./threads";

let env: Awaited<ReturnType<typeof setupMockEngine>>;
beforeEach(async () => {
  env = await setupMockEngine();
});
afterEach(() => env.stop());

describe("stores synced to the mock engine", () => {
  it("loads settings, providers and projects on connect", async () => {
    await waitFor(() => expect(useProjectsStore.getState().projects.length).toBe(3));
    expect(useSettingsStore.getState().settings?.theme).toBeDefined();
  });

  it("streams a turn into the thread detail store", async () => {
    await waitFor(() => expect(useProjectsStore.getState().status).toBe("ready"));
    const projectId = useProjectsStore.getState().projects[0]!.id;
    const t = await call("threads.create", { project_id: projectId, access: "full_access" });
    await loadThreadDetail(t.id);
    await call("turns.start", { thread_id: t.id, input: [{ type: "text", text: "Hello there" }] });

    await waitFor(
      () => {
        const d = useThreadDetailStore.getState().details[t.id]?.data;
        expect(d?.turnIds.length).toBe(1);
        expect(d?.turns[d.turnIds[0]!]?.status).toBe("completed");
      },
      { timeout: 4000 },
    );
    const d = useThreadDetailStore.getState().details[t.id]!.data!;
    const kinds = d.rootIds.map((id) => d.items[id]!.kind.type);
    expect(kinds[0]).toBe("user_message");
    expect(kinds).toContain("assistant_message");
    // The streamed text matches what a fresh snapshot says.
    const fresh = await call("threads.get", { thread_id: t.id });
    for (const it of fresh.items) expect(d.items[it.id]).toEqual(it);
    // The list knows the thread too.
    expect(useThreadsStore.getState().byId[t.id]?.status).toBe("idle");
  });

  it("applies settings changes optimistically and keeps the engine's answer", async () => {
    await waitFor(() => expect(useSettingsStore.getState().status).toBe("ready"));
    const p = updateSettings({ theme: "dark" });
    expect(useSettingsStore.getState().settings?.theme).toBe("dark");
    await p;
    expect(useSettingsStore.getState().settings?.theme).toBe("dark");
  });

  it("fetches everything again after a reconnect", async () => {
    await waitFor(() => expect(useProjectsStore.getState().status).toBe("ready"));
    const projectId = useProjectsStore.getState().projects[0]!.id;
    await loadThreads(projectId);
    await loadGitStatus({ kind: "project", project_id: projectId });

    env.engine.simulateDisconnect();
    expect(useConnectionStore.getState().state.status).toBe("closed");
    // Changed while we were away (events are lost while disconnected).
    env.engine.data.projects.find((p) => p.id === projectId)!.name = "renamed-while-away";

    env.engine.simulateReconnect();
    await waitFor(() => expect(useProjectsStore.getState().projects.find((p) => p.id === projectId)?.name).toBe("renamed-while-away"));
    await waitFor(() => expect(useConnectionStore.getState().resyncing).toBe(false));
    expect(useGitStore.getState().byWorkspace[`project:${projectId}`]?.status).toBe("ready");
  });
});
