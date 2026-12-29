// @vitest-environment jsdom
/** Every kind of step: it draws open and answered, it can be done with keys
 *  alone, and what is sent is what the server expects. */
import { act, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Step, StepKind, Try } from "@/api/study";

import { buildAnswer, draftFromAnswer, emptyDraft, isReady, secondGo, type Draft } from "./answers";
import { StepBody } from "./StepBody";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: /pointer: fine/.test(q), addEventListener() {}, removeEventListener() {} }));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const opts = (...ids: string[]) => ids.map((id) => ({ id, text: id.toUpperCase() }));
const PUBLIC: Partial<Record<StepKind, object>> = {
  explain: { title: "Same size", body_md: "Cut them.", key_points: [], diagram: null, angle: "plain" },
  mcq: { question_md: "Which?", options: opts("a", "b") },
  predict: { setup_md: "", question_md: "What then?", options: opts("a", "b") },
  spot_error: { intro_md: "Look", lines: opts("x1", "x2", "x3") },
  order_steps: { prompt_md: "Order", items: opts("i1", "i2", "i3") },
  match_pairs: { prompt_md: "Match", left: opts("l1", "l2"), right: opts("r1", "r2") },
  worked_example: { problem_md: "Sum", steps: [{ id: "w1", blank: false, text_md: "First" }, { id: "w2", blank: true, text_md: "Then?", options: opts("a", "b") }] },
  explain_back: { prompt_md: "Say it" },
  scenario: { scenario_md: "There", question_md: "What?" },
  capstone: { task_md: "Do it all", scope: "unit", title: "", concepts: [] },
  teach_student: { student_name: "Sam", opening_md: "Hi", max_turns: 3 },
  number: { question_md: "1/2 + 1/4?", unit: "", pad: "fraction" },
  bars: { question_md: "1/2 + 1/4?", mode: "add", pieces: [2, 4, 8], bars: [{ top: 1, bottom: 2 }, { top: 1, bottom: 4 }] },
  number_line: { question_md: "Where is 3/4?", from: "0", to: "1", step: "1/4", marks: ["0", "1"], start: "0", unit: "" },
  build_sentence: { prompt_md: "Say hello", tiles: opts("t1", "t2"), lang: "es" },
  tap_notes: { prompt_md: "Play C", low: 60, high: 71, in_order: false, names: true, count: 3 },
  do_it: { prompt_md: "Change chords", how: ["Slowly"], seconds: 60, beat: 60, notes: null },
};
const REVEAL: Partial<Record<StepKind, object>> = {
  mcq: { correct_id: "a", notes: {}, misconceptions: {}, explain_md: "" },
  predict: { correct_id: "a", notes: {}, misconceptions: {}, explain_md: "" },
  spot_error: { error_id: "x2", explain_md: "", correction: "Better", misconception: "" },
  order_steps: { order: ["i2", "i1", "i3"], explain_md: "" },
  match_pairs: { pairs: { l1: "r2", l2: "r1" }, explain_md: "" },
  worked_example: { blanks: { w2: "a" }, notes: {} },
  explain_back: { rubric: ["One"], model_answer_md: "So." },
  scenario: { rubric: ["One"], model_answer_md: "So." },
  capstone: { rubric: ["One"], rubric_concepts: ["c"], model_answer_md: "So." },
  teach_student: { misconception: "", rubric: ["One"], model_answer_md: "So." },
  number: { answer: "3/4", value: "3/4", calc: "1/2+1/4", explain_md: "" },
  bars: { answer: "3/4", value: "3/4", explain_md: "", together: 4 },
  number_line: { answer: "3/4", value: "3/4", explain_md: "" },
  build_sentence: { answer: "T2 T1", right: [["t2", "t1"]], explain_md: "" },
  tap_notes: { answer: "C E G", notes: [60, 64, 67], explain_md: "" },
  do_it: { explain_md: "" },
};
const step = (kind: StepKind, extra: object = {}): Step =>
  ({ id: `s-${kind}`, kind, role: "", status: "pending", public: { sources: [], ...PUBLIC[kind] }, hints_shown: [], hints_left: 0, answer: null, turns: [], tries: [], grade: null, reveal: null, objection: null, void: false, ...extra }) as unknown as Step;

