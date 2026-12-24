import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it } from "vitest";
import { getLayout, setLayout } from "@/app/layout";
import type { Item, Thread } from "@/protocol";
import { upsertThread } from "@/stores";
import { setupMockEngine } from "@/test/mockEngine";
import { HelperRun } from "@/features/timeline/items/HelperRun";
import { HelpersStrip } from "./HelpersStrip";
import { useTeamFocus } from "./focus";

const LEAD = "t-readme";
let env: Awaited<ReturnType<typeof setupMockEngine>>;
beforeEach(async () => {
  env = await setupMockEngine();
  setLayout({ rightOpen: false });
});
afterEach(() => env.stop());

function run(id: string, task: string, status: Thread["status"]): Thread {
  const lead = env.engine.data.threads.get(LEAD)!.thread;
  return { ...structuredClone(lead), id, title: `gem: ${task}`, status, helper: { of: LEAD, name: "gem", task, review: "none", in_review: false } };
}

it("says in one line that helpers work, and opens and closes the team beside the chat", async () => {
  upsertThread(run("r1", "Make overwriting safe", "running"));
  upsertThread(run("r2", "Fix the sign-in", "needs_you"));
  render(<HelpersStrip threadId={LEAD} />);
  const line = screen.getByRole("button", { name: /2 helpers working/ });
  expect(line).toHaveTextContent("1 needs you");
  await userEvent.click(line);
  expect(getLayout()).toMatchObject({ rightOpen: true, rightTab: "team" });
  await userEvent.click(line);
  expect(getLayout().rightOpen).toBe(false);
});

it("shows a task handed over as one line, without what the helper did or said", async () => {
  const r = run("r3", "Count the lines", "idle");
  upsertThread(r);
  const input = { helper: "gem", title: "Count them", task: "Count the lines" };
  const item = { id: "i", thread_id: LEAD, turn_id: "t", seq: 1, status: "completed", created_at: r.created_at, completed_at: r.created_at + 1, parent_id: null, kind: { type: "tool", name: "delegate", server: "team", title: null, input, output: "There are 40 lines." } } as unknown as Item;
  render(<HelperRun item={item} />);
  expect(screen.queryByText(/40 lines/)).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: /Handed to a helper: Count them/ }));
  expect(getLayout()).toMatchObject({ rightOpen: true, rightTab: "team" });
  expect(useTeamFocus.getState().runId).toBe("r3");
});
