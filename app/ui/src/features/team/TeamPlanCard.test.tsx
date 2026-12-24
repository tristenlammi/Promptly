import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { NeedsYouBar } from "@/features/approvals";
import { itemText } from "@/features/timeline/find/search";
import { workingLabel } from "@/features/timeline/model/describe";
import { EngineError } from "@/lib/engine";
import { PROJECT_IDS } from "@/lib/engine/mock";
import { seedTeam, TEAM_HELPER_THREAD_IDS, TEAM_MAIN_THREAD_ID, TEAM_PLAN_ITEM_ID } from "@/lib/engine/mock/seed/showcase";
import type { Item, MethodName, PlanState, PlanStep } from "@/protocol";
import { loadProjects, loadThreadDetail, loadThreads, useItem, useProvidersStore, useThread } from "@/stores";
import { setupMockEngine } from "@/test/mockEngine";
import { HelperThreadBar } from "./HelperThreadBar";
import { resetCollapse } from "@/features/timeline/model/collapse";
import { PlansPicker } from "@/features/composer/Pickers";
import { resetPlanDrafts } from "./plans";
import { TeamPlanCard } from "./TeamPlanCard";

let env: Awaited<ReturnType<typeof setupMockEngine>>;
let calls: { method: string; params: Record<string, unknown> }[];

beforeEach(async () => {
  resetCollapse();
  resetPlanDrafts();
  window.location.hash = "";
  env = await setupMockEngine();
  seedTeam(env.engine.data, PROJECT_IDS.notes, Date.now());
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
  window.location.hash = "";
});

/** The card as the timeline draws it: from the store, so the engine's answer redraws it. */
function Card() {
  const item = useItem(TEAM_MAIN_THREAD_ID, TEAM_PLAN_ITEM_ID);
  return item ? <TeamPlanCard item={item} /> : null;
}

async function open() {
  await loadProjects();
  await loadThreadDetail(TEAM_MAIN_THREAD_ID);
  await waitFor(() => expect(useProvidersStore.getState().status).toBe("ready"));
  const user = userEvent.setup();
  render(
    <TooltipProvider>
      <Card />
    </TooltipProvider>,
  );
  await screen.findByRole("region", { name: "Team plan" });
  return user;
}

const answers = () => calls.filter((c) => c.method === "team.plan_answer").map((c) => c.params);
const titles = () => within(screen.getByRole("list", { name: "Steps" })).getAllByRole("listitem").filter((li) => li.getAttribute("aria-label"));
const planInEngine = () => {
  const k = env.engine.data.threads.get(TEAM_MAIN_THREAD_ID)!.items.find((i) => i.id === TEAM_PLAN_ITEM_ID)!.kind;
  if (k.type !== "team_plan") throw new Error("not a plan");
  return k;
};

