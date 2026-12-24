import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui";
import type { Thread } from "@/protocol";
import { loadProjects } from "@/stores/projects";
import { loadThreads, upsertThread } from "@/stores";
import { setupMockEngine } from "@/test/mockEngine";
import { groupOf } from "./model";
import { OverviewPanel } from "./OverviewPanel";

let env: Awaited<ReturnType<typeof setupMockEngine>>;

beforeEach(async () => {
  env = await setupMockEngine();
  await Promise.all([loadProjects(), loadThreads(null, true)]);
});
afterEach(() => env.stop());

describe("the overview panel", () => {
  it("lists the project's threads under what each needs, a helper's unmerged work as ready", async () => {
    const lead = env.engine.data.threads.get("t-readme")!.thread;
    const run = (id: string, patch: Partial<Thread>): Thread => ({
      ...structuredClone(lead),
      id,
      title: id,
      status: "idle",
      unread: false,
      preview: "Done: wrote the footer.",
      workspace: { kind: "worktree", path: `/data/worktrees/${id}`, branch: `writer-${id}`, base_branch: "main" },
      helper: { of: lead.id, name: "writer", task: "Write the footer", merged_at: null, review: "none", in_review: false },
      updated_at: Date.now(),
      ...patch,
    });
    upsertThread(run("run-ready", {}));
    upsertThread(run("run-merged", { helper: { of: lead.id, name: "writer", task: "Write the header", merged_at: 5, review: "none", in_review: false } }));
    upsertThread(run("run-asking", { status: "needs_you" }));
    render(
      <TooltipProvider>
        <OverviewPanel projectId={lead.project_id} />
      </TooltipProvider>,
    );
    const ready = await screen.findByRole("region", { name: "Ready to bring in" });
    expect(within(ready).getByText("Write the footer")).toBeInTheDocument();
    expect(within(ready).getByText("writer-run-ready")).toBeInTheDocument();
    expect(within(ready).getByRole("link")).toHaveAttribute("href", "#/t/run-ready");
    const waiting = screen.getByRole("region", { name: "Waiting on you" });
    expect(within(waiting).getAllByRole("link").map((a) => a.getAttribute("href"))).toContain("#/t/run-asking");
    const done = screen.getByRole("region", { name: "Finished helper tasks" });
    expect(within(done).getByText("Write the header")).toBeInTheDocument();
    expect(screen.getByText(/things? for you/)).toBeInTheDocument();
  });

  it("says what the project used, by who used it, once it is asked", async () => {
    const lead = env.engine.data.threads.get("t-readme")!;
    lead.turns[0]!.usage = { input_tokens: 10, output_tokens: 10, cached_input_tokens: 0, context_used: null, context_window: null, cost_usd: 3.5 };
    render(
      <TooltipProvider>
        <OverviewPanel projectId={lead.thread.project_id} />
      </TooltipProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "What this project used" }));
    fireEvent.click(screen.getByRole("radio", { name: "All of it" }));
    const who = await screen.findByRole("list", { name: "By who used it" });
    expect(within(who).getByText("Orchestrator and your chats")).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "Used most" })).getAllByRole("link").length).toBeGreaterThan(0);
  });

  it("says so when no project is open", () => {
    render(
      <TooltipProvider>
        <OverviewPanel projectId={null} />
      </TooltipProvider>,
    );
    expect(screen.getByText("No project open")).toBeInTheDocument();
  });

  it("does not offer a reviewer's reading as work to bring in", () => {
    const base = env.engine.data.threads.get("t-readme")!.thread;
    const parent: Thread = { ...base, id: "lead", helper: null };
    const t: Thread = {
      ...base,
      id: "review",
      status: "idle",
      preview: "VERDICT: SOUND",
      workspace: { kind: "worktree", path: "C:\\copy", branch: "b", base_branch: "main" },
      helper: { of: "lead", name: "reviewer", task: "Review it.", merged_at: null, review: "none", in_review: false },
    };
    expect(groupOf(t, parent)).toBe("done");
    expect(groupOf({ ...t, helper: { ...t.helper!, name: "writer" } }, parent)).toBe("ready");
  });
});
