// @vitest-environment jsdom
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Agent, Ask, Job, Project, Step, Turn } from "@/api/projects";

import { CrewStatusLine, crewLineWords, FolderWhere, middle, Words } from "./chatParts";
import { CrewColumn } from "./crew";
import { seatsByJob } from "./crewWords";
import { answerWords, askedByWords, blocksWords, DecisionCard, DecisionCue, tabTitle, waitingWords } from "./decisions";
import { needsMove, ProjectSettings, setupLine } from "./settings";
import { EMPTY, reduce } from "./stream";
import { ProjectList } from "./views";
import { TurnView } from "./work";
import { activity, parts, pausedTitle, pausedWords, stepsLine } from "./workWords";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const noop = () => undefined;
const draw = (el: ReactElement) => renderToStaticMarkup(el);
const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

const mounted: [Root, HTMLDivElement][] = [];
function mount(el: ReactElement): HTMLDivElement {
  const box = document.createElement("div");
  document.body.appendChild(box);
  const root = createRoot(box);
  act(() => root.render(el));
  mounted.push([root, box]);
  return box;
}
afterEach(() => {
  for (const [root, box] of mounted.splice(0)) {
    act(() => root.unmount());
    box.remove();
  }
});
const click = (el: Element | null | undefined) => {
  if (!el) throw new Error("nothing to click");
  act(() => el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
};
const all = (within: Element, testid: string) => Array.from(within.querySelectorAll(`[data-testid="${testid}"]`));
const one = (within: Element, testid: string) => within.querySelector(`[data-testid="${testid}"]`);
function type(el: Element | null, value: string) {
  if (!el) throw new Error("nothing to type into");
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  act(() => {
    set?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const ask = (n: number, over: Partial<Ask> = {}): Ask => ({
  id: `a${n}`,
  n,
  turn_id: "t1",
  title: n === 1 ? "Which database" : `Question ${n}`,
  question: "Where should the app keep its data?",
  options: [
    { label: "SQLite", leads_to: "One file, nothing to run." },
    { label: "Postgres", leads_to: "A server to look after, and room to grow." },
  ],
  recommended: 0,
  allow_other: true,
  blocks: { everything: false, work: "the storage job" },
  meanwhile: "",
  status: "open",
  answer: null,
  auto_at: null,
  created_at: null,
  answered_at: null,
  ...over,
});

const TURN: Turn = { id: "t1", thread_id: "th1", seq: 1, prompt: "Build it", status: "running", pause_reason: null, model: { provider_id: "p", model_id: "m" }, check_command: null, has_checkpoint: true, rewound: false, summary: null, created_at: null, finished_at: null };
const step = (seq: number, kind: string, payload: Step["payload"], request_id: string | null = null): Step => ({ seq, kind, payload, request_id, at: null });

describe("a decision card, in the conversation where it was asked", () => {
  it("shows the title, the question, each option with what it leads to, the recommendation and a way to say something else", () => {
    const html = draw(<DecisionCard ask={ask(1)} onAnswer={noop} />);
    const said = text(html);
    expect(said).toContain("Decision 1");
    expect(said).toContain("Which database");
    expect(said).toContain("Where should the app keep its data?");
    expect(said).toContain("SQLite Recommended One file, nothing to run.");
    expect(said).toContain("Postgres A server to look after, and room to grow.");
    expect(said).toContain("Something else");
    expect(said).toContain("Waiting for this: the storage job. The rest goes on.");
    // Only the recommended option is tagged, in the brand's terracotta.
    expect(html.match(/data-testid="recommended"/g)).toHaveLength(1);
    expect(html.toLowerCase()).toContain("background-color:#d97757");
    expect(blocksWords(ask(1, { blocks: { everything: true, work: "" } }))).toBe("Everything waits for this answer.");
  });

  it("answers with one tap on an option, or with the owner's own words", () => {
    const sent = vi.fn();
    const el = mount(<DecisionCard ask={ask(1)} onAnswer={sent} />);
    click(all(el, "decision-option")[1]);
    expect(sent).toHaveBeenLastCalledWith({ id: "a1", option: 1 });
    // "Something else" opens a text box; nothing is sent while it is empty.
    expect(one(el, "decision-own-words")).toBeNull();
    click(one(el, "decision-other"));
    const send = Array.from(el.querySelectorAll("button")).find((b) => b.textContent === "Send this answer") as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    type(one(el, "decision-own-words"), "  Use the one we already pay for  ");
    expect(send.disabled).toBe(false);
    click(send);
    expect(sent).toHaveBeenLastCalledWith({ id: "a1", text: "Use the one we already pay for" });
  });

  it("offers no text box when the question does not allow one, and says when the recommended option will be taken", () => {
    const html = draw(<DecisionCard ask={ask(1, { allow_other: false, auto_at: "2026-11-26T10:30:00Z" })} onAnswer={noop} />);
    expect(html).not.toContain("Something else");
    expect(text(html)).toContain("the recommended option is taken; you can change it afterwards");
  });

  it("collapses to one line once answered, says when it was chosen for you, and can be changed", () => {
    const answered = ask(1, { status: "answered", answer: { option: 1, text: "Postgres", by: "owner" } });
    const said = text(draw(<DecisionCard ask={answered} onAnswer={noop} />));
    expect(said).toBe("Decision 1 Which database: Postgres Change");
    expect(answerWords(ask(1, { status: "answered", answer: { option: 0, text: "SQLite", by: "default", minutes: 30 } }))).toBe("SQLite · chosen for you after 30 minutes with no answer");
    expect(answerWords(ask(1, { status: "answered", answer: { option: 0, text: "SQLite", by: "owner", changed: true } }))).toBe("SQLite · you changed this");
    expect(answerWords(ask(1, { status: "cancelled" }))).toContain("No longer needed");
    // Change opens the options again and says plainly that nothing is undone.
    const sent = vi.fn();
    const el = mount(<DecisionCard ask={answered} onAnswer={sent} />);
    expect(all(el, "decision-option")).toHaveLength(0);
    click(Array.from(el.querySelectorAll("button")).find((b) => b.textContent === "Change"));
    expect(el.textContent).toContain("It does not undo work already done on the old one.");
    click(all(el, "decision-option")[0]);
    expect(sent).toHaveBeenCalledWith({ id: "a1", option: 0 });
  });

  it("draws what the AI wrote as text, never as markup", () => {
    const html = draw(<DecisionCard ask={ask(1, { title: "<img src=x onerror=alert(1)>", question: "<script>alert(1)</script>" })} onAnswer={noop} />);
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
  });
});

describe("the slim line by the message box", () => {
  it("is not there with nothing out of view, and is one line with the count and Show: no question, no options", () => {
    expect(draw(<DecisionCue count={0} onShow={noop} />)).toBe("");
    const shown = vi.fn();
    const el = mount(<DecisionCue count={2} onShow={shown} />);
    expect(text(el.innerHTML)).toBe("2 decisions waiting Show");
    expect(one(el, "decision-count")?.textContent).toBe("2 decisions waiting");
    expect(all(el, "decision-option")).toHaveLength(0);
    click(one(el, "decision-cue"));
    expect(shown).toHaveBeenCalledTimes(1);
    expect(text(draw(<DecisionCue count={1} onShow={noop} />))).toBe("1 decision waiting Show");
  });

  it("an answer that couldn't be sent is said on the card it was for, and only there", () => {
    const error = { id: "a1", text: "Your answer couldn't be sent. Try again." };
    const el = mount(<DecisionCard ask={ask(1)} error={error} onAnswer={noop} />);
    expect(el.querySelector('[role="alert"]')?.textContent).toBe("Your answer couldn't be sent. Try again.");
    expect(one(el, "decision-card")?.getAttribute("data-ask")).toBe("a1");
    expect(draw(<DecisionCard ask={ask(2)} error={error} onAnswer={noop} />)).not.toContain('role="alert"');
  });

  it("the count is in the tab title and on the project in the list", () => {
    expect(tabTitle("Shop site", 2)).toBe("(2) Shop site");
    expect(tabTitle("Shop site", 0)).toBe("Shop site");
    expect(waitingWords(1)).toBe("1 decision waiting");
    const project = { id: "p1", name: "Shop site", folder: { id: "f", name: "shop-site", path: "C:\\Users\\sam\\Dev\\shop-site" }, computer: null, budget_micros: 5_000_000, spent_micros: 0, network_mode: "open", open_decisions: 2, created_at: null, updated_at: null } as Project;
    const html = draw(
      <MemoryRouter>
        <ProjectList projects={[project, { ...project, id: "p2", name: "Blog", open_decisions: 0, folder: { id: "g", name: "blog" } }]} computers={[]} onNew={noop} onConnect={noop} onRemove={noop} />
      </MemoryRouter>
    );
    expect(html.match(/data-testid="decision-badge"/g)).toHaveLength(1);
    expect(text(html)).toContain("Shop site 2 decisions waiting");
    // Where each project lives: the path when the computer said it, the folder's name otherwise.
    expect(text(html)).toContain("C:\\Users\\sam\\Dev\\shop-site");
    expect(text(html)).toContain("blog");
  });
});

describe("the conversation's own state", () => {
  it("keeps the decisions the stream tells it about", () => {
    let s = reduce(EMPTY, { ev: "hello", turns: [], gates: [], online: true, asks: [ask(1)] });
    expect(s.asks.map((a) => a.id)).toEqual(["a1"]);
    s = reduce(s, { ev: "ask", ask: ask(2) });
    s = reduce(s, { ev: "ask", ask: ask(1, { status: "answered", answer: { option: 0, text: "SQLite", by: "owner" } }) });
    expect(s.asks.map((a) => [a.n, a.status])).toEqual([[1, "answered"], [2, "open"]]);
    expect(reduce(s, { ev: "ask" })).toBe(s);
  });

  it("draws the cards where they were asked, says an answer reached the AI, and waits on you in plain words", () => {
    const steps = [
      step(1, "model", { text: "Two things are yours to decide.", calls: [{ id: "c1", name: "ask_owner" }] }),
      step(2, "tool", { call_id: "c1", name: "ask_owner", args: { questions: [{ title: "Which database" }, { title: "Dark theme" }] } }, "r1"),
      step(3, "result", { call_id: "c1", name: "ask_owner", ok: true, data: { asked: [{ decision: 1, id: "a1", title: "Which database" }, { decision: 2, id: "a2", title: "Dark theme" }] } }, "r1"),
      step(4, "steer", { id: "s1", text: "Decision 1, 'Which database': the owner chose \"SQLite\".", from: "decision", by: "owner" }),
      step(5, "steer_read", { ids: ["s1"] }),
      step(6, "note", { code: "paused_decision", text: "Waiting on you: nothing more can be done until you answer this decision: 2. Dark theme. Nothing is being spent while it waits." }),
    ];
    const rows = activity(steps, { status: "paused" });
    expect(rows.map((r) => r.kind)).toEqual(["words", "asked", "note", "note"]);
    expect(rows[1].asks).toEqual(["a1", "a2"]);
    expect(rows[2].text).toBe("Your answer was given to the AI.");
    const asks = [ask(1, { status: "answered", answer: { option: 0, text: "SQLite", by: "owner" } }), ask(2, { title: "Dark theme" })];
    const html = draw(
      <TurnView turn={{ ...TURN, status: "paused", pause_reason: "decision" }} steps={steps} asks={asks} output={{}} writing={undefined} gate={null} online computerName="PC" budgetMicros={1} spentMicros={0} busy={false} error={null} onStop={noop} onCarryOn={noop} onRaise={noop} />
    );
    expect(html.match(/data-testid="decision-card"/g)).toHaveLength(2);
    const said = text(html);
    expect(said).toContain("Decision 1 Which database: SQLite Change");
    expect(said).toContain("Waiting on you");
    expect(said).toContain("Nothing is being spent while it waits.");
    // Waiting on a decision is not something Continue gets past.
    expect(said).not.toContain("Continue");
    expect(said).toContain("Stop here");
    // The owner's answer is not drawn as a chat bubble of theirs: the card already says it.
    expect(html).not.toContain('data-testid="sent-message"');
    expect(pausedTitle("decision")).toBe("Waiting on you");
    expect(pausedWords({ status: "paused", pause_reason: "decision" })).toContain("answer the open decisions");
    const auto = activity([step(1, "steer", { id: "s2", text: "…", from: "decision", by: "default" })], { status: "running" });
    expect(auto[0].text).toBe("The recommended option was taken for you, and the AI was told: it reads it before its next step.");
  });

  it("gives a head's own question a card in the conversation too, under the member's name, answerable there", () => {
    // Its ask_owner step is in the head's own log, not the orchestrator's: the card comes from the question itself.
    const asks = [ask(1, { job_id: "j1", title: "Which colour" }), ask(2, { job_id: "j9", turn_id: "other" })];
    const sent = vi.fn();
    const el = mount(
      <TurnView turn={{ ...TURN, status: "running" }} steps={[]} asks={asks} seats={{ j1: "Builder 1" }} onAnswer={sent} output={{}} writing={undefined} gate={null} online computerName="PC" budgetMicros={1} spentMicros={0} busy={false} error={null} onStop={noop} onCarryOn={noop} onRaise={noop} />
    );
    const cards = all(el, "decision-card");
    expect(cards).toHaveLength(1); // another request's question is not drawn here
    expect(text(cards[0].innerHTML)).toContain("Builder 1 asks · Decision 1 · your call");
    click(all(cards[0], "decision-option")[1]);
    expect(sent).toHaveBeenCalledWith({ id: "a1", option: 1 });
    // Answered: one line, still under its name. With no name known it still says a member asked.
    const done = text(draw(<DecisionCard ask={ask(1, { job_id: "j1", status: "answered", answer: { option: 0, text: "SQLite", by: "owner" } })} by={askedByWords(asks[0], { j1: "Builder 1" })} onAnswer={noop} />));
    expect(done).toContain("Decision 1 · Builder 1 asks Which database: SQLite");
    expect(askedByWords(asks[1], {})).toBe("A crew member asks");
    expect(askedByWords(ask(3))).toBeNull();
    expect(seatsByJob([{ job_id: "j1", seat: "Builder 1" }, { job_id: "j2", seat: null }])).toEqual({ j1: "Builder 1" });
  });
});

describe("a conversation that is just the conversation", () => {
  const steps = [
    step(1, "checkpoint", { id: "cp", label: "before" }),
    step(2, "model", { text: "I'll look at **Home** in `index.html`.", calls: [{ id: "c1", name: "read_file" }, { id: "c2", name: "write_file" }] }),
    step(3, "tool", { call_id: "c1", name: "read_file", args: { path: "index.html" } }, "r1"),
    step(4, "result", { call_id: "c1", name: "read_file", ok: true, data: { text: "x" } }, "r1"),
    step(5, "tool", { call_id: "c2", name: "write_file", args: { path: "index.html" } }, "r2"),
    step(6, "result", { call_id: "c2", name: "write_file", ok: true, data: {} }, "r2"),
    step(7, "tool", { call_id: "c3", name: "run_command", args: { command: "npm test" } }, "r3"),
    step(8, "result", { call_id: "c3", name: "run_command", ok: true, data: { exit: 1, head: "boom", tail: "" } }, "r3"),
    step(9, "model", { text: "Done." }),
  ];
  const view = (over: Partial<Parameters<typeof TurnView>[0]> = {}) => (
    <TurnView turn={{ ...TURN, status: "done" }} steps={steps} output={{}} writing={undefined} gate={null} online computerName="PC" budgetMicros={1} spentMicros={0} busy={false} error={null} onStop={noop} onCarryOn={noop} onRaise={noop} {...over} />
  );

  it("folds the step-by-step log into one line that opens", () => {
    const rows = activity(steps, { status: "done" });
    const split = parts(rows);
    // A line written by code on its own stays a line; the tool steps between two replies are one group.
    expect(split.map((p) => (p.kind === "steps" ? `steps:${p.rows.length}` : p.row.kind))).toEqual(["note", "words", "steps:3", "words"]);
    expect(stepsLine(split[2].kind === "steps" ? split[2].rows : [])).toBe("3 steps · 1 look, 1 change, 1 command, 1 didn't work");
    // Closed, the whole of the work is one quiet line; opened, the groups of steps are in it, each a line that opens.
    const closed = draw(view());
    expect(closed.match(/data-testid="activity-toggle"/g)).toHaveLength(1);
    expect(closed).not.toContain('data-testid="steps-group"');
    expect(closed).not.toContain('data-testid="step"');
    expect(text(closed)).not.toContain("Read index.html");
    const el = mount(view());
    click(one(el, "activity-toggle"));
    expect(all(el, "steps-group")).toHaveLength(1);
    click(one(el, "steps-toggle"));
    expect(all(el, "step")).toHaveLength(3);
    expect(el.textContent).toContain("Read index.html");
    expect(el.textContent).toContain("Wrote index.html");
    // The whole log can also be asked for open from the start.
    expect(draw(view({ openSteps: true })).match(/data-testid="step"/g)).toHaveLength(3);
  });

  it("draws the AI's words as markdown, and never as HTML of the model's making", () => {
    // What the AI said along the way is in the opened activity line.
    const html = draw(view({ openSteps: true }));
    expect(html).toContain("<strong>Home</strong>");
    expect(html).toContain("<code>index.html</code>");
    expect(html).not.toContain("**Home**");
    const sly = draw(<Words text={'Hi <img src=x onerror="alert(1)"> <script>alert(1)</script> [docs](https://example.com) ![pic](https://example.com/p.png)\n\n- one\n- two'} />);
    expect(sly).not.toContain("<img");
    expect(sly).not.toContain("<script");
    expect(sly).toContain("&lt;script&gt;");
    expect(sly).toContain('<a href="https://example.com" target="_blank" rel="noopener noreferrer nofollow">docs</a>');
    expect(sly).toContain("<li>one</li>");
    // A javascript: link is not a link.
    expect(draw(<Words text="[x](javascript:alert(1))" />)).not.toContain("javascript:");
  });

  const job = (n: number, state: Job["state"], over: Partial<Job> = {}): Job =>
    ({ id: `j${n}`, turn_id: "t1", n, role: "builder", title: `Job ${n} title`, brief: `Brief of job ${n}.`, files: ["src/a.ts"], check_command: "npm test", state, reason: null, check: state === "landed" ? { passed: true } : null, check_rounds: 0, sent_back: 0, handovers: 0, rebriefed: 0, stopped_by: null, files_changed: state === "landed" ? [{ path: "src/a.ts", change: "modified" }] : null, review: null, report: null, clean: null, timeline: [], started_at: null, ended_at: null, ...over }) as unknown as Job;
  const agent = (n: number, state: Agent["state"]): Agent =>
    ({ id: `ag${n}`, turn_id: "t1", job_id: `j${n}`, role: "builder", model: { provider_id: "p", model_id: "build-a" }, state, reason: null, now: "Editing", in_copy: true, in_folder: false, tokens: { input: 1, output: 1 }, cost_micros: 1000, model_calls: 1, handover_from: null, running: state === "running", started_at: null, ended_at: null }) as unknown as Agent;
  const jobs = [job(1, "landed"), job(2, "landed"), job(3, "running")];
  const agents = [agent(1, "done"), agent(2, "done"), agent(3, "running")];

  it("says what the crew is doing in one slim line, and keeps the jobs out of the conversation", () => {
    expect(crewLineWords(jobs, agents)).toBe("2 of 3 jobs landed · 1 working");
    expect(crewLineWords([job(1, "done", { role: "scout" })], [])).toBe("1 of 1 job finished");
    expect(crewLineWords([job(1, "failed"), job(2, "sent_back"), job(3, "waiting")], [])).toBe("0 of 3 jobs landed · 1 sent back · 1 waiting to start · 1 didn't finish");
    expect(draw(<CrewStatusLine jobs={[]} agents={[]} live />)).toBe("");
    const opened = vi.fn();
    const el = mount(view({ turn: { ...TURN, status: "running" }, crewStatus: <CrewStatusLine jobs={jobs} agents={agents} live onOpen={opened} /> }));
    expect(all(el, "crew-status")).toHaveLength(1);
    expect(one(el, "crew-status")?.textContent).toContain("2 of 3 jobs landed · 1 working");
    expect(one(el, "job-lines")).toBeNull();
    click(one(el, "crew-status"));
    expect(opened).toHaveBeenCalled();
    // Once the prompt has ended the summary speaks for it: no status line.
    expect(draw(view({ crewStatus: <CrewStatusLine jobs={jobs} agents={agents} live={false} /> }))).not.toContain('data-testid="crew-status"');
  });

  it("the crew panel has everything the in-chat block had: number, state, role, model, brief, check and landing, files, and the way to the agent", () => {
    const opened = vi.fn();
    const el = mount(<CrewColumn jobs={jobs} agents={agents} hasCrew onOpen={opened} />);
    const lines = all(el, "job-line");
    expect(lines).toHaveLength(3);
    const first = lines[0].closest("li") as HTMLElement;
    expect(first.textContent).toContain("Job 1");
    expect(first.textContent).toContain("Landed");
    expect(first.textContent).toContain("Builder");
    expect(first.textContent).toContain("build-a");
    expect(first.textContent).toContain("Job 1 title");
    expect(first.textContent).toContain("Landed in your folder. Promptly's check passed.");
    expect(first.textContent).toContain("1 file changed");
    expect(first.textContent).toContain("Brief of job 1.");
    expect(first.textContent).toContain("Its check: npm test");
    expect(first.textContent).toContain("Changed: src/a.ts");
    expect(el.textContent).toContain("states are set by Promptly, not by what an agent says");
    click(lines[2]);
    expect(opened).toHaveBeenCalledWith("ag3");
  });
});

describe("where the project lives, and its settings", () => {
  it("shows the folder's full path on its computer, shortened in the middle, whole on a tap, and never as a link", () => {
    const path = "C:\\Users\\sam\\Documents\\Work\\Clients\\Acme\\Websites\\2026\\PROJECT TEST";
    expect(middle(path).length).toBe(52);
    expect(middle(path).startsWith("C:\\Users\\sam")).toBe(true);
    expect(middle(path).endsWith("PROJECT TEST")).toBe(true);
    expect(middle("C:\\short")).toBe("C:\\short");
    const el = mount(<FolderWhere path={path} name="PROJECT TEST" computer="DESKTOP-LRKA9NA" />);
    const shown = one(el, "folder-path") as HTMLElement;
    expect(shown.textContent).toBe(middle(path));
    expect(shown.getAttribute("title")).toBe(path);
    expect(el.textContent).toContain("on DESKTOP-LRKA9NA");
    expect(el.querySelector("a")).toBeNull();
    click(shown);
    expect(shown.textContent).toBe(path);
    expect(one(el, "folder-copy")).not.toBeNull();
    // An older app sends no path: the folder's name, as before, and nothing to copy.
    const old = draw(<FolderWhere name="PROJECT TEST" computer="DESKTOP-LRKA9NA" away />);
    expect(text(old)).toBe("PROJECT TEST on DESKTOP-LRKA9NA (away)");
    expect(old).not.toContain("folder-copy");
    // A path is text, whatever is in it.
    expect(draw(<FolderWhere path={'C:\\<img src=x onerror=alert(1)>'} name="x" computer="PC" />)).not.toContain("<img");
  });

  const project = { id: "p1", name: "Shop site", folder: { id: "f", name: "shop-site", path: "C:\\Dev\\shop-site" }, computer: { id: "c", name: "Sam's PC", platform: "windows", online: true, last_seen_at: null }, budget_micros: 5_000_000, spent_micros: 0, network_mode: "open", check_commands: [], suggest_checks: true, decision_default_minutes: null, created_at: null, updated_at: null } as unknown as Project;
  const settings = (over: Partial<Parameters<typeof ProjectSettings>[0]> = {}) => (
    <ProjectSettings project={project} hasCrew={false} crewWords="Test model" models={[]} anyCustom={false} busy={false} online awaySince={null} suggestions={[{ command: "npm test", why: "package.json has a test script" }]} saving={false} once={null} onModel={noop} onCrew={noop} onChecks={noop} onNoSuggestions={noop} onOnce={noop} onDefaultMinutes={noop} onMove={noop} {...over} />
  );

  it("explains the check in plain words, offers what it found, and keeps moving the project out of the everyday view", () => {
    const html = draw(settings());
    const said = text(html);
    expect(said).toContain("How Promptly checks the work");
    expect(said).toContain("After each request, Promptly runs these commands itself, for example your tests. If they all pass, the work is marked \"checked\".");
    expect(said).toContain("One per line, up to 5.");
    expect(said).not.toContain("Check commands");
    expect(html).toContain('data-testid="check-suggestions"');
    expect(said).toContain("npm test");
    // Fastest host is the default; the choice is only drawn where it can be saved.
    expect(html).not.toContain('data-testid="set-speed"');
    const speed = draw(settings({ onSpeed: noop }));
    expect(text(speed)).toContain("When a model can be served from more than one place");
    expect(speed).toMatch(/<input[^>]*checked=""[^>]*\/?>\s*<span>Fastest/);
    expect(draw(settings({ onSpeed: noop, project: { ...project, prefer_speed: false } }))).toMatch(/<input[^>]*checked=""[^>]*\/?>\s*<span>Cheapest/);
    // Nothing about custom models unless the person has some.
    expect(said).not.toContain("custom models");
    expect(text(draw(settings({ anyCustom: true })))).toContain("your custom models aren't, because they can't work in a project yet");
    // The computer: where the folder is. Moving is behind "Advanced".
    expect(said).toContain("C:\\Dev\\shop-site on Sam's PC");
    expect(said).not.toContain("Move to another computer");
    const chosen = vi.fn();
    const moved = vi.fn();
    const el = mount(settings({ onChecks: chosen, onMove: moved }));
    click(Array.from(el.querySelectorAll("button")).find((b) => b.textContent === "npm test"));
    expect(chosen).toHaveBeenCalledWith(["npm test"]);
    click(one(el, "advanced"));
    click(one(el, "open-move"));
    expect(moved).toHaveBeenCalled();
  });

  it("puts Move to another computer forward only when it is needed", () => {
    const now = Date.parse("2026-11-26T12:00:00Z");
    expect(needsMove(project, true, null, now)).toBeNull();
    expect(needsMove(project, false, "2026-11-26T11:00:00Z", now)).toBeNull();
    expect(needsMove(project, false, "2026-11-24T11:00:00Z", now)).toBe("long_away");
    expect(needsMove({ computer: null }, false, null, now)).toBe("removed");
    const gone = draw(settings({ project: { ...project, computer: null }, online: false }));
    expect(gone).toContain('data-testid="move-needed"');
    expect(text(gone)).toContain("This project's computer was removed");
    expect(text(gone)).toContain("Move to another computer");
  });

  it("the decision timeout is off until turned on, and says what it does", () => {
    const set = vi.fn();
    const el = mount(settings({ onDefaultMinutes: set }));
    const box = one(el, "default-on") as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(el.textContent).toContain("If I don't answer in");
    expect(el.textContent).toContain("minutes, go with the recommended option.");
    expect(el.textContent).toContain("marked \"chosen for you\", and you can change it afterwards");
    click(box);
    expect(set).toHaveBeenCalledWith(30);
    const on = mount(settings({ project: { ...project, decision_default_minutes: 45 }, onDefaultMinutes: set }));
    expect((one(on, "default-on") as HTMLInputElement).checked).toBe(true);
    expect((one(on, "default-minutes") as HTMLInputElement).value).toBe("45");
    click(one(on, "default-on"));
    expect(set).toHaveBeenLastCalledWith(0);
  });

  it("under the message box there is one quiet line", () => {
    expect(setupLine("Claude Sonnet", 1, false)).toBe("Claude Sonnet · checked after each request");
    expect(setupLine("Crew: Opus plans, 2 builders", 0, false)).toBe("Crew: Opus plans, 2 builders · work is not checked yet: add a check");
    expect(setupLine("Claude Sonnet", 3, false)).toBe("Claude Sonnet · 3 checks after each request");
    expect(setupLine("Claude Sonnet", 1, true)).toBe("Claude Sonnet · a different check for the next request");
  });
});