describe("a proposed plan", () => {
  it("says how many steps there are and how many can run together, with the agent's note", async () => {
    await open();
    expect(screen.getByRole("heading", { name: "Plan · 4 steps · up to 2 at once" })).toBeInTheDocument();
    expect(screen.getByText("Waiting for you")).toBeInTheDocument();
    expect(screen.getByText(/don't depend on each other/)).toBeInTheDocument();
    const rows = titles();
    expect(rows).toHaveLength(4);
    expect(within(rows[2]!).getByText("after 1 and 2")).toBeInTheDocument();
    expect(within(rows[2]!).getByRole("combobox", { name: "Helper for Draft the weekly summary" })).toHaveTextContent("writer");
    expect(within(rows[0]!).getByRole("combobox", { name: "Effort for Collect last week's meeting notes" })).toHaveTextContent("Low");
    expect(within(rows[1]!).getByRole("combobox", { name: /^Effort for/ })).toHaveTextContent("Default");
  });

  it("starts with the steps as they were edited: reworded, moved, removed and added", async () => {
    const user = await open();

    // Reword the first step.
    await user.click(screen.getByRole("button", { name: /Edit the title of step 1/ }));
    const field = screen.getByRole("textbox", { name: "Title of step 1" });
    await user.clear(field);
    await user.keyboard("Gather the notes{Enter}");
    expect(screen.getByRole("button", { name: "Edit the title of step 1: Gather the notes" })).toBeInTheDocument();

    // The draft goes first: it can no longer wait for the two it came after.
    await user.click(screen.getByRole("button", { name: "Move Draft the weekly summary up" }));
    await user.click(screen.getByRole("button", { name: "Move Draft the weekly summary up" }));
    expect(within(titles()[0]!).queryByText(/^after/)).not.toBeInTheDocument();
    expect(within(titles()[3]!).getByText("after 1")).toBeInTheDocument();

    // Remove the second action-items step, and add one.
    await user.click(screen.getByRole("button", { name: "Remove List the action items still open" }));
    expect(screen.getByRole("heading", { name: "Plan · 3 steps · up to 2 at once" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add a step" }));
    await user.keyboard("Send it round{Enter}");
    // And one left blank, which is not sent.
    await user.click(screen.getByRole("button", { name: "Add a step" }));

    await user.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(answers()).toHaveLength(1));
    const sent = answers()[0] as { thread_id: string; item_id: string; answer: { kind: string; steps: PlanStep[] } };
    expect(sent).toMatchObject({ thread_id: TEAM_MAIN_THREAD_ID, item_id: TEAM_PLAN_ITEM_ID, answer: { kind: "start" } });
    expect(sent.answer.steps.map((s) => [s.title, s.helper, s.effort ?? null, s.after])).toEqual([
      ["Draft the weekly summary", "writer", null, []],
      ["Gather the notes", "researcher", "low", []],
      ["Tighten the draft to one page", "writer", "high", [1]],
      ["Send it round", "researcher", null, []],
    ]);

    // The engine's answer makes it a plan to read.
    expect(await screen.findByText("Started")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start" })).not.toBeInTheDocument();
    expect(planInEngine().steps).toHaveLength(4);
  });

  it("moves a step by dragging its handle onto another", async () => {
    await open();
    const rows = titles();
    const handle = within(rows[3]!).getByTitle("Drag to reorder");
    const dataTransfer = { effectAllowed: "", setData: vi.fn() };
    fireEvent.dragStart(handle, { dataTransfer });
    fireEvent.dragOver(rows[0]!, { dataTransfer });
    fireEvent.drop(rows[0]!, { dataTransfer });
    expect(within(titles()[0]!).getByRole("button", { name: "Edit the title of step 1: Tighten the draft to one page" })).toBeInTheDocument();
    expect(within(titles()[0]!).queryByText(/^after/)).not.toBeInTheDocument();
    expect(within(titles()[3]!).getByText("after 2 and 3")).toBeInTheDocument();
  });

  it("asks for changes with what the person wrote", async () => {
    const user = await open();
    await user.click(screen.getByRole("button", { name: "Ask for changes" }));
    await user.type(screen.getByRole("textbox", { name: "What should change" }), "Skip the action items.");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toMatchObject({ answer: { kind: "changes", text: "Skip the action items." } });
    expect(await screen.findByText("Changes asked")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Changes asked/ }));
    expect(screen.getByText("Skip the action items.")).toBeInTheDocument();
    expect(planInEngine().state).toEqual({ state: "changes_asked", text: "Skip the action items." });
  });

  it("drops the plan", async () => {
    const user = await open();
    await user.click(screen.getByRole("button", { name: "Drop" }));
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toMatchObject({ answer: { kind: "drop" } });
    expect(await screen.findByText("Dropped")).toBeInTheDocument();
  });

  it("says under the buttons what the engine could not do, and stays as it was", async () => {
    const user = await open();
    const original = env.engine.call.bind(env.engine);
    vi.spyOn(env.engine, "call").mockImplementation(((method: MethodName, params: never, options?: never) =>
      method === "team.plan_answer" ? Promise.reject(new EngineError({ code: "invalid", message: "The helper writer is not in the team any more." })) : original(method, params, options)) as typeof env.engine.call);
    await user.click(screen.getByRole("button", { name: "Start" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The helper writer is not in the team any more.");
    expect(screen.getByRole("button", { name: "Start" })).toBeEnabled();
  });
});

describe("an answered plan", () => {
  const steps: PlanStep[] = [
    { title: "Read the code", helper: "reader", effort: "low", after: [], detail: "Only the billing module." },
    { title: "Make the change", helper: "builder", effort: null, after: [1], detail: null },
  ];
  const item = (state: PlanState): Item => ({
    id: "plan-1",
    thread_id: "t-x",
    turn_id: "turn-1",
    seq: 1,
    status: "completed",
    created_at: 0,
    completed_at: 1,
    parent_id: null,
    kind: { type: "team_plan", steps, note: "Two steps.", state, limit: null },
  });

  it("is one line that opens to its steps, who has each, and how it was answered", async () => {
    render(<TeamPlanCard item={item({ state: "started" })} />);
    const line = screen.getByRole("button", { name: /^Plan · 2 steps · one at a time ?Started$/ });
    expect(line).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("list", { name: "Steps" })).not.toBeInTheDocument();
    await userEvent.click(line);
    expect(screen.getByText("Two steps.")).toBeInTheDocument();
    const rows = within(screen.getByRole("list", { name: "Steps" })).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText("reader · low")).toBeInTheDocument();
    expect(within(rows[0]!).getByText("Only the billing module.")).toBeInTheDocument();
    expect(within(rows[1]!).getByText("after 1")).toBeInTheDocument();
    expect(screen.getAllByRole("button")).toEqual([line]);
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("stops at the person's limit and goes on at their word, with what each step used", async () => {
    const rec = env.engine.data.threads.get(TEAM_MAIN_THREAD_ID)!;
    const it = rec.items.find((i) => i.id === TEAM_PLAN_ITEM_ID)!;
    if (it.kind.type !== "team_plan") throw new Error("not a plan");
    it.kind.state = { state: "started" };
    it.kind.limit = { percent: 5, each: 5, used: 6, paused: true, meters: [] };
    const run = env.engine.data.threads.get(TEAM_HELPER_THREAD_IDS.finished)!;
    run.thread.helper!.plan = { item_id: TEAM_PLAN_ITEM_ID, step: 2 };
    run.turns[0]!.usage = { input_tokens: 10, output_tokens: 10, cached_input_tokens: 0, context_used: null, context_window: null, cost_usd: 1.25 };
    await loadThreads(null, true);
    const user = await open();
    expect(screen.getByRole("button", { name: /Stopped at your limit/ })).toBeInTheDocument();
    render(<NeedsYouBar threadId={TEAM_MAIN_THREAD_ID} />);
    expect(screen.getByText("The plan has used what you allow one plan")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Stopped at your limit/ }));
    expect(await screen.findByText(/Used so far: .*step 2 \$1\.25/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Go on, up to 11%" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /Go on/ })).not.toBeInTheDocument());
    expect(answers()).toEqual([{ thread_id: TEAM_MAIN_THREAD_ID, item_id: TEAM_PLAN_ITEM_ID, answer: { kind: "go_on" } }]);
    expect(screen.getByText(/6% of a subscription's week, of the 11% you allow/)).toBeInTheDocument();
    expect(screen.queryByText("The plan has used what you allow one plan")).not.toBeInTheDocument();
  });

  it("shows what the person asked to change, and says when it was dropped", async () => {
    const { unmount } = render(<TeamPlanCard item={item({ state: "changes_asked", text: "Do it in one step." })} />);
    await userEvent.click(screen.getByRole("button", { name: /Changes asked/ }));
    expect(screen.getByText("Do it in one step.")).toBeInTheDocument();
    unmount();
    render(<TeamPlanCard item={item({ state: "dropped" })} />);
    expect(screen.getByText("Dropped")).toBeInTheDocument();
  });

  it("can be found by its steps, helpers and note, and a proposed one says the agent waits", () => {
    const text = itemText(item({ state: "changes_asked", text: "One step." }));
    for (const word of ["Read the code", "builder", "Two steps.", "Only the billing module.", "One step."]) expect(text).toContain(word);
    expect(workingLabel(item({ state: "proposed" }))).toEqual({ label: "Waiting for you", quiet: false });
    expect(workingLabel(item({ state: "started" })).label).toBe("Working");
  });
});

describe("Hands-off and Fine-tune", () => {
  const Picker = () => {
    const thread = useThread(TEAM_MAIN_THREAD_ID);
    return thread ? <PlansPicker thread={thread} /> : null;
  };
  const openWithPicker = async () => {
    const user = await open();
    render(<TooltipProvider><Picker /></TooltipProvider>);
    return user;
  };
  const pick = async (user: Awaited<ReturnType<typeof open>>, from: string, to: string) => {
    await user.click(await screen.findByRole("button", { name: `Plans: ${from}` }));
    await user.click(within(await screen.findByRole("listbox", { name: "Plans" })).getByRole("option", { name: new RegExp(to) }));
  };
  const mode = () => env.engine.data.projects.find((p) => p.id === PROJECT_IDS.notes)!.setup.plans;

  it("turning Hands-off on starts the plan that waits, as the person has it", async () => {
    const user = await openWithPicker();
    await user.click(screen.getByRole("button", { name: "Remove List the action items still open" }));
    await pick(user, "Fine-tune", "Hands-off");
    expect(await screen.findByRole("button", { name: "Plans: Hands-off" })).toBeInTheDocument();
    expect(mode()).toBe("hands_off");
    await waitFor(() => expect(planInEngine().state).toEqual({ state: "started" }));
    expect(planInEngine().steps).toHaveLength(3);
  });

  it("starts the next plan by itself in Hands-off, and holds it in Fine-tune", async () => {
    const user = await openWithPicker();
    const plan = async (n: number) => {
      await env.engine.call("turns.start", { thread_id: TEAM_MAIN_THREAD_ID, input: [{ type: "text", text: "Make a plan" }], model: null, effort: null, mode: null });
      const plans = () => env.engine.data.threads.get(TEAM_MAIN_THREAD_ID)!.items.filter((i) => i.kind.type === "team_plan");
      await waitFor(() => expect(plans()).toHaveLength(n));
      const k = plans().at(-1)!.kind;
      return k.type === "team_plan" ? k.state.state : null;
    };
    await pick(user, "Fine-tune", "Hands-off");
    await waitFor(() => expect(planInEngine().state).toEqual({ state: "started" }));
    expect(await plan(2)).toBe("started");
    await pick(user, "Hands-off", "Fine-tune");
    await waitFor(() => expect(mode()).toBe("fine_tune"));
    expect(await plan(3)).toBe("proposed");
  });

  it("keeps the person's changes to a plan while its card is away", async () => {
    await loadProjects();
    await loadThreadDetail(TEAM_MAIN_THREAD_ID);
    const user = userEvent.setup();
    const first = render(<TooltipProvider><Card /></TooltipProvider>);
    await user.click(await screen.findByRole("button", { name: "Remove List the action items still open" }));
    first.unmount();
    render(<TooltipProvider><Card /></TooltipProvider>);
    expect(titles()).toHaveLength(3);
  });
});

describe("around the plan", () => {
  it("the strip above the message box says a plan waits, until it is answered", async () => {
    await loadThreadDetail(TEAM_MAIN_THREAD_ID);
    render(<NeedsYouBar threadId={TEAM_MAIN_THREAD_ID} />);
    expect(await screen.findByText("The plan is waiting for you")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show" })).toBeInTheDocument();
    await act(() => env.engine.call("team.plan_answer", { thread_id: TEAM_MAIN_THREAD_ID, item_id: TEAM_PLAN_ITEM_ID, answer: { kind: "drop" } }));
    await waitFor(() => expect(screen.queryByText("The plan is waiting for you")).not.toBeInTheDocument());
  });

  it("the mock refuses a second answer and a step that waits for a later one", async () => {
    const bad: PlanStep[] = [{ title: "a", helper: "writer", effort: null, after: [2], detail: null }, { title: "b", helper: "writer", effort: null, after: [], detail: null }];
    await expect(env.engine.call("team.plan_answer", { thread_id: TEAM_MAIN_THREAD_ID, item_id: TEAM_PLAN_ITEM_ID, answer: { kind: "start", steps: bad } })).rejects.toThrow(/before it/);
    await env.engine.call("team.plan_answer", { thread_id: TEAM_MAIN_THREAD_ID, item_id: TEAM_PLAN_ITEM_ID, answer: { kind: "drop" } });
    await expect(env.engine.call("team.plan_answer", { thread_id: TEAM_MAIN_THREAD_ID, item_id: TEAM_PLAN_ITEM_ID, answer: { kind: "drop" } })).rejects.toThrow(/already/);
  });

  it("the mock's agent proposes a plan when asked for one in a thread with a team", async () => {
    await env.engine.call("turns.start", { thread_id: TEAM_MAIN_THREAD_ID, input: [{ type: "text", text: "Make a plan for the newsletter" }], model: null, effort: null, mode: null });
    await waitFor(() => {
      const plans = env.engine.data.threads.get(TEAM_MAIN_THREAD_ID)!.items.filter((i) => i.kind.type === "team_plan");
      expect(plans).toHaveLength(2);
      const k = plans[1]!.kind;
      expect(k.type === "team_plan" && k.state.state === "proposed" && k.steps.every((s) => ["researcher", "writer"].includes(s.helper))).toBe(true);
    });
  });
});

describe("the bar at the top of a helper's thread", () => {
  it("says whose helper it is, with the way back", async () => {
    await loadThreads(null);
    const user = userEvent.setup();
    render(<HelperThreadBar threadId={TEAM_HELPER_THREAD_IDS.working} />);
    const bar = await screen.findByRole("note", { name: "Helper thread" });
    expect(bar).toHaveTextContent("Helper researcher · Collect last week's meeting notes · working for Main");
    await user.click(within(bar).getByRole("link", { name: "Back to Main" }));
    expect(window.location.hash).toBe(`#/t/${TEAM_MAIN_THREAD_ID}`);
  });

  it("shows the branch of a helper with a worktree of its own, and nothing for any other thread", async () => {
    await loadThreads(null);
    const rec = env.engine.data.threads.get(TEAM_HELPER_THREAD_IDS.working)!;
    rec.thread.workspace = { kind: "worktree", path: "/wt/h", branch: "pp/helper-collect", base_branch: "main" };
    await act(() => loadThreads(null));
    const { unmount } = render(<HelperThreadBar threadId={TEAM_HELPER_THREAD_IDS.working} />);
    expect(await screen.findByText("pp/helper-collect")).toBeInTheDocument();
    unmount();
    const { container } = render(<HelperThreadBar threadId={TEAM_MAIN_THREAD_ID} />);
    expect(container).toBeEmptyDOMElement();
  });
});