let sent: Record<string, unknown> | null = null;
function Stage({ of, missed = null, locked = false }: { of: Step; missed?: Try | null; locked?: boolean }) {
  const [draft, setDraft] = useState<Draft>(() => (of.answer ? draftFromAnswer(of) : missed ? secondGo(of, missed) : emptyDraft(of)));
  return <StepBody step={of} draft={draft} setDraft={setDraft} locked={locked} sending={false} missed={missed} onCheck={(d) => isReady(of, d ?? draft) && (sent = buildAnswer(of, d ?? draft))} onTurn={() => {}} turning={false} turnError={null} />;
}
const draw = (ui: ReactNode) => ((sent = null), act(() => root.render(<MemoryRouter>{ui}</MemoryRouter>)));
const named = (name: string) => [...document.querySelectorAll<HTMLElement>("button, input, [role=slider]")].find((e) => (e.getAttribute("aria-label") ?? e.textContent) === name)!;
const id = (x: string) => document.querySelector<HTMLElement>(`[data-testid="${x}"]`)!;
const click = (el: Element) => act(() => void el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
const key = (el: Element, k: string) => act(() => void el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })));
const type = (el: HTMLElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

describe("every kind of step", () => {
  it.each(Object.keys(PUBLIC) as StepKind[])("%s is drawn, open, on the second go and answered", (kind) => {
    draw(<Stage of={step(kind)} />);
    expect(host.textContent!.length).toBeGreaterThan(0);
    if (!REVEAL[kind]) return;
    draw(<Stage key="again" of={step(kind)} missed={{ answer: {}, outcome: "wrong", nudge: "Look", kept: null }} />);
    for (const answer of [{ dont_know: true }, {}])
      draw(<Stage key={JSON.stringify(answer)} locked of={step(kind, { status: "answered", answer, reveal: REVEAL[kind], grade: { outcome: "wrong", detail: {} } })} />);
    if (kind !== "teach_student") expect(host.textContent).not.toMatch(/wrong|incorrect/i); // there it is the pretend student who is
  });

  it("a kind it doesn't know yet says so", () => {
    draw(<Stage of={step("from_the_future" as StepKind)} />);
    expect(host.textContent).toContain("can't be shown here yet");
  });
});

describe("with the keys", () => {
  it("a fraction: type, a stroke goes down, Enter sends", () => {
    draw(<Stage of={step("number")} />);
    type(id("study-top"), "3");
    key(id("study-top"), "/");
    expect(document.activeElement).toBe(id("study-bottom"));
    type(id("study-bottom"), "4");
    key(id("study-bottom"), "Enter");
    expect(sent).toEqual({ text: "3/4" });
  });

  it("letters don't get into the boxes", () => {
    draw(<Stage of={step("number")} />);
    type(id("study-top"), "3x");
    expect((id("study-top") as HTMLInputElement).value).toBe("3");
  });

  it("a number line: arrows move by one mark, it says where it is", () => {
    draw(<Stage of={step("number_line")} />);
    const point = id("study-point");
    key(point, "End");
    key(point, "ArrowLeft");
    expect(point.getAttribute("aria-valuetext")).toBe("1 mark before 1");
    key(point, "Enter");
    expect(sent).toEqual({ value: "3/4" });
  });

  it("a bar: cut it, shade it, and be told what is what", () => {
    draw(<Stage of={step("bars", { public: { sources: [], question_md: "Shade 1/2", mode: "shade", pieces: [1, 2, 4] } })} />);
    click(named("More pieces"));
    click(named("Piece 2 of 2"));
    expect(named("Piece 2 of 2").getAttribute("aria-pressed")).toBe("true");
    click(id("study-check"));
    expect(sent).toEqual({ pieces: 2, shaded: 1 });
  });

  it("a sentence and notes: tap, change your mind, check", () => {
    draw(<Stage of={step("build_sentence")} />);
    click(named("T1"));
    click(named("T1, take it back"));
    click(named("T2"));
    click(named("T1"));
    click(id("study-check"));
    expect(sent).toEqual({ order: ["t2", "t1"] });
  });

  it("a choice: the tap is the answer; the one tried before can't be picked again", () => {
    draw(<Stage of={step("mcq")} missed={{ answer: { option_id: "b" }, outcome: "wrong", nudge: "", kept: { not: ["b"] } }} />);
    const [a, b] = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="study-option"]')];
    expect(b.disabled).toBe(true);
    click(a);
    expect(sent).toEqual({ option_id: "a" });
  });

  it("something to do: says how it went, without a microphone", () => {
    draw(<Stage of={step("do_it")} />);
    click(id("study-went-getting"));
    expect(sent).toEqual({ went: "getting" });
  });
});
