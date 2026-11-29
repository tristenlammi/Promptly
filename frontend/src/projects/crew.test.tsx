import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { crewInfo, type Agent, type CrewInfo, type CrewMember, type CrewModel, type Job, type Judged, type Step, type SummaryJob } from "@/api/projects";

import { AgentCard, AgentView, CostByModel, countOf, CrewColumn, CrewPicker, CrewPrompt, draftFrom, JobLines, membersFrom, ModelChip, SummaryJobs } from "./crew";
import { CrewMap, CrewPanel, mapMembers, memberWork, type MapMember } from "./crewPanel";
import { agentNow, agentOf, costRows, crewCounts, crewLine, crewProblem, fillNames, foldedWords, goodAtIdea, isMadeUpName, jobOutcome, nextName, jobFolds, jobEvidence, jobRouteWords, jobStateWord, modelColour, scoreWords, shortModel, toolsWords } from "./crewWords";
import { EMPTY, NO_AGENT, reduce, reduceAgent } from "./stream";
import { SummaryCard } from "./work";
import { activity, headline, tally } from "./workWords";

const noop = () => undefined;
const draw = (el: ReactElement) => renderToStaticMarkup(el);
const words = (el: ReactElement) =>
  draw(el).replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();

const job = (over: Partial<Job> = {}): Job => ({
  id: "j1",
  turn_id: "t1",
  n: 1,
  role: "builder",
  title: "Add the login form",
  brief: "Please add a login form.",
  files: ["src/login.tsx"],
  check_command: "npm test",
  state: "running",
  reason: null,
  check: null,
  check_rounds: 0,
  sent_back: 0,
  handovers: 0,
  stopped_by: null,
  files_changed: null,
  review: null,
  report: null,
  clean: null,
  timeline: [],
  started_at: null,
  ended_at: null,
  ...over,
});
const agent = (over: Partial<Agent> = {}): Agent => ({
  id: "a1",
  turn_id: "t1",
  job_id: "j1",
  role: "builder",
  model: { provider_id: "p", model_id: "deepseek/deepseek-chat" },
  state: "running",
  reason: null,
  now: "Editing src/login.tsx",
  in_copy: true,
  in_folder: false,
  tokens: { input: 1200, output: 300 },
  cost_micros: 4200,
  model_calls: 3,
  handover_from: null,
  running: true,
  started_at: null,
  ended_at: null,
  ...over,
});
const judged = (over: Partial<Judged> = {}): Judged => ({ ok: true, why: null, code: null, name: "x", tools: "yes", context: 128000, price: { input_micros_per_mtok: 3_000_000, output_micros_per_mtok: 15_000_000 }, ...over });
const model = (id: string, name: string, over: Partial<CrewModel> = {}): CrewModel => ({
  provider_id: "p",
  provider_name: "OpenRouter",
  model_id: id,
  name,
  context: 128000,
  tools: "yes",
  price: { input_micros_per_mtok: 3_000_000, output_micros_per_mtok: 15_000_000 },
  roles: { builder: judged(), adviser: judged() },
  ...over,
});
const INFO: CrewInfo = {
  members: [],
  has_crew: false,
  roles: ["orchestrator", "builder", "scout", "reviewer", "adviser"],
  tool_roles: ["orchestrator", "builder", "scout", "reviewer"],
  models: [
    model("anthropic/claude-sonnet", "Claude Sonnet"),
    model("deepseek/deepseek-chat", "DeepSeek Chat", { price: { input_micros_per_mtok: 270_000, output_micros_per_mtok: 1_100_000 }, tools: "checked" }),
    model("old/no-tools", "Old Model", { tools: "no", roles: { builder: judged({ ok: false, why: "Old Model can't use tools, so it can't be the builder. It can still be an adviser, which only reads and writes words.", code: "no_tools", tools: "no" }), adviser: judged({ tools: "no" }) } }),
  ],
  suggestion: [
    { role: "orchestrator", fallback: false, provider_id: "p", model_id: "anthropic/claude-sonnet", note: "", good_at: "" },
    { role: "builder", fallback: false, provider_id: "p", model_id: "deepseek/deepseek-chat", note: "", good_at: "" },
    { role: "builder", fallback: true, provider_id: "p", model_id: "anthropic/claude-sonnet", note: "", good_at: "" },
  ],
  scores: [{ provider_id: "p", model_id: "deepseek/deepseek-chat", role: "builder", enough: true, need: 10, jobs: 12, clean: 9, clean_share: 0.75 }],
  max_at_once: 4,
};

describe("a model's colour and name", () => {
  it("is the same for the same model every time, and differs between models", () => {
    expect(modelColour("deepseek/deepseek-chat")).toBe(modelColour("deepseek/deepseek-chat"));
    const colours = new Set(["deepseek/deepseek-chat", "anthropic/claude-sonnet", "google/gemini-pro", "openai/gpt-5"].map(modelColour));
    expect(colours.size).toBeGreaterThan(1);
    expect(shortModel("anthropic/claude-sonnet")).toBe("claude-sonnet");
    const html = draw(<ModelChip modelId="deepseek/deepseek-chat" />);
    expect(html).toContain(`background-color:${modelColour("deepseek/deepseek-chat")}`);
    expect(html).toContain("deepseek-chat");
  });
});

