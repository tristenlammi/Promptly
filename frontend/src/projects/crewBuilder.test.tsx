// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { projectsApi, type Agent, type Ask, type CrewInfo, type CrewMember, type CrewModel, type CrewTemplate, type Job, type Judged } from "@/api/projects";

import { below, CrewBuilder, depthOf, headsFor, MAX_DEPTH, mayHaveReports, nodesFrom, removeNode, treeProblem, type Node } from "./crewBuilder";
import { CrewMap, CrewPanel, mapMembers, memberWork } from "./crewPanel";
import { jobTree } from "./crewWords";
import { CrewSetup, isTree, loadMode, saveMode, SavedTeams } from "./crewSetup";
import { DecisionCard } from "./decisions";
import { ProposalContext, proposedMembers } from "./proposal";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const judged: Judged = { ok: true, why: null, code: null, name: "x", tools: "yes", context: 128000, price: { input_micros_per_mtok: 1_000_000, output_micros_per_mtok: 2_000_000 } };
const model = (id: string, name: string): CrewModel => ({ provider_id: "p", provider_name: "OpenRouter", model_id: id, name, context: 128000, tools: "yes", price: judged.price, roles: { builder: judged, adviser: judged } });
const m = (key: string, role: CrewMember["role"], parent: string | null = null, over: Partial<CrewMember> = {}): CrewMember => ({ key, parent, role, fallback: false, provider_id: "p", model_id: `m/${key}`, note: "", good_at: "", prompt: "", ...over });
const TREE: CrewMember[] = [m("lead", "orchestrator"), m("head", "builder"), m("under", "builder", "head", { prompt: "Write tests first." }), m("help", "scout", "under"), m("scout", "scout")];
const info = (members: CrewMember[]): CrewInfo => ({
  members,
  has_crew: members.length > 0,
  roles: ["orchestrator", "builder", "scout", "reviewer", "adviser"],
  tool_roles: ["orchestrator", "builder", "scout", "reviewer"],
  models: ["lead", "head", "under", "help", "scout", "spare"].map((k) => model(`m/${k}`, `Model ${k}`)),
  suggestion: [m("lead", "orchestrator"), m("head", "builder")],
  scores: [],
  max_at_once: 4,
});

