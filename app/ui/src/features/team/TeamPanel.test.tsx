import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Toaster, TooltipProvider } from "@/components/ui";
import type { MethodName, Thread } from "@/protocol";
import { loadThreadDetail, upsertThread, useProvidersStore } from "@/stores";
import { updateSettings } from "@/stores/settings";
import { grantsOf } from "@/lib/engine/mock/handlers/providers";
import { setupMockEngine } from "@/test/mockEngine";
import { runState, TeamPanel } from "./TeamPanel";

let env: Awaited<ReturnType<typeof setupMockEngine>>;
let calls: { method: string; params: Record<string, unknown> }[];

beforeEach(async () => {
  env = await setupMockEngine();
  calls = [];
  const original = env.engine.call.bind(env.engine);
  vi.spyOn(env.engine, "call").mockImplementation(((method: MethodName, params: never, options?: never) => {
    calls.push({ method, params: params as Record<string, unknown> });
    return original(method, params, options);
  }) as typeof env.engine.call);
});

afterEach(() => {
  env.stop();
  vi.restoreAllMocks();
});

const LEAD = "t-readme";

async function open() {
  await loadThreadDetail(LEAD);
  await waitFor(() => expect(useProvidersStore.getState().status).toBe("ready"));
  const user = userEvent.setup();
  render(
    <TooltipProvider>
      <TeamPanel threadId={LEAD} />
      <Toaster />
    </TooltipProvider>,
  );
  return { user };
}

function helperRun(id: string, name: string, task: string, status: Thread["status"]): Thread {
  const lead = env.engine.data.threads.get(LEAD)!.thread;
  return { ...structuredClone(lead), id, title: `${name}: ${task}`, status, helper: { of: LEAD, name, task }, updated_at: Date.now() };
}

describe("how a helper's run stands", () => {
  it("comes from its thread and how its last turn ended", () => {
    const t = (status: string) => ({ status }) as unknown as Thread;
    expect(runState(t("running"), null)).toBe("working");
    expect(runState(t("needs_you"), "completed")).toBe("needs_you");
    expect(runState(t("idle"), "completed")).toBe("done");
    expect(runState(t("idle"), "interrupted")).toBe("stopped");
    expect(runState(t("failed"), null)).toBe("failed");
    expect(runState(t("idle"), null)).toBe("new");
  });
});

describe("the team panel", () => {
  it("says how to get a team when there is none", async () => {
    await open();
    expect(await screen.findByText("No team yet")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Set up a team" })).toHaveAttribute("href", expect.stringMatching(/^#\/p\/.+\/setup$/));
  });

  it("lists the team, the tasks handed out, and stops a helper", async () => {
    await updateSettings({ team: [{ name: "reader", provider_id: "codex", model: null, effort: null, description: "Reads code.", instructions: "", own_copy: false }] });
    upsertThread(helperRun("run-1", "reader", "Count the tests.", "running"));
    upsertThread(helperRun("run-2", "reader", "Summarise the README.", "idle"));
    const { user } = await open();

    expect(await screen.findByText("1 helper working")).toBeInTheDocument();
    const tasks = screen.getByRole("list", { name: "Tasks handed out" });
    const rows = within(tasks).getAllByRole("listitem");
    // What is working comes first.
    expect(within(rows[0]!).getByText("Count the tests.")).toBeInTheDocument();
    expect(within(rows[1]!).getByText("Summarise the README.")).toBeInTheDocument();

    const roster = screen.getByRole("region", { name: "The team" });
    expect(within(roster).getByText("reader")).toBeInTheDocument();
    expect(within(roster).getByText("working")).toBeInTheDocument();

    await user.click(within(rows[0]!).getByRole("button", { name: "Stop reader" }));
    await waitFor(() => expect(calls.some((c) => c.method === "turns.interrupt" && c.params.thread_id === "run-1")).toBe(true));
  });

  it("shows what the team may do without asking, and takes one back", async () => {
    await updateSettings({ team: [{ name: "reader", provider_id: "codex", model: null, effort: null, description: "Reads code.", instructions: "", own_copy: false }] });
    grantsOf({ state: env.engine.data }, LEAD).push({ key: "cmd:git commit", words: "git commit" }, { key: "edits", words: "changing files" });
    const { user } = await open();
    const allowed = await screen.findByRole("region", { name: "Allowed without asking" });
    expect(within(allowed).getByText("git commit")).toBeInTheDocument();
    await user.click(within(allowed).getByRole("button", { name: "Ask again before git commit" }));
    await waitFor(() => expect(within(allowed).queryByText("git commit")).not.toBeInTheDocument());
    expect(within(allowed).getByText("changing files")).toBeInTheDocument();
    expect(calls.find((c) => c.method === "team.revoke")!.params).toEqual({ thread_id: LEAD, key: "cmd:git commit" });
  });
});