describe("what a job's line says", () => {
  it("is taken from the job's record, in plain words", () => {
    expect(jobStateWord("sent_back")).toBe("Sent back");
    expect(jobEvidence(job({ state: "checked" }))).toMatch(/check passed in its own copy.*turn to land/);
    expect(jobEvidence(job({ state: "sent_back", reason: "Sent back: it changed the same lines as other work that landed first (src/a.ts)." }))).toMatch(/same lines/);
    const landed = jobEvidence(job({ state: "landed", check: { passed: true, combined: true, after_last_change: true }, files_changed: [{ path: "a", change: "modified" }], sent_back: 1 }));
    expect(landed).toMatch(/Landed in your folder. Promptly's check passed on it together with the other work. 1 file changed. Sent back once first./);
    expect(jobEvidence(job({ state: "landed", check_command: null }))).toMatch(/Not checked: this job had no check/);
    expect(jobEvidence(job({ state: "failed", reason: "Its check did not pass." }))).toBe("Its check did not pass.");
    expect(jobEvidence(job({ role: "scout", state: "done" }))).toMatch(/changed nothing/);
  });

  it("the lines show state, role, model and what shows the work, and change with the job", () => {
    const jobs = [job(), job({ id: "j2", n: 2, title: "Write the tests", state: "landed", check: { passed: true }, files_changed: [] })];
    const agents = [agent(), agent({ id: "a2", job_id: "j2", state: "done", model: { provider_id: "p", model_id: "google/gemini-pro" } })];
    const text = words(<JobLines jobs={jobs} agents={agents} onOpen={noop} />);
    expect(text).toMatch(/2 jobs · states are set by Promptly/);
    expect(text).toMatch(/Job 1 Working Builder deepseek-chat Add the login form Working\./);
    expect(text).toMatch(/Job 2 Landed Builder gemini-pro Write the tests Landed in your folder\. Promptly's check passed\./);
    const html = draw(<JobLines jobs={jobs} agents={agents} onOpen={noop} />);
    expect(html.match(/data-testid="job-line"/g)).toHaveLength(2);
    expect(html).toContain('data-state="landed"');
    expect(draw(<JobLines jobs={[]} agents={[]} />)).toBe("");
  });

  it("a job handed to another model shows the model that has it now", () => {
    const agents = [agent({ state: "handed_over" }), agent({ id: "a2", handover_from: "a1", model: { provider_id: "p", model_id: "google/gemini-pro" } })];
    expect(agentOf(job(), agents)?.id).toBe("a2");
    expect(agentNow(agents[0], job())).toBe("Handed to another model");
  });
});

describe("the crew column", () => {
  it("shows a card per agent with its model, what it is doing now and what it has cost", () => {
    const text = words(<AgentCard agent={agent()} job={job()} />);
    expect(text).toMatch(/Builder · job 1/);
    expect(text).toMatch(/deepseek-chat Add the login form Editing src\/login\.tsx under \$0\.01 · 1,500 tokens · works in its own copy/);
    expect(draw(<AgentCard agent={agent()} job={job()} />)).toContain(`border-left:3px solid ${modelColour("deepseek/deepseek-chat")}`);
    const column = words(<CrewColumn jobs={[job()]} agents={[agent(), agent({ id: "a9", turn_id: "older" })]} hasCrew onOpen={noop} onSetUp={noop} />);
    expect(column).toMatch(/Crew · 1 working/);
    expect(column).toMatch(/Change the crew/);
    expect(draw(<CrewColumn jobs={[job()]} agents={[agent(), agent({ id: "a9", turn_id: "older" })]} hasCrew />).match(/data-testid="agent-card"/g)).toHaveLength(1);
  });

  it("says what a crew is when there is none, and never sets one up by itself", () => {
    expect(words(<CrewColumn jobs={[]} agents={[]} hasCrew={false} onSetUp={noop} />)).toMatch(/works with one model.*Set up a crew|Set up a crew.*works with one model/);
    expect(words(<CrewPrompt onSetUp={noop} onDismiss={noop} />)).toMatch(/Put a crew on this project\..*Simple setup Advanced: the crew map Not now/);
  });
});

describe("choosing the crew", () => {
  it("a draft and the list sent to the server are the same thing two ways", () => {
    const d = draftFrom(INFO.suggestion);
    expect(d.roles).toEqual({ "p|anthropic/claude-sonnet": ["orchestrator"], "p|deepseek/deepseek-chat": ["builder"] });
    expect(d.fallbacks).toEqual({ builder: "p|anthropic/claude-sonnet" });
    // Every member sent has a name of its own: a blank one is given the next free name of its kind.
    expect(membersFrom(d)).toEqual(INFO.suggestion.map((m, i) => ({ ...m, name: ["Orchestrator", "Builder 1", "Builder fallback"][i] })));
    // A fallback for a role nobody has is dropped rather than sent.
    expect(membersFrom({ roles: { "p|x": ["orchestrator"] }, counts: {}, kept: {}, notes: {}, goodAt: {}, fallbacks: { scout: "p|x" } })).toHaveLength(1);
  });

  it("the simple setup says how many: each one is a member of its own, and the ones there were stay who they are", () => {
    const k = "p|deepseek/deepseek-chat";
    const saved: CrewMember[] = [
      { key: "k1", role: "orchestrator", fallback: false, provider_id: "p", model_id: "anthropic/claude-sonnet", name: "Orchestrator", note: "" },
      { key: "k2", role: "builder", fallback: false, provider_id: "p", model_id: "deepseek/deepseek-chat", name: "UI builder", note: "", prompt: "Keep it plain." },
      { key: "k3", role: "builder", fallback: false, provider_id: "p", model_id: "deepseek/deepseek-chat", name: "Builder 2", note: "" },
    ];
    const d = draftFrom(saved);
    expect(d.roles[k]).toEqual(["builder"]);
    expect(countOf(d, k, "builder")).toBe(2);
    expect(countOf(d, k, "scout")).toBe(0);
    // Four builders on the one model: the two there were keep their key, name and instructions, two more get names.
    const four = membersFrom({ ...d, counts: { ...d.counts, [k]: { builder: 4 } } });
    expect(four.filter((m) => m.role === "builder").map((m) => [m.key, m.name, m.prompt])).toEqual([["k2", "UI builder", "Keep it plain."], ["k3", "Builder 2", undefined], [undefined, "Builder 1", undefined], [undefined, "Builder 3", undefined]]);
    expect(crewProblem(four)).toBeNull();
    // One fewer takes the last one away; there is always one orchestrator, and never more than eight of a kind on a model.
    expect(membersFrom({ ...d, counts: { [k]: { builder: 1 } } }).filter((m) => m.role === "builder").map((m) => m.name)).toEqual(["UI builder"]);
    expect(countOf({ ...d, counts: { "p|anthropic/claude-sonnet": { orchestrator: 5 }, [k]: { builder: 99 } } }, "p|anthropic/claude-sonnet", "orchestrator")).toBe(1);
    expect(countOf({ ...d, counts: { [k]: { builder: 99 } } }, k, "builder")).toBe(8);
    const html = draw(<CrewPicker info={{ ...INFO, has_crew: true, members: saved, suggestion: [], max_at_once: 8 }} busy={false} error={null} onSave={noop} onCancel={noop} />);
    expect(html).toContain('data-testid="crew-count-builder"');
    expect(html).not.toContain('data-testid="crew-count-orchestrator"');
    const text = words(<CrewPicker info={{ ...INFO, has_crew: true, members: saved, suggestion: [], max_at_once: 4, uses_docker: true }} busy={false} error={null} onSave={noop} onCancel={noop} />);
    expect(text).toMatch(/How many builders on this model .* 2 work at the same time, each on one job\./);
    expect(text).toMatch(/does one job at a time: a job for a busy one waits for it\. At most 4 work at the same time in a project that uses Docker\./);
    expect(text).toMatch(/Builder: 2 × DeepSeek Chat/);
    expect(text).toMatch(/Use it for/);
    expect(text).not.toMatch(/Good at/);
  });

  it("names: the next free one of a kind, each member's own, and a made-up one follows the job", () => {
    expect(nextName([], "builder")).toBe("Builder 1");
    expect(nextName(["Builder 1", "builder 2", "UI builder"], "builder")).toBe("Builder 3");
    expect(nextName([], "orchestrator")).toBe("Orchestrator");
    expect(nextName(["Scout fallback"], "scout", true)).toBe("Scout fallback 2");
    const m = (role: CrewMember["role"], name = "", fallback = false): CrewMember => ({ role, fallback, provider_id: "p", model_id: "a", note: "", name });
    expect(fillNames([m("orchestrator"), m("builder"), m("builder", "Builder 1"), m("builder"), m("builder", "", true)]).map((x) => x.name)).toEqual(["Orchestrator", "Builder 2", "Builder 1", "Builder 3", "Builder fallback"]);
    expect(isMadeUpName("Builder 12", "builder")).toBe(true);
    expect(isMadeUpName("UI builder", "builder")).toBe(false);
    // The same model twice in a role is fine now; the same name twice is not, whatever the letters' case.
    expect(crewProblem([m("orchestrator", "Lead"), m("builder", "One"), m("builder", "Two")])).toBeNull();
    expect(crewProblem([m("orchestrator", "Lead"), m("builder", "Maker"), m("builder", "maker")])).toBe('Two members are both called "maker". Give each member a name of its own.');
    expect(crewProblem([m("orchestrator", "Lead"), m("builder", "x".repeat(41))])).toMatch(/at most 40 letters/);
    expect(crewProblem([m("orchestrator", "Lead"), ...Array.from({ length: 16 }, (_x, i) => m("builder", `B${i}`))])).toMatch(/at most 16 members/);
    // A server from before names sends the model's name there: it is never taken for the member's own.
    expect(crewInfo({ ...INFO, members: [{ ...m("builder", "DeepSeek Chat") }] }).members[0].name).toBe("");
    expect(crewInfo({ ...INFO, members: [{ ...m("builder", "UI builder"), model_name: "DeepSeek Chat" }] }).members[0].name).toBe("UI builder");
  });

  it("says in plain words what a crew still needs", () => {
    const m = (role: CrewMember["role"], id: string, fallback = false): CrewMember => ({ role, fallback, provider_id: "p", model_id: id, note: "" });
    expect(crewProblem([])).toBeNull();
    expect(crewProblem([m("builder", "a")])).toMatch(/orchestrator/);
    expect(crewProblem([m("orchestrator", "a")])).toMatch(/at least one model the builder role/);
    expect(crewProblem([m("orchestrator", "a"), m("orchestrator", "b"), m("builder", "a")])).toMatch(/Only one model can be the orchestrator/);
    expect(crewProblem([m("orchestrator", "a"), m("builder", "a"), m("builder", "b")])).toBeNull();
    expect(crewLine([m("orchestrator", "a"), m("builder", "a"), m("builder", "b"), m("scout", "b")], (x) => x.model_id.toUpperCase())).toBe("A leads · 2 builders · 1 scout");
  });

  it("the picker shows each model's tool use, price, context and the owner's own runs, and a suggestion is only a suggestion", () => {
    const text = words(<CrewPicker info={INFO} busy={false} error={null} onSave={noop} onCancel={noop} />);
    expect(text).toMatch(/This is a suggestion to start from.*Nothing is chosen until you press the button/);
    expect(text).toMatch(/Claude Sonnet OpenRouter Uses tools · \$3\.00 in \/ \$15\.00 out per million tokens · 128k context No checked jobs of yours yet/);
    expect(text).toMatch(/DeepSeek Chat OpenRouter Uses tools \(checked by Promptly\) · \$0\.27 in \/ \$1\.10 out per million tokens · 128k context 9 of your 12 checked jobs were clean \(75%\)/);
    expect(text).toMatch(/Old Model OpenRouter Can't use tools: adviser only/);
    expect(text).toMatch(/Old Model can't use tools, so it can't be the builder/);
    expect(text).toMatch(/Use this crew/);
    expect(text).toMatch(/Fallback for the builder/);
    expect(text).not.toMatch(/Work with one model instead/);
    const html = draw(<CrewPicker info={INFO} busy={false} error={null} onSave={noop} onCancel={noop} />);
    // Sonnet is the orchestrator, DeepSeek the builder: those two role buttons are pressed and no others.
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(2);
    // The primary button is the brand terracotta.
    expect(html).toMatch(/!bg-\[#D97757\][^>]*data-testid="crew-save"|data-testid="crew-save"[^>]*!bg-\[#D97757\]/);
    // A model that can't use tools can't be given a tool role: those buttons are off.
    const old = html.slice(html.indexOf("Old Model"));
    expect(old.match(/disabled=""/g)?.length).toBeGreaterThanOrEqual(4);
  });

  it("a saved crew opens as it was saved, with the way back to one model", () => {
    const info: CrewInfo = { ...INFO, has_crew: true, members: INFO.suggestion.map((m) => ({ ...m, note: m.role === "builder" && !m.fallback ? "Cheap and quick" : "" })), suggestion: [] };
    const text = words(<CrewPicker info={info} busy={false} error={"That model isn't one you can use any more."} onSave={noop} onCancel={noop} />);
    expect(text).toMatch(/Save the crew/);
    expect(text).toMatch(/Work with one model instead/);
    expect(text).toMatch(/That model isn't one you can use any more\./);
    expect(text).not.toMatch(/This is a suggestion/);
    expect(draw(<CrewPicker info={info} busy={false} error={null} onSave={noop} onCancel={noop} />)).toContain('value="Cheap and quick"');
  });

  it("tool use and the owner's own counts are said honestly", () => {
    expect(toolsWords("unknown").text).toMatch(/not checked yet/);
    expect(toolsWords("failed")).toEqual({ text: "Didn't call a tool when asked: adviser only", tone: "bad" });
    expect(scoreWords(undefined)).toBe("No checked jobs of yours yet");
    expect(scoreWords({ provider_id: "p", model_id: "m", role: "builder", enough: false, need: 10, jobs: 4, clean: null, clean_share: null })).toBe("4 of your checked jobs so far (shown after 10)");
  });
});

describe("what a prompt cost, by model", () => {
  it("adds up each model across its roles, biggest first, with its share", () => {
    const rows = costRows([
      { provider_id: null, model_id: "lead", role: "orchestrator", input: 100, output: 10, cost_micros: 1000, agents: 1 },
      { provider_id: "p", model_id: "cheap", role: "builder", input: 500, output: 50, cost_micros: 2500, agents: 2 },
      { provider_id: "p", model_id: "cheap", role: "scout", input: 100, output: 10, cost_micros: 500, agents: 1 },
    ]);
    expect(rows.map((r) => [r.modelId, r.roles, r.tokens, r.cost])).toEqual([
      ["cheap", "builder, scout", 660, 3000],
      ["lead", "orchestrator", 110, 1000],
    ]);
    expect(rows[0].share).toBeCloseTo(0.75);
    const text = words(<CostByModel rows={[{ provider_id: "p", model_id: "cheap", role: "builder", input: 500, output: 50, cost_micros: 25_000, agents: 2 }]} />);
    expect(text).toMatch(/What this cost, by model cheap \$0\.03 builder · 550 tokens/);
  });
});

describe("the summary of a prompt a crew worked on", () => {
  const sj = (over: Partial<SummaryJob> = {}): SummaryJob => ({
    n: 1,
    id: "j1",
    role: "builder",
    title: "Add the login form",
    state: "landed",
    reason: null,
    models: ["deepseek/deepseek-chat"],
    check: { command: "npm test", passed: true, exit: 0, ran: true, combined: true },
    files: [{ path: "src/login.tsx", change: "added" }],
    tokens: { input: 10, output: 5 },
    cost_micros: 12_000,
    sent_back: 1,
    handovers: 0,
    clean: true,
    review: { ok: false, notes: "The error case isn't handled.", model: "google/gemini-pro" },
    words: "Done.",
    ...over,
  });

  it("lists each job from the records: state, check, files, model, cost, and the reviewer's words as its own", () => {
    const text = words(<SummaryJobs jobs={[sj(), sj({ n: 2, id: "j2", state: "failed", reason: "Its check did not pass, after being handed back to fix.", check: { command: "npm test", passed: false, exit: 1, ran: true }, review: null, sent_back: 0 })]} />);
    expect(text).toMatch(/Each job, from Promptly's records/);
    expect(text).toMatch(/Job 1 Landed Builder deepseek-chat Add the login form check passed on the combined work · 1 file · sent back once · reviewer: has concerns · \$0\.01/);
    expect(text).toMatch(/Reviewer \(gemini-pro\): The error case isn't handled\./);
    expect(text).toMatch(/Job 2 Didn't finish .* check did not pass \(exit 1\).* Its check did not pass, after being handed back to fix\./);
  });

  it("the headline is about the folder as a whole, and the closing words are the orchestrator's own", () => {
    expect(headline({ state: "not_checked", jobs: [sj(), sj({ n: 2, state: "failed" })] })).toEqual({
      title: "1 of 2 jobs landed",
      body: "Each job's own check is listed below. The project has no check of its own, so nothing was run on the folder with all of the work together.",
    });
    expect(headline({ state: "checked", jobs: [sj()] }).title).toBe("Checked: the check passed");
    expect(tally({ state: "not_checked", jobs: [sj()], tokens: { input: 900, output: 100 }, cost_micros: 31_000 }, { model: null })).toBe("1 job · 1,000 tokens · $0.03");
    const turn = { id: "t1", thread_id: "th", seq: 1, prompt: "x", status: "done" as const, pause_reason: null, model: null, check_command: null, has_checkpoint: true, rewound: false, summary: null, created_at: null, finished_at: null };
    const text = words(<SummaryCard turn={turn} summary={{ state: "not_checked", jobs: [sj()], files: [], words: "Both jobs are in." }} crew={<SummaryJobs jobs={[sj()]} />} />);
    // The state is a chip; the jobs are behind the cost chip. The closing words are drawn by the prompt, above the chips.
    expect(text).toMatch(/^Landed · not checked No files changed Cost /);
    expect(text).toMatch(/1 of 1 job landed/);
    expect(text).toContain("Each job, from Promptly's records");
    expect(text).not.toContain("Both jobs are in.");
  });
});

describe("the streams", () => {
  it("the conversation's stream keeps the jobs and the agents as they change", () => {
    let s = reduce(EMPTY, { ev: "hello", turns: [], gates: [], online: true, jobs: [job()], agents: [agent()] });
    expect(s.jobs).toHaveLength(1);
    s = reduce(s, { ev: "job", turn: "t1", job: job({ state: "landed" }) });
    s = reduce(s, { ev: "job", turn: "t1", job: job({ id: "j2", n: 2 }) });
    s = reduce(s, { ev: "crew_agent", turn: "t1", who: agent({ now: "Running npm test", cost_micros: 9000 }) });
    s = reduce(s, { ev: "crew_agent", turn: "t1", who: agent({ id: "a2", job_id: "j2" }) });
    expect(s.jobs.map((j) => [j.id, j.state])).toEqual([["j1", "landed"], ["j2", "running"]]);
    expect(s.agents.map((a) => [a.id, a.now])).toEqual([["a1", "Running npm test"], ["a2", "Editing src/login.tsx"]]);
    // A reconnect that says nothing about the crew keeps what the page has.
    expect(reduce(s, { ev: "turns", turns: [], gates: [], online: true }).jobs).toHaveLength(2);
  });

  it("an agent's own stream keeps its steps in order, its output and its words as they come", () => {
    const step = (seq: number, kind: string, payload: Step["payload"], request_id: string | null = null): Step => ({ seq, kind, payload, request_id, at: null });
    let s = reduceAgent(NO_AGENT, { ev: "hello", who: agent(), job: job(), live: { request_id: "r9", out: "so far\n", text: "Thin" } });
    expect(s.connected && s.who?.id === "a1" && s.output.r9 === "so far\n" && s.writing === "Thin").toBe(true);
    s = reduceAgent(s, { ev: "delta", text: "king" });
    s = reduceAgent(s, { ev: "step", step: step(2, "tool", { call_id: "c", name: "run_command", args: { command: "npm test" } }, "r9") });
    s = reduceAgent(s, { ev: "step", step: step(1, "model", { text: "Thinking", calls: [] }) });
    s = reduceAgent(s, { ev: "step", step: step(1, "model", { text: "again", calls: [] }) });
    s = reduceAgent(s, { ev: "out", request_id: "r9", s: "o", d: "more\n" });
    s = reduceAgent(s, { ev: "who", who: agent({ state: "done" }) });
    s = reduceAgent(s, { ev: "job", job: job({ state: "landed" }) });
    expect(s.steps.map((x) => x.seq)).toEqual([1, 2]);
    expect(s.output.r9).toBe("so far\nmore\n");
    expect(s.writing).toBe("");
    expect([s.who?.state, s.job?.state]).toEqual(["done", "landed"]);
    expect(reduceAgent(s, { ev: "_gone" }).gone).toBe(true);
  });

  it("the orchestrator's own steps read as what it asked of the crew", () => {
    const step = (seq: number, kind: string, payload: Step["payload"], request_id: string | null = null): Step => ({ seq, kind, payload, request_id, at: null });
    const rows = activity(
      [
        step(1, "tool", { call_id: "c1", name: "start_jobs", args: { jobs: [{ title: "One" }, { title: "Two" }] } }, "r1"),
        step(2, "result", { call_id: "c1", name: "start_jobs", ok: true, data: {} }, "r1"),
        step(3, "tool", { call_id: "c2", name: "wait", args: {} }, "r2"),
        step(4, "steer", { id: "s1", text: "Use capitals.", from: "orchestrator" }),
        step(5, "merge_check", { passed: false }),
      ],
      { status: "running" }
    );
    expect(rows.map((r) => r.text)).toEqual(["Handed out 2 jobs", "Waited for the crew", "Use capitals.", "Promptly's check did not pass once this work was combined with what landed before it."]);
    expect(rows[1].state).toBe("running");
    expect(rows[2].detail).toMatch(/New instructions from the orchestrator/);
  });
});

describe("an agent's page", () => {
  const view = (over: Partial<Parameters<typeof AgentView>[0]> = {}) => (
    <AgentView
      agent={agent()}
      job={job()}
      brief="Please add a login form."
      steps={[{ seq: 1, kind: "model", payload: { text: "Looking at the form.", calls: [] }, request_id: null, at: null }]}
      output={{}}
      writing=""
      changes={[{ path: "src/login.tsx", change: "added", added: 40, removed: 0 }]}
      changesWhere="copy"
      models={[{ key: "p|google/gemini-pro", name: "Gemini Pro", modelId: "google/gemini-pro" }]}
      busy={false}
      error={null}
      turnRunning
      onStop={noop}
      onHandOver={noop}
      {...over}
    />
  );

  it("shows who it is, what it is doing, its steps, and its changes as being in its copy", () => {
    const text = words(view());
    expect(text).toMatch(/Builder · job 1 Working deepseek-chat Add the login form Editing src\/login\.tsx · under \$0\.01 · 1,500 tokens · 3 steps · works in its own copy/);
    expect(text).toMatch(/Stop this job Hand to another model/);
    expect(text).toMatch(/Its brief \(show\)/);
    expect(text).toMatch(/Files that are its to change: src\/login\.tsx/);
    expect(text).toMatch(/Its check, run by Promptly: npm test/);
    expect(text).toMatch(/Changes in its copy \(not in your folder yet\) src\/login\.tsx new \+40/);
    expect(text).toMatch(/What it did, step by step Looking at the form\./);
  });

  it("a finished job offers nothing to stop, and shows what landed and the reviewer's verdict as words", () => {
    const text = words(
      view({
        agent: agent({ state: "done", running: false, in_copy: false }),
        job: job({ state: "landed", check: { passed: true }, files_changed: [], review: { ok: false, notes: "No test for the empty password." } }),
        changesWhere: "landed",
      })
    );
    expect(text).not.toMatch(/Stop this job|Hand to another model/);
    expect(text).toMatch(/What it landed in your folder/);
    expect(text).toMatch(/The reviewer has concerns Another model read this work after it landed\. Its words, not a check\. No test for the empty password\./);
  });

  it("an agent that isn't using its tools can still be handed to another model", () => {
    const text = words(view({ agent: agent({ state: "failed", running: false, reason: "x isn't using its tools." }), job: job({ state: "failed", reason: "x isn't using its tools." }) }));
    expect(text).toMatch(/Hand to another model/);
    expect(words(view({ agent: agent({ state: "failed", running: false }), job: job({ state: "failed" }), models: [] }))).not.toMatch(/Hand to another model/);
  });
});

describe("what each member is good at", () => {
  it("offers a starting idea for well-known model families, and none for the rest", () => {
    expect(goodAtIdea("google/gemini-3-pro")).toBe("creative writing, long documents");
    expect(goodAtIdea("anthropic/claude-sonnet-4.5")).toBe("tricky bugs, UI and front end");
    expect(goodAtIdea("deepseek/deepseek-chat")).toBe("backend code, cheap bulk work");
    expect(goodAtIdea("openai/gpt-5")).toBe("planning, general code");
    expect(goodAtIdea("some/house-model", "House Model")).toBeNull();
  });

  it("a job says where it went and why, only when something chose it", () => {
    expect(jobRouteWords(job({ pick_why: "creative writing" }), agent({ model: { provider_id: "p", model_id: "google/gemini-3-pro" } }))).toBe("→ gemini-3-pro · creative writing");
    expect(jobRouteWords(job({ pick_why: null }), agent())).toBeNull();
    expect(jobRouteWords(job({ pick_why: "x" }), null)).toBeNull();
    const text = words(<JobLines jobs={[job({ pick_why: "creative writing" })]} agents={[agent({ model: { provider_id: "p", model_id: "google/gemini-3-pro" } })]} onOpen={noop} />);
    expect(text).toMatch(/Add the login form → gemini-3-pro · creative writing Working\./);
    expect(draw(<JobLines jobs={[job()]} agents={[agent()]} />)).not.toContain("job-route");
  });

  it("is kept per model in the draft and sent with every role of that model", () => {
    const info: CrewInfo = { ...INFO, has_crew: true, members: INFO.suggestion.map((m) => ({ ...m, good_at: m.model_id.includes("claude") ? "tricky bugs" : "" })), suggestion: [] };
    const d = draftFrom(info.members);
    expect(d.goodAt).toEqual({ "p|anthropic/claude-sonnet": "tricky bugs" });
    expect(membersFrom(d).filter((m) => m.model_id.includes("claude")).map((m) => m.good_at)).toEqual(["tricky bugs", "tricky bugs"]);
    expect(membersFrom({ ...d, goodAt: { "p|anthropic/claude-sonnet": `  ${"a".repeat(200)} ` } })[0].good_at).toHaveLength(120);
    const html = draw(<CrewPicker info={info} busy={false} error={null} onSave={noop} onCancel={noop} />);
    expect(html).toContain('value="tricky bugs"');
    // DeepSeek has no words yet: its family's idea is a hint and a button, not a value.
    expect(html).toContain('placeholder="For example: backend code, cheap bulk work"');
    expect(html).not.toContain('value="backend code, cheap bulk work"');
    expect(words(<CrewPicker info={info} busy={false} error={null} onSave={noop} onCancel={noop} />)).toMatch(/Use “backend code, cheap bulk work”/);
  });
});

describe("the Crew tab: a map, then one row per job", () => {
  const panel = (jobs: Job[], agents: Agent[], members: MapMember[] = []) => (
    <CrewPanel projectId="p" jobs={jobs} agents={agents} hasCrew members={members} open={null} onOpen={noop} onSetUp={noop} onTellOrchestrator={noop} />
  );
  it("shows each job on two lines: its title, then model · outcome · cost, and the reason it went where", () => {
    const jobs = [job(), job({ id: "j2", n: 2, title: "Write the page copy", state: "landed", check: { passed: true }, files_changed: [], pick_why: "creative writing" })];
    const agents = [agent(), agent({ id: "a2", job_id: "j2", state: "done", cost_micros: 90_000, model: { provider_id: "p", model_id: "google/gemini-3-pro" } })];
    const text = words(panel(jobs, agents));
    expect(text).toMatch(/^Crew · 1 working · 1 landed/);
    expect(text).toMatch(/Add the login form deepseek-chat · Editing src\/login\.tsx · under \$0\.01/);
    expect(text).toMatch(/Write the page copy gemini-3-pro · landed · check passed · \$0\.09 → gemini-3-pro · creative writing/);
    expect(text).not.toMatch(/STATES ARE SET/i);
    const html = draw(panel(jobs, agents));
    expect(html.match(/data-testid="job-line"/g)).toHaveLength(2);
    // The tick is Promptly's: its meaning is on the icon itself.
    expect(html).toMatch(/data-testid="job-icon" data-state="landed" title="Landed: Promptly ran its check itself and put the work in your folder\."/);
  });

  it("folds jobs that were replaced or stopped before they did anything into one quiet line", () => {
    const jobs = [
      job({ id: "j1", n: 1, title: "Post it", state: "stopped", stopped_by: "orchestrator" }),
      job({ id: "j2", n: 2, title: "Post it", state: "stopped", stopped_by: "orchestrator", replaces: 1 }),
      job({ id: "j3", n: 3, title: "Post it", state: "running", replaces: 2 }),
    ];
    const agents = [agent({ id: "a1", job_id: "j1", state: "stopped", cost_micros: 40_000 }), agent({ id: "a2", job_id: "j2", state: "stopped", cost_micros: 50_000 }), agent({ id: "a3", job_id: "j3" })];
    expect(jobFolds(jobs[0], jobs)).toBe(true);
    expect(jobFolds(jobs[2], jobs)).toBe(false);
    // A job the owner stopped, or one that changed files, doesn't fold.
    expect(jobFolds(job({ state: "stopped", stopped_by: "owner" }), [])).toBe(false);
    expect(jobFolds(job({ state: "stopped", stopped_by: "orchestrator", files_changed: [{ path: "a", change: "modified" }] }), [])).toBe(false);
    const html = draw(panel(jobs, agents));
    expect(html.match(/data-testid="job-line"/g)).toHaveLength(1);
    expect(words(panel(jobs, agents))).toContain("2 earlier tries, replaced · $0.09");
    expect(foldedWords([jobs[0]], agents)).toBe("1 earlier try, replaced · $0.04");
    expect(crewCounts(jobs, agents)).toBe("1 working");
  });

  it("draws the crew as a tree: the lead on top, members under it, a node lit while that member works", () => {
    const members = mapMembers(
      [
        { key: "lead", role: "orchestrator", fallback: false, provider_id: "p", model_id: "anthropic/claude-sonnet", note: "", name: "Orchestrator" },
        { key: "api", role: "builder", fallback: false, provider_id: "p", model_id: "deepseek/deepseek-chat", note: "", good_at: "backend code", name: "API builder" },
        { key: "ui", role: "builder", fallback: false, provider_id: "p", model_id: "deepseek/deepseek-chat", note: "", name: "UI builder" },
        { key: "look", role: "scout", fallback: false, provider_id: "p", model_id: "google/gemini-pro", note: "", name: "Scout 1" },
        { key: "spare", role: "builder", fallback: true, provider_id: "p", model_id: "anthropic/claude-sonnet", note: "", name: "Builder fallback" },
      ],
      (m) => shortModel(m.model_id)
    );
    const mine = [agent({ member: "api", seat: "API builder" })];
    const html = draw(<CrewMap members={members} jobs={[job()]} agents={mine} onOpenJob={noop} />);
    // (A fallback is not a member of its own: it is never a node.)
    expect(html.match(/data-testid="map-node"/g)).toHaveLength(4);
    // Two builders on the same model: only the one the agent was started as is lit.
    expect(html.match(/data-role="builder" data-busy="yes"/g)).toHaveLength(1);
    expect(html.match(/data-role="builder" data-busy="no"/g)).toHaveLength(1);
    expect(html).toMatch(/data-role="scout" data-busy="no"/);
    const text = words(<CrewMap members={members} jobs={[job()]} agents={mine} onOpenJob={noop} />);
    // A node: the role, the member's name as its main line, the model, what it is used for, the job it is on.
    expect(text).toMatch(/Builder API builder deepseek-chat backend code Job 1: Add the login form/);
    expect(text).toMatch(/Builder UI builder deepseek-chat No job yet/);
    expect(memberWork(members[1], [job()], mine).busy).toBe(true);
    expect(memberWork(members[2], [job()], mine).busy).toBe(false);
    // An agent that doesn't say which member it was started as lights nobody (two members can share a model and a role).
    expect(members.some((m) => memberWork(m, [job()], [agent()]).job)).toBe(false);
  });

  it("a job given to a busy member waits under that member", () => {
    const members = mapMembers([{ key: "api", role: "builder", fallback: false, provider_id: "p", model_id: "deepseek/deepseek-chat", note: "", name: "API builder" }], (m) => shortModel(m.model_id));
    const jobs = [job(), job({ id: "j2", n: 2, title: "The next thing", state: "waiting" }), job({ id: "j3", n: 3, title: "And another", state: "waiting" })];
    const agents = [
      agent({ member: "api", seat: "API builder" }),
      agent({ id: "a2", job_id: "j2", member: "api", seat: "API builder", state: "waiting", now: "Waiting for API builder to be free", cost_micros: 0 }),
      agent({ id: "a3", job_id: "j3", member: "api", seat: "API builder", state: "waiting", now: "Waiting for API builder to be free", cost_micros: 0 }),
    ];
    const w = memberWork(members[0], jobs, agents);
    expect([w.job?.n, w.busy, w.waiting, w.onModel]).toEqual([1, true, 2, null]);
    expect(jobOutcome(jobs[1], agents[1])).toBe("waiting for API builder to be free");
    expect(jobOutcome(jobs[1], null)).toBe("waiting to start");
    // The fallback model working in a member's place is said on that member.
    expect(memberWork(members[0], jobs, [agent({ member: "api", model: { provider_id: "p", model_id: "anthropic/claude-sonnet" } })]).onModel).toBe("anthropic/claude-sonnet");
    const html = words(<CrewPanel projectId="p" jobs={jobs} agents={agents} hasCrew members={[{ key: "lead", parent: null, role: "orchestrator", fallback: false, modelId: "x", name: "Orchestrator", model: "X" }, ...members]} open={null} onOpen={noop} onTellOrchestrator={noop} />);
    expect(html).toMatch(/Job 1: Add the login form 2 more waiting for it/);
    expect(html).toMatch(/The next thing API builder · deepseek-chat · waiting for API builder to be free/);
  });
});