let host: HTMLDivElement | null = null;
let root: Root | null = null;
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  host?.remove();
  host = null;
  root = null;
  try {
    window.localStorage.clear();
  } catch {
    // nothing to clear
  }
});
async function mount(el: React.ReactElement) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  // (The crew setup asks for the saved teams: here it is given none, and never reaches a server.)
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async () => [] } } });
  qc.setQueryData(["projects", "crew-templates"], []);
  await act(async () => root?.render(<QueryClientProvider client={qc}>{el}</QueryClientProvider>));
  return host;
}
const click = async (el: Element | null | undefined) => act(async () => (el as HTMLElement).click());
const all = (el: HTMLElement, id: string) => Array.from(el.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`));

describe("the crew as a tree", () => {
  const nodes = nodesFrom(TREE);
  it("knows how deep each member is, who is under whom and who may have reports", () => {
    expect(depthOf(nodes, "head")).toBe(1);
    expect(depthOf(nodes, "help")).toBe(3);
    expect(below(nodes, "head").map((n) => n.key)).toEqual(["under", "help"]);
    const by = (k: string) => nodes.find((n) => n.key === k) as Node;
    expect(mayHaveReports(nodes, by("head"))).toBe(true);
    // A scout never has reports, and nobody at the deepest level does.
    expect(mayHaveReports(nodes, by("scout"))).toBe(false);
    expect(mayHaveReports(nodes, by("help"))).toBe(false);
    expect(mayHaveReports(nodes, null)).toBe(true);
    expect(MAX_DEPTH).toBe(3);
  });

  it("says what is wrong in plain words, the way the server does", () => {
    expect(treeProblem(nodes)).toBeNull();
    expect(treeProblem(nodesFrom([...TREE, m("deep", "scout", "help")]))).toMatch(/Only a builder can have members|at most 3 levels/);
    expect(treeProblem(nodesFrom([m("lead", "orchestrator"), m("s", "scout"), m("b", "builder", "s")]))).toBe("Only a builder can have members reporting to it.");
    expect(treeProblem(nodesFrom([m("lead", "orchestrator"), m("b", "builder", "nobody")]))).toMatch(/isn't in the crew/);
    expect(treeProblem(nodesFrom([m("lead", "orchestrator"), ...Array.from({ length: 16 }, (_x, i) => m(`b${i}`, "builder"))]))).toMatch(/at most 16 members/);
  });

  it("removing a head either moves its reports up a level or takes them too", () => {
    expect(removeNode(nodes, "head", "up").map((n) => [n.key, n.parent])).toEqual([["lead", null], ["under", null], ["help", "under"], ["scout", null]]);
    expect(removeNode(nodes, "head", "all").map((n) => n.key)).toEqual(["lead", "scout"]);
  });

  it("offers only heads that keep the tree within its depth, never the member itself or one under it", () => {
    const by = (k: string) => nodes.find((n) => n.key === k) as Node;
    // "under" has a report of its own, so it can sit under the orchestrator or under "head", never under itself.
    expect(headsFor(nodes, by("under")).map((h) => h?.key ?? null)).toEqual([null, "head"]);
    // "head" has two levels under it: only the orchestrator can be its head.
    expect(headsFor(nodes, by("head")).map((h) => h?.key ?? null)).toEqual([null]);
    expect(headsFor(nodes, by("scout")).map((h) => h?.key ?? null)).toEqual([null, "head", "under"]);
  });
});

describe("the crew builder (the map)", () => {
  it("draws the lead on top and each member under its head, with a place to add under any builder that may have reports", async () => {
    const el = await mount(<CrewBuilder info={info(TREE)} busy={false} error={null} onSave={() => undefined} onCancel={() => undefined} />);
    expect(all(el, "build-node")).toHaveLength(5);
    // Under the orchestrator, under "head" and under "under" (the scouts and the deepest level take none).
    expect(all(el, "map-add")).toHaveLength(3);
    expect(el.textContent).toContain("Has your instructions");
  });

  it("opens a member to change its model, job, strengths and instructions, and saves the tree as it stands", async () => {
    const onSave = vi.fn();
    const el = await mount(<CrewBuilder info={info(TREE)} busy={false} error={null} onSave={onSave} onCancel={() => undefined} />);
    await click(all(el, "build-node")[2]);
    const editor = el.querySelector('[data-testid="node-editor"]') as HTMLElement;
    expect(editor.textContent).toContain("Your instructions for it");
    expect(editor.textContent).toContain("they can't change its tools, budget or rules");
    // Only models this person may use are on offer.
    expect(Array.from(editor.querySelectorAll("#node-model option")).map((o) => o.textContent)).toEqual(["lead", "head", "under", "help", "scout", "spare"].map((k) => `Model ${k} (OpenRouter)`));
    await click(el.querySelector('[data-testid="crew-save"]'));
    const saved = onSave.mock.calls[0][0] as CrewMember[];
    expect(saved.map((x) => [x.key, x.parent])).toEqual([["lead", null], ["head", null], ["under", "head"], ["help", "under"], ["scout", null]]);
    expect(saved[2].prompt).toBe("Write tests first.");
  });

  it("asks what becomes of a head's reports before removing it", async () => {
    const onSave = vi.fn();
    const el = await mount(<CrewBuilder info={info(TREE)} busy={false} error={null} onSave={onSave} onCancel={() => undefined} />);
    // Removing is in the member's own panel: open "head" (the second node), then remove it.
    await click(all(el, "build-node")[1]);
    await click(el.querySelector('[aria-label="Remove Builder 1"]'));
    const ask = el.querySelector('[data-testid="remove-head"]') as HTMLElement;
    expect(ask.textContent).toContain("2 members report to Builder 1. What should happen to them?");
    await click(Array.from(ask.querySelectorAll("button")).find((b) => b.textContent === "Move them up a level"));
    await click(el.querySelector('[data-testid="crew-save"]'));
    expect((onSave.mock.calls[0][0] as CrewMember[]).map((x) => [x.key, x.parent])).toEqual([["lead", null], ["under", null], ["help", "under"], ["scout", null]]);
  });
});

describe("a member is one named agent", () => {
  const type = async (input: HTMLInputElement, value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

  it("a node shows the member's name as its main line, its role above and its model below", async () => {
    const named = TREE.map((x) => (x.key === "head" ? { ...x, name: "API builder", good_at: "the server" } : x));
    const el = await mount(<CrewBuilder info={info(named)} busy={false} error={null} onSave={() => undefined} onCancel={() => undefined} />);
    const node = all(el, "build-node")[1];
    expect(node.querySelector('[data-testid="node-name"]')?.textContent).toBe("API builder");
    expect(node.querySelector('[data-testid="node-model"]')?.textContent).toBe("Model head");
    expect(node.textContent).toMatch(/^Builder · leads 1API builderModel headthe server/);
    // The ones with no name yet are given one each: nobody is shown as just its model.
    expect(all(el, "node-name").map((n) => n.textContent)).toEqual(["Orchestrator", "API builder", "Builder 1", "Scout 1", "Scout 2"]);
  });

  it('"+ Add" names the new member, the panel starts with its name, and the same model can be several members', async () => {
    const onSave = vi.fn();
    // Two builders on the very same model, and a third added under the orchestrator.
    const twins = [m("lead", "orchestrator"), m("one", "builder", null, { model_id: "m/head" }), m("two", "builder", null, { model_id: "m/head" })];
    const el = await mount(<CrewBuilder info={info(twins)} busy={false} error={null} onSave={onSave} onCancel={() => undefined} />);
    expect(el.querySelector('[data-testid="crew-problem"]')).toBeNull();
    // (The orchestrator's own "+ Add" is the last one: it sits at the end of the row under it.)
    await click(all(el, "map-add").at(-1));
    const editor = el.querySelector('[data-testid="node-editor"]') as HTMLElement;
    const name = editor.querySelector("#node-name") as HTMLInputElement;
    expect(name.value).toBe("Builder 3");
    // Name is the first field; what it is used for is one optional line.
    expect(Array.from(editor.querySelectorAll("label")).map((l) => (l.textContent ?? "").replace(/\s*\(.*$/, ""))).toEqual(["Name", "Model", "Its job", "Use it for", "Your instructions for it", "Reports to"]);
    // A name another member has is said, in plain words, and can't be saved.
    await type(name, "builder 1");
    expect(el.querySelector('[data-testid="crew-problem"]')?.textContent).toBe('Two members are both called "builder 1". Give each member a name of its own.');
    expect((el.querySelector('[data-testid="crew-save"]') as HTMLButtonElement).disabled).toBe(true);
    await type(name, "Tests builder");
    expect(all(el, "node-name").map((n) => n.textContent)).toEqual(["Orchestrator", "Builder 1", "Builder 2", "Tests builder"]);
    await click(el.querySelector('[data-testid="crew-save"]'));
    const saved = onSave.mock.calls[0][0] as CrewMember[];
    expect(saved.map((x) => [x.name, x.role, x.model_id])).toEqual([["Orchestrator", "orchestrator", "m/lead"], ["Builder 1", "builder", "m/head"], ["Builder 2", "builder", "m/head"], ["Tests builder", "builder", "m/lead"]]);
  });

  it("a made-up name follows a change of job, and a member's notebook is shown to its owner", async () => {
    const el = await mount(<CrewBuilder info={info([m("lead", "orchestrator"), m("one", "builder", null, { notebook: "I own api.py. Tabs." }), m("two", "builder", null, { name: "Docs writer" })])} busy={false} error={null} onSave={() => undefined} onCancel={() => undefined} />);
    const setRole = async (role: string) =>
      act(async () => {
        const select = el.querySelector("#node-role") as HTMLSelectElement;
        select.value = role;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
    await click(all(el, "build-node")[1]);
    expect(el.querySelector('[data-testid="node-notebook"]')?.textContent).toContain("I own api.py. Tabs.");
    await setRole("scout");
    expect((el.querySelector("#node-name") as HTMLInputElement).value).toBe("Scout 1");
    await click(all(el, "build-node")[2]);
    expect(el.querySelector('[data-testid="node-notebook"]')).toBeNull();
    await setRole("scout");
    expect((el.querySelector("#node-name") as HTMLInputElement).value).toBe("Docs writer");
  });
});

describe("two ways to set a crew up", () => {
  it("starts simple, remembers the choice for the project, and a crew with levels is only changed on the map", async () => {
    expect(isTree(TREE)).toBe(true);
    expect(isTree(TREE.filter((x) => !x.parent))).toBe(false);
    expect(loadMode("p1")).toBeNull();
    saveMode("p1", "advanced");
    expect(loadMode("p1")).toBe("advanced");
    const flat = await mount(<CrewSetup projectId="p2" info={info([])} busy={false} error={null} onSave={() => undefined} onCancel={() => undefined} />);
    expect(flat.querySelector('[data-testid="crew-picker"]')).not.toBeNull();
    await click(flat.querySelector('[data-testid="crew-mode-advanced"]'));
    expect(flat.querySelector('[data-testid="crew-builder"]')).not.toBeNull();
    expect(loadMode("p2")).toBe("advanced");
    await act(async () => root?.unmount());
    root = null;
    const tree = await mount(<CrewSetup projectId="p3" info={info(TREE)} busy={false} error={null} onSave={() => undefined} onCancel={() => undefined} />);
    expect(tree.querySelector('[data-testid="crew-builder"]')).not.toBeNull();
    expect((tree.querySelector('[data-testid="crew-mode-simple"]') as HTMLButtonElement).disabled).toBe(true);
  });

  it("opens the way that was asked for the first time", async () => {
    const el = await mount(<CrewSetup projectId="p4" initial="advanced" info={info([])} busy={false} error={null} onSave={() => undefined} onCancel={() => undefined} />);
    expect(el.querySelector('[data-testid="crew-builder"]')).not.toBeNull();
  });
});

describe("the map in the Crew tab, with levels", () => {
  const job = (over: Partial<Job>): Job =>
    ({ id: "j1", turn_id: "t", n: 1, role: "builder", title: "Build the API", brief: "", files: [], check_command: null, state: "running", reason: null, check: null, check_rounds: 0, sent_back: 0, handovers: 0, rebriefed: 0, stopped_by: null, files_changed: null, review: null, report: null, clean: null, timeline: [], started_at: null, ended_at: null, ...over }) as Job;
  const agent = (over: Partial<Agent>): Agent =>
    ({ id: "a1", turn_id: "t", job_id: "j1", role: "builder", model: { provider_id: "p", model_id: "m/head" }, state: "running", reason: null, now: "Editing api.py", in_copy: true, in_folder: false, tokens: { input: 0, output: 0 }, cost_micros: 20_000, model_calls: 1, handover_from: null, running: true, started_at: null, ended_at: null, ...over }) as Agent;
  const members = mapMembers(nodesFrom(TREE), (x) => `Model ${x.key}`);

  it("draws each member under its head and lights the one that is working, matched by the member it was started as", () => {
    // Two agents on the same model and role: only the member each was started as lights up.
    const jobs = [job({}), job({ id: "j2", n: 2, title: "Write its tests" })];
    const agents = [agent({ member: "head" }), agent({ id: "a2", job_id: "j2", member: "under", model: { provider_id: "p", model_id: "m/head" } })];
    const html = renderToStaticMarkup(<CrewMap members={members} jobs={jobs} agents={agents} onOpenJob={() => undefined} />);
    expect(html.match(/data-testid="map-node"/g)).toHaveLength(5);
    expect(html.match(/data-testid="crew-branch"/g)).toHaveLength(2);
    expect(memberWork(members[1], jobs, agents).job?.n).toBe(1);
    expect(memberWork(members[2], jobs, agents).job?.n).toBe(2);
    expect(memberWork(members[4], jobs, agents).busy).toBe(false);
    // The same tree as a list, for a small screen.
    expect(html.match(/data-testid="map-row"/g)).toHaveLength(5);
    expect(html).toContain('data-testid="crew-map-list"');
  });
  it("lists a head's own jobs under the head's job, one step in", () => {
    const jobs = [job({}), job({ id: "j2", n: 2, title: "Part one", parent: "j1" }), job({ id: "j3", n: 3, title: "Another top job" }), job({ id: "j4", n: 4, title: "Part two", parent: "j1" })];
    expect(jobTree(jobs).map((x) => [x.job.n, x.depth])).toEqual([[1, 0], [2, 1], [4, 1], [3, 0]]);
    // A job whose head isn't in the list is still shown.
    expect(jobTree([jobs[1]]).map((x) => [x.job.n, x.depth])).toEqual([[2, 0]]);
    const html = renderToStaticMarkup(<CrewPanel projectId="p" jobs={jobs} agents={[]} hasCrew members={[]} open={null} onOpen={() => undefined} onTellOrchestrator={() => undefined} />);
    expect(html.match(/data-testid="job-line"[^>]*data-depth="1"/g)).toHaveLength(2);
    const detail = renderToStaticMarkup(<CrewPanel projectId="p" jobs={jobs} agents={[]} hasCrew members={[]} open="j2" onOpen={() => undefined} onTellOrchestrator={() => undefined} />);
    expect(detail).toContain("Part of job 1 (Build the API)");
  });
});

describe("a team the orchestrator proposed", () => {
  const ask: Ask = {
    id: "k1",
    n: 1,
    turn_id: "t",
    title: "The team for this project",
    question: "A backend builder with its own tester, and a scout.",
    options: [
      { label: "Use this team", leads_to: "This crew is saved for the project and the work goes on with it." },
      { label: "Change it", leads_to: "You change the team on the crew map first; what you save is what is used." },
      { label: "Keep it simple", leads_to: "Nothing is saved: the work goes on with the project as it is set up now." },
    ],
    recommended: 0,
    allow_other: false,
    blocks: { everything: true, work: "" },
    meanwhile: "",
    status: "open",
    answer: null,
    auto_at: null,
    created_at: null,
    answered_at: null,
    proposal: {
      tier: { name: "medium", words: "Medium: a mix of prices, or several members working at once." },
      members: [
        { key: "lead", parent: null, role: "orchestrator", provider_id: "p", model_id: "m/lead", name: "Orchestrator", model_name: "Model lead" },
        { key: "api", parent: null, role: "builder", provider_id: "p", model_id: "m/head", name: "API builder", model_name: "Maker: Model head", good_at: "backend code", prompt: "Keep changes small." },
        { key: "tests", parent: "api", role: "builder", provider_id: "p", model_id: "m/head", name: "Tests builder", model_name: "Maker: Model head" },
      ],
    },
  };

  it("shows the team as a tree with a rough cost, and the three answers; nothing on the card saves anything", async () => {
    const onAnswer = vi.fn();
    const change = vi.fn();
    const el = await mount(
      <ProposalContext.Provider value={{ change }}>
        <DecisionCard ask={ask} onAnswer={onAnswer} />
      </ProposalContext.Provider>
    );
    expect(all(el, "proposed-member")).toHaveLength(3);
    const text = el.textContent ?? "";
    expect(text).toContain("The proposed team · 3 members");
    expect(text).toContain("Medium cost");
    // A member: its own name, its job, its model, and what to use it for. The same model can be two members.
    expect(text).toContain("API builder · Builder · Model head · use it for backend code");
    expect(text).toContain("Tests builder · Builder · Model head");
    expect(text).toContain("Its instructions: Keep changes small.");
    expect(text).toContain("Nothing is saved and no work starts until you answer.");
    const button = (label: string) => Array.from(el.querySelectorAll("button")).find((b) => (b.textContent ?? "").includes(label));
    // "Use this team" and "Keep it simple" are answers (the server saves the crew on the first, nothing on the last).
    await click(button("Use this team"));
    expect(onAnswer).toHaveBeenLastCalledWith({ id: "k1", option: 0 });
    await click(button("Keep it simple"));
    expect(onAnswer).toHaveBeenLastCalledWith({ id: "k1", option: 2 });
    // "Change it" and "Open in the crew map" open the map with the team in it: no answer is sent yet.
    await click(button("Change it"));
    await click(button("Open in the crew map"));
    expect(change).toHaveBeenCalledTimes(2);
    expect(onAnswer).toHaveBeenCalledTimes(2);
    expect(proposedMembers(ask).map((m) => [m.key, m.parent, m.role, m.prompt, m.name])).toEqual([["lead", null, "orchestrator", "", "Orchestrator"], ["api", null, "builder", "Keep changes small.", "API builder"], ["tests", "api", "builder", "", "Tests builder"]]);
    // A team proposed before members had names kept the model's name there: it is not taken for the member's.
    const old = { ...ask, proposal: { members: [{ key: "lead", parent: null, role: "orchestrator" as const, provider_id: "p", model_id: "m/lead", name: "Model lead" }] } };
    expect(proposedMembers(old)[0].name).toBe("");
  });

  it("with no map to open, every option is an answer", async () => {
    const onAnswer = vi.fn();
    const el = await mount(<DecisionCard ask={ask} onAnswer={onAnswer} />);
    await click(Array.from(el.querySelectorAll("button")).find((b) => (b.textContent ?? "").includes("Change it")));
    expect(onAnswer).toHaveBeenLastCalledWith({ id: "k1", option: 1 });
    expect(el.querySelector('[data-testid="proposed-open-map"]')).toBeNull();
  });
});

describe("saved teams", () => {
  const team: CrewTemplate = { id: "s1", name: "Backend team", members: TREE, created_at: null };
  it("offers a saved team to start from and the project's crew to save, and says nothing changes until the crew is saved", async () => {
    const onUse = vi.fn();
    const onSave = vi.fn();
    const el = await mount(<SavedTeams templates={[team]} hasCrew busy={false} error={null} said={null} onUse={onUse} onSave={onSave} onDelete={() => undefined} />);
    expect(el.textContent).toContain("Saved teams · 1 saved");
    expect(el.textContent).toContain("Backend team (5 members)");
    expect(el.textContent).toContain("Nothing changes until you save the crew below.");
    const select = el.querySelector("#saved-team") as HTMLSelectElement;
    await act(async () => {
      select.value = "s1";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await click(el.querySelector('[data-testid="saved-team-use"]'));
    expect(onUse).toHaveBeenCalledWith(team);
    // With no team and no crew there is nothing to show.
    await act(async () => root?.unmount());
    root = null;
    const none = await mount(<SavedTeams templates={[]} hasCrew={false} busy={false} error={null} said={null} onUse={onUse} onSave={onSave} onDelete={() => undefined} />);
    expect(none.querySelector('[data-testid="saved-teams"]')).toBeNull();
  });

  it("saves as a team what is in the form right now, unsaved changes and all, and not while something is wrong with it", async () => {
    const kept = vi.spyOn(projectsApi, "saveCrewTemplate").mockResolvedValue({ id: "s9", name: "My team", members: [], created_at: null });
    const listed = vi.spyOn(projectsApi, "crewTemplates").mockResolvedValue([]);
    const onSave = vi.fn();
    const el = await mount(<CrewSetup projectId="p5" info={info(TREE)} busy={false} error={null} onSave={onSave} onCancel={() => undefined} />);
    expect(el.querySelector('[data-testid="saved-team-what"]')?.textContent).toContain("as it is in the form below right now");
    // A change on the map that is not saved to the project: "head" is taken out and its reports move up.
    await click(all(el, "build-node")[1]);
    await click(el.querySelector('[aria-label="Remove Builder 1"]'));
    await click(Array.from((el.querySelector('[data-testid="remove-head"]') as HTMLElement).querySelectorAll("button")).find((b) => b.textContent === "Move them up a level"));
    const name = el.querySelector("#team-name") as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(name, "My team");
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(el.querySelector('[data-testid="saved-team-save"]'));
    expect(kept).toHaveBeenCalledTimes(1);
    const [project, called, members] = kept.mock.calls[0];
    expect([project, called]).toEqual(["p5", "My team"]);
    expect((members ?? []).map((x) => [x.key, x.parent])).toEqual([["lead", null], ["under", null], ["help", "under"], ["scout", null]]);
    expect(onSave).not.toHaveBeenCalled(); // the project's own crew is untouched
    kept.mockRestore();
    listed.mockRestore();
    // A crew that can't be saved can't be kept as a team either, and the reason is said.
    const broken = renderToStaticMarkup(<SavedTeams templates={[]} hasCrew saveWhy="Give one model the orchestrator role." busy={false} error={null} said={null} onUse={() => undefined} onSave={() => undefined} onDelete={() => undefined} />);
    expect(broken).toContain("once this is put right: Give one model the orchestrator role.");
  });
});
