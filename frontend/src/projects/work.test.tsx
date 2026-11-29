import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { Gate, History, Step, Turn, TurnSummary } from "@/api/projects";

import { cursor, EMPTY, MAX_OUTPUT_CHARS, reduce, type StreamEvent, type Work } from "./stream";
import { Away, BudgetGate, BudgetMeter, CheckSuggestions, FileTree, HistoryList, MemoryAbout, MemoryPanel, Patch, SummaryCard, TurnView } from "./work";
import { activity, awayFor, headline, joinOutput, maskedWords, pausedTitle, pausedWords, sentWords, tally } from "./workWords";

const noop = () => undefined;
const draw = (el: ReactElement) => renderToStaticMarkup(el);
const words = (el: ReactElement) =>
  draw(el).replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

const TURN: Turn = {
  id: "t1",
  thread_id: "th1",
  seq: 1,
  prompt: "Make x two",
  status: "running",
  pause_reason: null,
  model: { provider_id: "pr", model_id: "test-model" },
  check_command: "npm test",
  has_checkpoint: true,
  rewound: false,
  summary: null,
  created_at: null,
  finished_at: null,
};
const step = (seq: number, kind: string, payload: Step["payload"], request_id: string | null = null): Step => ({ seq, kind, payload, request_id, at: null });
const STEPS: Step[] = [
  step(1, "checkpoint", { id: "cp1", label: "before" }),
  step(2, "model", { text: "Let me look.", calls: [{ id: "c1", name: "read_file", arguments: "{}" }] }),
  step(3, "tool", { call_id: "c1", name: "read_file", args: { path: "src/app.py" } }, "r1"),
  step(4, "result", { call_id: "c1", name: "read_file", ok: true, data: { text: "x = 1", lines: 1 } }, "r1"),
  step(5, "model", { text: "", calls: [{ id: "c2", name: "edit_file" }, { id: "c3", name: "run_command" }] }),
  step(6, "tool", { call_id: "c2", name: "edit_file", args: { path: "src/app.py", old: "x = 1", new: "x = 2" } }, "r2"),
  step(7, "result", { call_id: "c2", name: "edit_file", ok: false, error: "The text to replace was not found in the file.", code: "no_match" }, "r2"),
  step(8, "tool", { call_id: "c3", name: "run_command", args: { command: "npm test" } }, "r3"),
];
const SUMMARY: TurnSummary = {
  state: "checked",
  check: { command: "npm test", ran: 1, passed: true, exit: 0, timed_out: false, tail: "12 passed\n", after_last_change: true, passed_on_rerun: false, fix_rounds: 0 },
  files: [
    { path: "src/app.py", change: "modified", added: 1, removed: 1 },
    { path: "NOTES.md", change: "added", added: 3, removed: 0 },
  ],
  counts: { model_calls: 4, tool_calls: 3, edits: 2, commands: 1, failed_calls: 0 },
  tokens: { input: 700, output: 110 },
  cost_micros: 31_000,
  model: "test-model",
  flags: [],
  words: "All done, the tests pass.",
};
const GATE: Gate = { id: "g1", turn_id: "t1", kind: "budget", status: "pending", payload: { budget_micros: 5_000_000, spent_micros: 4_990_000 } };

const feed = (events: StreamEvent[], from: Work = EMPTY) => events.reduce(reduce, from);
const hello = (over: Record<string, unknown> = {}): StreamEvent => ({
  ev: "hello",
  turns: [TURN],
  gates: [],
  online: true,
  spent_micros: 10,
  budget_micros: 5_000_000,
  live: [],
  ...over,
});

describe("what the page knows, from the stream", () => {
  it("starts from how things stand, then adds each step once and in order", () => {
    let w = feed([hello(), { ev: "step", turn: "t1", step: STEPS[1] }, { ev: "step", turn: "t1", step: STEPS[0] }, { ev: "step", turn: "t1", step: STEPS[1] }]);
    expect(w.connected).toBe(true);
    expect(w.steps.t1.map((s) => s.seq)).toEqual([1, 2]);
    expect(cursor(w)).toBe("1.2");
    // A second prompt arrives, and its steps move the cursor on.
    w = feed([{ ev: "turn", turn: { ...TURN, id: "t2", seq: 2 } }, { ev: "step", turn: "t2", step: step(1, "checkpoint", {}) }], w);
    expect(w.turns.map((t) => t.id)).toEqual(["t1", "t2"]);
    expect(cursor(w)).toBe("2.1");
    expect(cursor(EMPTY)).toBeNull();
  });

  it("keeps a running command's output as it is printed, bounded, and what the model is writing", () => {
    let w = feed([hello({ live: [{ turn: "t1", request_id: "r3", out: "building\n", text: "I am" }] })]);
    expect(w.output.r3).toBe("building\n");
    expect(w.writing.t1).toBe("I am");
    w = feed([{ ev: "out", turn: "t1", request_id: "r3", s: "o", d: "done\n" }, { ev: "delta", turn: "t1", text: " thinking" }], w);
    expect(w.output.r3).toBe("building\ndone\n");
    expect(w.writing.t1).toBe("I am thinking");
    // The words become a stored step: the live copy goes.
    w = feed([{ ev: "step", turn: "t1", step: step(9, "model", { text: "I am thinking", calls: [] }) }], w);
    expect(w.writing.t1).toBeUndefined();
    w = feed([{ ev: "out", turn: "t1", request_id: "r3", s: "o", d: "x".repeat(MAX_OUTPUT_CHARS + 500) }], w);
    expect(w.output.r3.length).toBe(MAX_OUTPUT_CHARS);
  });

  it("lets go of a command's live output once its answer is stored, and keeps only what is still going on a reconnect", () => {
    let w = feed([hello(), { ev: "out", turn: "t1", request_id: "r3", s: "o", d: "building\n" }, { ev: "out", turn: "t1", request_id: "k1", s: "o", d: "checking\n" }]);
    expect(Object.keys(w.output).sort()).toEqual(["k1", "r3"]);
    w = feed([{ ev: "step", turn: "t1", step: step(9, "result", { call_id: "c3", name: "run_command", ok: true, data: { exit: 0 } }, "r3") }], w);
    expect(w.output).toEqual({ k1: "checking\n" });
    w = feed([{ ev: "step", turn: "t1", step: step(10, "check_part", { command: "npm test", passed: true }, "k1") }], w);
    expect(w.output).toEqual({});
    // A reconnect: what ended while the page was away is not kept, what is still going is.
    w = feed([{ ev: "out", turn: "t1", request_id: "r3", s: "o", d: "late\n" }, { ev: "out", turn: "t1", request_id: "r4", s: "o", d: "going\n" }], w);
    w = feed([hello({ live: [{ turn: "t1", request_id: "r5", out: "now\n", text: "" }] })], w);
    expect(w.output).toEqual({ r4: "going\n", r5: "now\n" });
  });

  it("adds a newer step at the end without sorting, and an older one in its place", () => {
    let w = feed([hello(), ...STEPS.slice(0, 3).map((s): StreamEvent => ({ ev: "step", turn: "t1", step: s }))]);
    const before = w.steps.t1;
    w = feed([{ ev: "step", turn: "t1", step: STEPS[4] }, { ev: "step", turn: "t1", step: STEPS[3] }], w);
    expect(w.steps.t1.map((s) => s.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(before.map((s) => s.seq)).toEqual([1, 2, 3]);
  });

  it("follows the budget, the question a run asks, and the computer coming and going", () => {
    let w = feed([hello(), { ev: "spend", spent_micros: 4_990_000, budget_micros: 5_000_000 }]);
    expect(w.spentMicros).toBe(4_990_000);
    w = feed([{ ev: "step", turn: "t1", step: step(3, "gate", { gate_id: "g1", kind: "budget", budget_micros: 5_000_000 }) }, { ev: "turn", turn: { ...TURN, status: "paused", pause_reason: "budget" } }], w);
    expect(w.gates.map((g) => g.id)).toEqual(["g1"]);
    // Answered: the prompt is running again, the question is gone.
    w = feed([{ ev: "turn", turn: { ...TURN, status: "running" } }], w);
    expect(w.gates).toEqual([]);
    w = feed([{ ev: "computer", online: false }], w);
    expect(w.online).toBe(false);
    // Losing the stream is not losing what is known.
    w = reduce(w, { ev: "_lost" });
    expect(w.connected).toBe(false);
    expect(w.turns.length).toBe(1);
    expect(reduce(w, { ev: "_gone" }).gone).toBe(true);
    // After a rewind the server sends the prompts again; steps already here stay.
    w = feed([{ ev: "step", turn: "t1", step: STEPS[0] }, { ...hello({ turns: [{ ...TURN, rewound: true }] }), ev: "turns" }], w);
    expect(w.turns[0].rewound).toBe(true);
    expect(w.steps.t1.length).toBeGreaterThan(0);
  });
});

describe("steps in plain words", () => {
  it("pairs each tool call with its answer and says what is still running", () => {
    const rows = activity(STEPS, TURN);
    expect(rows.map((r) => [r.kind, r.text, r.state])).toEqual([
      ["note", "Saved the folder as it was, so this work can be taken back.", "ok"],
      ["words", "Let me look.", "ok"],
      ["tool", "Read src/app.py", "ok"],
      ["tool", "Changed src/app.py", "failed"],
      ["command", "npm test", "running"],
    ]);
    expect(rows[3].error).toBe("The text to replace was not found in the file.");
    expect(rows[4].requestId).toBe("r3");
    // The same steps once the prompt was stopped: nothing is shown as still running.
    expect(activity(STEPS, { status: "stopped" })[4]).toMatchObject({ state: "failed", detail: "not finished" });
  });

  it("shows a finished command with its exit code and the cut output, and the engine's check as its own row", () => {
    const more = [
      ...STEPS,
      step(9, "result", { call_id: "c3", name: "run_command", ok: true, data: { exit: 1, head: "start", tail: "end", dropped_chars: 34000 } }, "r3"),
      step(10, "check", { command: "npm test", attempt: 1 }, "r4"),
      step(11, "check_result", { command: "npm test", attempt: 1, passed: true, exit: 0, tail: "12 passed" }),
      step(12, "note", { code: "retry", text: "The AI service is busy. Trying again in 2 seconds (try 2 of 4)." }),
    ];
    const rows = activity(more, TURN);
    expect(rows[4]).toMatchObject({ state: "failed", detail: "exit 1" });
    expect(rows[4].output).toContain("34,000 characters in the middle were left out");
    expect(rows[5]).toMatchObject({ kind: "command", icon: "check", text: "Promptly's check: npm test", state: "ok", detail: "passed", output: "12 passed" });
    expect(rows[6].text).toContain("Trying again");
    expect(joinOutput({ head: "all of it", tail: "", dropped_chars: 0 })).toBe("all of it");
  });

  it("only ever claims what code decided", () => {
    expect(headline({ state: "checked", check: SUMMARY.check }).title).toBe("Checked: the check passed");
    expect(headline({ state: "not_checked", check: null }).title).toBe("Not checked");
    expect(headline({ state: "check_failed", check: { ...SUMMARY.check!, passed: false } }).title).toBe("The check did not pass");
    // Passed, but the folder changed afterwards: not a pass.
    expect(headline({ state: "check_failed", check: { ...SUMMARY.check!, passed: true, after_last_change: false } }).title).toBe("Not checked");
    expect(tally(SUMMARY, TURN)).toBe("4 steps · 2 edits · 1 command · 810 tokens · $0.03 · test-model");
    expect(pausedWords({ status: "interrupted", pause_reason: "resume_limit" })).toContain("won't start again by itself");
    expect(pausedWords({ status: "paused", pause_reason: "steps" })).toContain("a lot of steps");
  });
});

describe("what a prompt looks like", () => {
  const view = (turn: Turn, steps: Step[], over: Partial<Parameters<typeof TurnView>[0]> = {}) => (
    <TurnView
      turn={turn}
      steps={steps}
      output={{ r3: "building...\n" }}
      writing={undefined}
      gate={null}
      online
      computerName="Sam's PC"
      budgetMicros={5_000_000}
      spentMicros={1_000_000}
      busy={false}
      error={null}
      onStop={noop}
      onCarryOn={noop}
      onRaise={noop}
      {...over}
    />
  );

  it("while working: the steps, the live output of the command, and a Stop button", () => {
    const text = words(view(TURN, STEPS));
    expect(text).toContain("Make x two");
    // The work is one live line that opens (what is being done now, Stop beside it); the command that is
    // running shows its output as it comes.
    expect(draw(view(TURN, STEPS))).toContain('data-live="yes"');
    expect(text).not.toContain("Read src/app.py");
    expect(text).toContain("building...");
    const opened = words(view(TURN, STEPS, { openSteps: true }));
    expect(opened).toContain("Read src/app.py");
    expect(opened).toContain("3 steps · 1 look, 1 change, 1 command, 1 didn't work");
    expect(text).toContain("npm test");
    expect(text).toContain("Stop");
    expect(draw(view(TURN, STEPS))).not.toContain('data-testid="summary"');
  });

  it("when the computer is away, says so honestly and keeps Stop", () => {
    const text = words(view(TURN, STEPS, { online: false }));
    expect(text).toContain("Sam's PC is away");
    expect(text).toContain("carries on by itself when the computer reconnects");
    expect(text).toContain("Waiting for your computer…");
    const paused = words(view({ ...TURN, status: "paused", pause_reason: "computer" }, STEPS, { online: false }));
    expect(paused).toContain("Sam's PC is away");
    expect(paused).not.toContain("Continue");
    expect(paused).toContain("Stop here");
  });

  it("when the budget is reached, asks to raise it or stop, and only a higher amount will do", () => {
    const el = view({ ...TURN, status: "paused", pause_reason: "budget" }, STEPS, { gate: GATE, spentMicros: 4_990_000 });
    const text = words(el);
    expect(text).toContain("The budget is used up");
    expect(text).toContain("$4.99 of its $5.00 budget");
    expect(text).toContain("Raise the budget and carry on");
    expect(text).toContain("Stop here");
    // It starts on double the budget, which is a raise.
    expect(draw(el)).toContain('value="10.00"');
    const gate = draw(<BudgetGate gate={{ ...GATE, payload: {} }} budgetMicros={2_000_000} spentMicros={0} busy={false} error="Give a budget higher than the one it has now." onRaise={noop} onStop={noop} />);
    expect(gate).toContain('value="4.00"');
    expect(gate).toContain("Give a budget higher than the one it has now.");
  });

  it("when done: the code-built summary, the check and its evidence, the changes, and the AI's words apart", () => {
    const done: Turn = { ...TURN, status: "done", summary: SUMMARY };
    const html = draw(view(done, [...STEPS, step(9, "model", { text: "All done, the tests pass.", calls: [] })]));
    const text = words(view(done, [...STEPS, step(9, "model", { text: "All done, the tests pass.", calls: [] })]));
    expect(html).toContain('data-state="checked"');
    expect(text).toContain("Checked: the check passed");
    expect(text).toContain("Check, run by Promptly: npm test · exit code 0");
    expect(text).toContain("2 files changed");
    expect(text).toContain("src/app.py changed +1 −1");
    expect(text).toContain("NOTES.md new +3");
    // The AI's words are the reply, with no banner; the chips under them are Promptly's.
    expect(text).not.toContain("its own words, not checked");
    expect(html).toContain("The AI&#x27;s own words: Promptly didn&#x27;t check them.");
    expect(text).toMatch(/All done, the tests pass\. Check passed 2 files changed \$0\.03/);
    // Its closing words appear once.
    expect(text.split("All done, the tests pass.").length - 1).toBe(1);
    expect(text).not.toContain("Working…");
  });

  it("says 'not checked' when nothing was run, whatever the AI claims", () => {
    const s: TurnSummary = { ...SUMMARY, state: "not_checked", check: null, words: "Everything passes, fully verified!" };
    const text = words(<SummaryCard turn={{ ...TURN, status: "done", check_command: null }} summary={s} />);
    expect(text).toContain("Not checked");
    expect(text).toContain("No check command is set");
    expect(text).not.toContain("Checked: the check passed");
  });

  it("shows a failed check's output, flags a run that changed its own check, and admits when changes are unknown", () => {
    const s: TurnSummary = {
      ...SUMMARY,
      state: "check_failed",
      check: { ...SUMMARY.check!, passed: false, exit: 1, tail: "1 failed: expected 2", fix_rounds: 2, ran: 6 },
      files: null,
      flags: [{ code: "changed_check_files", files: ["tests/test_app.py"] }, { code: "changed_rules" }],
    };
    const text = words(<SummaryCard turn={{ ...TURN, status: "done" }} summary={s} />);
    expect(text).toContain("The check did not pass");
    expect(text).toContain("1 failed: expected 2");
    expect(text).toContain("sent back to be fixed 2 times");
    expect(text).toContain("changed files its own check uses (tests/test_app.py)");
    expect(text).toContain("changed PROMPTLY.md");
    expect(text).toContain("what changed isn't known here");
  });

  it("offers Continue for a run that failed or paused, and greys out one that was rewound", () => {
    const failed = words(view({ ...TURN, status: "failed", summary: { ...SUMMARY, state: "failed", check: null, error: "The AI service kept failing." } }, STEPS));
    expect(failed).toContain("Didn't finish");
    expect(failed).toContain("The AI service kept failing.");
    expect(failed).toContain("Continue");
    const steps = words(view({ ...TURN, status: "paused", pause_reason: "steps" }, STEPS));
    expect(steps).toContain("a lot of steps");
    expect(steps).toContain("Continue");
    const gone = draw(view({ ...TURN, status: "done", summary: SUMMARY, rewound: true }, STEPS));
    expect(gone).toContain("opacity-50");
    expect(gone).toContain("Taken back by a rewind");
  });
});

describe("the budget, the files, the history", () => {
  it("draws the budget meter", () => {
    const html = draw(<BudgetMeter spentMicros={4_600_000} budgetMicros={5_000_000} />);
    expect(html).toContain('aria-valuenow="92"');
    expect(html).toContain("$4.60 of $5.00 used");
  });

  it("says plainly when the computer is away and nothing is running", () => {
    expect(words(<Away name={null} working={false} />)).toContain("The computer is away");
    expect(words(<Away name="Desk PC" working={false} />)).toContain("You can still read everything here");
  });

  it("lists folders first, opens what is open, and marks what the last prompt changed", () => {
    const html = draw(
      <FileTree
        byFolder={{ "": [{ path: "README.md", dir: false, size: 5 }, { path: "src", dir: true, size: null }], src: [{ path: "src/app.py", dir: false, size: 6 }] }}
        open={new Set(["src"])}
        loading={new Set()}
        changed={new Set(["src/app.py"])}
        selected={null}
        onToggle={noop}
        onOpen={noop}
      />
    );
    expect(html.indexOf(">src<")).toBeLessThan(html.indexOf(">README.md<"));
    expect(html).toContain(">app.py<");
    expect(html.split("Changed by the last prompt").length - 1).toBe(2); // title + label, one file
  });

  it("offers Rewind to here and greys what was taken back", () => {
    const h: History = {
      turns: [
        { id: "t3", thread_id: "th", thread_title: "", seq: 3, prompt: "three", status: "done", state: "not_checked", files: 1, rewound: true, can_rewind: false, created_at: null },
        { id: "t2", thread_id: "th", thread_title: "", seq: 2, prompt: "two", status: "done", state: "checked", files: 2, rewound: false, can_rewind: true, created_at: null },
        { id: "t1", thread_id: "th", thread_title: "", seq: 1, prompt: "one", status: "running", state: null, files: 0, rewound: false, can_rewind: false, created_at: null },
      ],
      can_undo: true,
      rewind_does_not_restore: ["Anything that was pushed, published or sent somewhere else.", "Databases and anything else outside the project folder."],
    };
    const html = draw(<HistoryList history={h} busy={false} onRewind={noop} onUndo={noop} />);
    const text = words(<HistoryList history={h} busy={false} onRewind={noop} onUndo={noop} />);
    expect(html.split("Rewind to here").length - 1).toBe(1); // the one button: what a rewind does is said in the question it asks (rewind.tsx)
    expect(text).toContain("taken back by a rewind · 1 file changed");
    expect(text).toContain("check passed · 2 files changed");
    expect(text).toContain("working now");
    expect(text).toContain("Undo the rewind");
    expect(text).not.toContain("What a rewind can't put back");
  });

  it("colours a file's differences", () => {
    const html = draw(<Patch text={"--- before/a\n+++ after/a\n@@ -1 +1 @@\n-x = 1\n+x = 2"} />);
    expect(html).toContain("x = 1");
    expect((html.match(/bg-\[var\(--success\)\]\/15/g) ?? []).length).toBe(1);
    expect(words(<Patch text="" />)).toContain("No differences to show.");
  });
});

describe("a message sent while it works", () => {
  const sent = (more: Step[]) => activity([...STEPS, step(9, "steer", { id: "s1", text: "Make it blue instead" }), ...more], TURN).find((r) => r.kind === "message")!;

  it("is shown at once on the owner's side, saying when the AI reads it", () => {
    const row = sent([]);
    expect(row).toMatchObject({ kind: "message", text: "Make it blue instead", sent: "waiting" });
    expect(row.detail).toContain("the AI reads this before its next step");
    const html = draw(<TurnView turn={TURN} steps={[...STEPS, step(9, "steer", { id: "s1", text: "Make it blue instead" })]} output={{}} writing={undefined} gate={null} online computerName="PC" budgetMicros={1} spentMicros={0} busy={false} error={null} onStop={noop} onCarryOn={noop} onRaise={noop} />);
    expect(html).toContain('data-testid="sent-message"');
    expect(html).toContain('data-state="waiting"');
    expect(html).toContain("Make it blue instead");
  });

  it("says what became of it: read, asked next, or not read", () => {
    expect(sent([step(10, "steer_read", { ids: ["s1"] })]).detail).toContain("read by the AI");
    expect(sent([step(10, "steer_end", { ids: ["s1"], outcome: "new_prompt", turn: "t2" })]).detail).toContain("the work finished first, so this was asked next");
    expect(sent([step(10, "steer_end", { ids: ["s1"], outcome: "not_read" })]).detail).toContain("not read: the work was stopped first");
    expect(sentWords("waiting", { status: "paused" })).toContain("read when the work carries on");
    expect(sentWords("waiting", { status: "failed" })).toContain("if you press Continue");
  });

  it("is listed under its prompt in the history", () => {
    const h: History = {
      turns: [
        { id: "t1", thread_id: "th", thread_title: "", seq: 1, prompt: "Paint it red", status: "done", state: "not_checked", files: 1, rewound: false, can_rewind: true, created_at: null, messages: [{ text: "Make it blue instead", state: "read" }, { text: "And tea", state: "new_prompt" }] },
      ],
      can_undo: false,
      rewind_does_not_restore: [],
    };
    const text = words(<HistoryList history={h} busy={false} onRewind={noop} onUndo={noop} />);
    expect(text).toContain("Make it blue instead sent while it worked");
    expect(text).toContain("And tea sent while it worked; asked as the next prompt");
    expect(draw(<HistoryList history={h} busy={false} onRewind={noop} onUndo={noop} />).split("Rewind to here").length - 1).toBe(1);
  });
});

describe("a run that stopped itself", () => {
  const view = (turn: Turn, steps: Step[]) => (
    <TurnView turn={turn} steps={steps} output={{}} writing={undefined} gate={null} online computerName="PC" budgetMicros={1} spentMicros={0} busy={false} error={null} onStop={noop} onCarryOn={noop} onRaise={noop} />
  );
  const WHY = "The same command has failed in the same way 4 times in a row (npm test). The AI seems to be going in circles. Nothing more is spent until you say so.";

  it("going in circles: the reason in plain words, once, with Continue and Stop", () => {
    const el = view({ ...TURN, status: "paused", pause_reason: "stuck" }, [...STEPS, step(9, "note", { code: "paused_stuck", why: "same_failure", text: WHY })]);
    const text = words(el);
    expect(draw(el)).toContain('data-reason="stuck"');
    expect(text).toContain("Paused: it seems to be going in circles");
    expect(text.split("failed in the same way 4 times in a row (npm test)").length - 1).toBe(1);
    expect(text).toContain("Continue");
    expect(text).toContain("Stop here");
    // Without the note (an older page of history), there are still words.
    expect(words(view({ ...TURN, status: "paused", pause_reason: "stuck" }, STEPS))).toContain("going in circles, so it was paused");
  });

  it("a model that isn't using its tools is named, and the runaway guard says it is one", () => {
    const tools = words(view({ ...TURN, status: "paused", pause_reason: "tools" }, [...STEPS, step(9, "note", { code: "paused_tools", text: "acme/fast-1 isn't using its tools: 2 times in a row it wrote a tool call out as text. Choose another model for this project (under the message box), then press Continue." })]));
    expect(tools).toContain("Paused: this model isn't using its tools");
    expect(tools).toContain("acme/fast-1 isn't using its tools");
    expect(tools).toContain("Continue");
    expect(pausedTitle("ceiling")).toBe("Paused after a very long run");
    expect(pausedWords({ status: "paused", pause_reason: "ceiling" })).toContain("a guard against work that never ends");
    expect(pausedTitle("budget")).toBeNull();
  });
});

describe("checks: several, and ones found in the folder", () => {
  it("offers what was found as one-tap choices, and nothing when nothing was found", () => {
    const el = <CheckSuggestions suggestions={[{ command: "npm test", why: 'package.json has a "test" script' }, { command: "npm run lint", why: "x" }]} busy={false} onChoose={noop} onDismiss={noop} />;
    const text = words(el);
    expect(text).toContain("Add a check?");
    expect(text).toContain("npm test");
    expect(text).toContain("npm run lint");
    expect(text).toContain("Not now");
    expect(draw(<CheckSuggestions suggestions={[]} busy={false} onChoose={noop} onDismiss={noop} />)).toBe("");
  });

  it("pairs each check command with its own answer and numbers them", () => {
    const steps = [
      step(1, "check", { command: "npm test", attempt: 1, index: 1, of: 2 }, "k1"),
      step(2, "check_part", { command: "npm test", passed: true, exit: 0, tail: "ok" }, "k1"),
      step(3, "check", { command: "npm run lint", attempt: 1, index: 2, of: 2 }, "k2"),
    ];
    const rows = activity(steps, TURN);
    expect(rows[0]).toMatchObject({ text: "Promptly's check (1 of 2): npm test", state: "ok", detail: "passed", output: "ok" });
    expect(rows[1]).toMatchObject({ text: "Promptly's check (2 of 2): npm run lint", state: "running" });
  });

  it("shows each check in the evidence: passed, did not pass, not run", () => {
    const s: TurnSummary = {
      ...SUMMARY,
      state: "check_failed",
      check: {
        ...SUMMARY.check!,
        command: "npm test\nnpm run lint\nnpm run build",
        passed: false,
        exit: 1,
        tail: "2 lint errors",
        parts: [
          { command: "npm test", ran: true, passed: true, exit: 0 },
          { command: "npm run lint", ran: true, passed: false, exit: 1 },
          { command: "npm run build", ran: false },
        ],
      },
    };
    const text = words(<SummaryCard turn={{ ...TURN, status: "done" }} summary={s} />);
    expect(text).toContain("3 checks, run by Promptly in order. The one that decided it: npm run lint");
    expect(text).toContain("1. npm test passed");
    expect(text).toContain("2. npm run lint did not pass (exit 1)");
    expect(text).toContain("3. npm run build not run");
  });
});

describe("hidden secrets, and a computer that stays away", () => {
  it("says when something that looked like a secret was hidden in a step", () => {
    const steps = [
      step(1, "tool", { call_id: "c1", name: "read_file", args: { path: ".env" } }, "r1"),
      step(2, "result", { call_id: "c1", name: "read_file", ok: true, data: { text: "API_KEY=[secret hidden]", masked: 1 } }, "r1"),
      step(3, "tool", { call_id: "c2", name: "run_command", args: { command: "printenv" } }, "r2"),
      step(4, "result", { call_id: "c2", name: "run_command", ok: true, data: { exit: 0, head: "API_KEY=[secret hidden]\n", tail: "", masked: 2 } }, "r2"),
    ];
    const rows = activity(steps, { status: "done" });
    expect(rows.map((r) => r.masked)).toEqual([1, 2]);
    const shut = words(<TurnView turn={{ ...TURN, status: "running" }} steps={steps} output={{}} writing={undefined} gate={null} online computerName="PC" budgetMicros={1} spentMicros={0} busy={false} error={null} onStop={noop} onCarryOn={noop} onRaise={noop} />);
    // Said on the closed line too: it is a thing to know without opening anything.
    expect(shut).toContain("3 values that looked like a secret hidden");
    const text = words(<TurnView openSteps turn={{ ...TURN, status: "running" }} steps={steps} output={{}} writing={undefined} gate={null} online computerName="PC" budgetMicros={1} spentMicros={0} busy={false} error={null} onStop={noop} onCarryOn={noop} onRaise={noop} />);
    expect(text).toContain("1 value that looked like a secret was hidden here, from the AI too.");
    expect(text).toContain("2 values that looked like secrets were hidden here, from the AI too.");
    expect(maskedWords(1, false)).toBe("1 value that looked like a secret was hidden here. Open the file on your computer to see it.");
  });

  it("says exactly since when the computer has been away, and that the work carries on", () => {
    const now = new Date("2026-11-25T14:44:30").getTime();
    const since = new Date("2026-11-25T14:32:00").toISOString();
    expect(awayFor(since, now)).toMatchObject({ long: "12 minutes", minutes: 12 });
    expect(awayFor(new Date("2026-11-25T12:02:00").toISOString(), now)?.long).toBe("2 hours 42 min");
    expect(awayFor(null, now)).toBeNull();
    const long = words(<Away name="Desk PC" working since={since} now={now} />);
    expect(long).toContain("Desk PC has been away since");
    expect(long).toContain("(12 minutes)");
    expect(long).toContain("The work carries on by itself when the computer is back");
    expect(draw(<Away name="Desk PC" working since={since} now={now} />)).toContain('data-long="yes"');
    // In the first minutes it is said more lightly, with the time all the same.
    const short = draw(<Away name="Desk PC" working since={new Date(now - 60_000).toISOString()} now={now} />);
    expect(short).toContain('data-long="no"');
    expect(short).toContain("went away at");
    // The stream carries the time.
    let w = feed([hello({ online: false, away_since: since })]);
    expect(w.awaySince).toBe(since);
    w = feed([{ ev: "computer", online: true }], w);
    expect(w.awaySince).toBeNull();
    w = feed([{ ev: "computer", online: false, since }], w);
    expect(w.awaySince).toBe(since);
    expect(pausedWords({ status: "paused", pause_reason: "computer_paused" })).toContain("Pause was pressed in Promptly Desktop");
  });
});

describe("a prompt stopped while it was paused", () => {
  it("has only its state for a summary, and the page still draws", () => {
    const text = words(<SummaryCard turn={{ ...TURN, status: "stopped" }} summary={{ state: "stopped" } as TurnSummary} />);
    expect(text).toContain("Stopped");
    expect(text).toContain("stopped while it was paused");
  });

  it("a sandbox that never started gives the computer's own reason under Details, and says nothing changed", () => {
    const s: TurnSummary = {
      state: "failed",
      files: [],
      not_started: "sandbox",
      error: "The sandbox on your computer couldn't start, so nothing was run. What was done so far is kept: press Continue to try again.",
      error_detail: "iptables -N failed: execvpe(iptables) failed: No such file or directory",
    };
    const html = renderToStaticMarkup(<SummaryCard turn={{ ...TURN, status: "failed" }} summary={s} />);
    const text = words(<SummaryCard turn={{ ...TURN, status: "failed" }} summary={s} />);
    expect(text).toContain("The sandbox on your computer couldn't start, so nothing was run.");
    // The engine's words are there, behind a disclosure, not in the plain sentence.
    expect(html).toMatch(/<details[^>]*data-testid="error-detail"[^>]*><summary[^>]*>Details<\/summary>/);
    expect(text).toContain("What the computer said, word for word: iptables -N failed: execvpe(iptables) failed: No such file or directory");
    expect(text).toContain("Nothing was changed");
    expect(text).toContain("The sandbox never started, so nothing was run and nothing in the folder was touched.");
    expect(text).not.toContain("The computer was away when this ended");
    expect(text).not.toContain("Open Promptly Desktop on it to see why");
    // It ended before any work began, for another reason.
    expect(words(<SummaryCard turn={{ ...TURN, status: "failed" }} summary={{ ...s, not_started: "work", error_detail: undefined }} />)).toContain(
      "This ended before any work began, so nothing in the folder was touched."
    );
    // No reason from the computer: no empty Details.
    expect(renderToStaticMarkup(<SummaryCard turn={{ ...TURN, status: "failed" }} summary={{ ...s, error_detail: undefined }} />)).not.toContain("error-detail");
    // The computer really was away at the end: that is still said.
    expect(words(<SummaryCard turn={{ ...TURN, status: "failed" }} summary={{ state: "failed", files: null, error: "x" }} />)).toContain("The computer was away when this ended");
  });
});

describe("what is still to do and the decisions, under the jobs", () => {
  const none = { rules_file: "PROMPTLY.md", decisions: [], work: [] };
  const some = { rules_file: "PROMPTLY.md", decisions: [{ id: "d1", n: 1, text: "Use SQLite", struck: false }], work: [{ id: "w1", n: 1, text: "Write the tests", done: false }, { id: "w2", n: 2, text: "Old", done: true }] };

  it("takes no room when both lists are empty, and each list shows only when it has something", () => {
    expect(draw(<MemoryPanel memory={none} onStrike={noop} />)).toBe("");
    const both = words(<MemoryPanel memory={some} onStrike={noop} />);
    expect(both).toContain("Still to do Write the tests");
    expect(both).toContain("Decisions 1. Use SQLite Strike");
    expect(both).not.toContain("Old");
    const onlyWork = draw(<MemoryPanel memory={{ ...some, decisions: [] }} onStrike={noop} />);
    expect(onlyWork).toContain("memory-work");
    expect(onlyWork).not.toContain("Decisions");
    // The explainer is not in it any more.
    expect(both).not.toContain("three things");
  });

  it("the explainer lives on its own, and says which lists are empty", () => {
    expect(words(<MemoryAbout memory={none} />)).toBe(
      "The AI is given three things at every step: your rules (the file PROMPTLY.md in the project folder, if there is one), the decisions recorded and the list of what is still to do. Nothing is listed as still to do. No decisions are recorded yet."
    );
    expect(words(<MemoryAbout memory={some} />)).not.toContain("Nothing is listed");
  });
});
