import { describe, expect, it } from "vitest";

import type { Step, StepKind } from "@/api/study";

import { buildAnswer, canSayDontKnow, clearPair, draftFromAnswer, emptyDraft, fractionText, isInstant, isReady, isTap, moveItem, secondGo, setPair } from "./answers";

function step<K extends StepKind>(kind: K, pub: object, extra: Partial<Step> = {}): Step {
  return {
    id: "s1", session_id: "se", concept_id: "c", position: 1, kind, role: "", status: "pending", graded: kind !== "explain",
    public: { sources: [], ...pub } as never, hints_shown: [], hints_left: 2, confidence: null, answer: null, turns: [], asks: [],
    grade: null, reveal: null, created_at: "", answered_at: null, ...extra,
  } as Step;
}
const opts = (...ids: string[]) => ids.map((id) => ({ id, text: id.toUpperCase() }));

describe("the answer sent for each kind of step", () => {
  it("explain: always ready, sends nothing", () => {
    const s = step("explain", { title: "", body_md: "", key_points: [], diagram: null, angle: "plain" });
    expect(isReady(s, emptyDraft(s))).toBe(true);
    expect(buildAnswer(s, emptyDraft(s))).toEqual({});
  });

  it("mcq and predict: the chosen option", () => {
    for (const kind of ["mcq", "predict"] as const) {
      const s = step(kind, { question_md: "?", options: opts("a", "b") });
      const d = emptyDraft(s);
      expect(isReady(s, d)).toBe(false);
      d.optionId = "b";
      expect(isReady(s, d)).toBe(true);
      expect(buildAnswer(s, d)).toEqual({ option_id: "b" });
    }
  });

  it("spot the error: the chosen line", () => {
    const s = step("spot_error", { intro_md: "", lines: opts("l1", "l2") });
    const d = { ...emptyDraft(s), lineId: "l2" };
    expect(isReady(s, emptyDraft(s))).toBe(false);
    expect(buildAnswer(s, d)).toEqual({ line_id: "l2" });
  });

  it("order the steps: starts in the order given, sends every id in the learner's order", () => {
    const s = step("order_steps", { prompt_md: "", items: opts("x", "y", "z") });
    const d = emptyDraft(s);
    expect(d.order).toEqual(["x", "y", "z"]);
    expect(isReady(s, d)).toBe(true);
    d.order = moveItem(d.order, 2, 0);
    expect(buildAnswer(s, d)).toEqual({ order: ["z", "x", "y"] });
    expect(isReady(s, { ...d, order: ["z", "x"] })).toBe(false);
    expect(isReady(s, { ...d, order: ["z", "x", "x"] })).toBe(false);
  });

  it("match pairs: every left once, each right once", () => {
    const s = step("match_pairs", { prompt_md: "", left: opts("l1", "l2"), right: opts("r1", "r2") });
    let d = emptyDraft(s);
    d = { ...d, pairs: setPair(d.pairs, "l1", "r2") };
    expect(isReady(s, d)).toBe(false);
    d = { ...d, pairs: setPair(d.pairs, "l2", "r1") };
    expect(isReady(s, d)).toBe(true);
    expect(buildAnswer(s, d)).toEqual({ pairs: { l1: "r2", l2: "r1" } });
    // Giving l2 the right side l1 holds takes it away from l1.
    d = { ...d, pairs: setPair(d.pairs, "l2", "r2") };
    expect(d.pairs).toEqual({ l2: "r2" });
    expect(isReady(s, d)).toBe(false);
    expect(clearPair({ l1: "r1" }, "l1")).toEqual({});
  });

  it("worked example: an option for every blank step, and only those", () => {
    const s = step("worked_example", {
      problem_md: "",
      steps: [
        { id: "w1", blank: false, text_md: "shown" },
        { id: "w2", blank: true, text_md: "next?", options: opts("a", "b") },
        { id: "w3", blank: true, text_md: "then?", options: opts("c", "d") },
      ],
    });
    const d = emptyDraft(s);
    d.blanks = { w2: "a" };
    expect(isReady(s, d)).toBe(false);
    d.blanks = { w2: "a", w3: "d", w1: "junk" };
    expect(isReady(s, d)).toBe(true);
    expect(buildAnswer(s, d)).toEqual({ blanks: { w2: "a", w3: "d" } });
  });

  it("written kinds: trimmed text, at least two characters", () => {
    for (const kind of ["explain_back", "scenario"] as const) {
      const s = step(kind, { prompt_md: "", scenario_md: "", question_md: "" });
      expect(isReady(s, { ...emptyDraft(s), text: " a " })).toBe(false);
      const d = { ...emptyDraft(s), text: "  the moon pulls  " };
      expect(isReady(s, d)).toBe(true);
      expect(buildAnswer(s, d)).toEqual({ text: "the moon pulls" });
    }
  });

  it("teach the student: ready after one turn, sends nothing", () => {
    const s = step("teach_student", { student_name: "Sam", opening_md: "", max_turns: 3 });
    expect(isReady(s, emptyDraft(s))).toBe(false);
    const said = { ...s, turns: [{ role: "learner" as const, text: "hi" }] };
    expect(isReady(said, emptyDraft(said))).toBe(true);
    expect(buildAnswer(said, emptyDraft(said))).toEqual({});
  });
});

describe("the steps done by hand", () => {
  it("a typed number: as it stands", () => {
    const s = step("number", { question_md: "", pad: "number" });
    expect(isReady(s, emptyDraft(s))).toBe(false);
    expect(isReady(s, { ...emptyDraft(s), text: "," })).toBe(false);
    expect(buildAnswer(s, { ...emptyDraft(s), text: " 0,5 " })).toEqual({ text: "0,5" });
  });

  it("a fraction in its boxes: whole, half filled or with nothing under it", () => {
    const s = step("number", { question_md: "", pad: "fraction" });
    const put = (whole: string, top: string, bottom: string) => ({ ...emptyDraft(s), whole, top, bottom });
    expect(isReady(s, put("", "", "4"))).toBe(false);
    expect(isReady(s, put("", "3", "0"))).toBe(false);
    expect(isReady(s, put("", "3", "4"))).toBe(true);
    expect(isReady(s, put("", "3", ""))).toBe(true); // a whole number is an answer
    expect(isReady(s, put("1", "3", ""))).toBe(false);
    expect(buildAnswer(s, put("1", "3", "4"))).toEqual({ text: "1 3/4" });
    expect(fractionText({ whole: "", top: "7", bottom: "" })).toBe("7");
  });

  it("bars: the sum in its boxes, or what is shaded", () => {
    const sum = step("bars", { question_md: "", mode: "sum", bars: [] });
    expect(buildAnswer(sum, { ...emptyDraft(sum), top: "3", bottom: "4", pieces: 4 })).toEqual({ text: "3/4", pieces: 4 });
    expect(buildAnswer(sum, { ...emptyDraft(sum), top: "3", bottom: "4" })).toEqual({ text: "3/4" });
    const shade = step("bars", { question_md: "", mode: "shade" });
    expect(isReady(shade, { ...emptyDraft(shade), pieces: 4 })).toBe(false);
    expect(buildAnswer(shade, { ...emptyDraft(shade), pieces: 4, shaded: [0, 2, 3] })).toEqual({ pieces: 4, shaded: 3 });
  });

  it("a number line, a sentence, notes and something to do", () => {
    const line = step("number_line", { question_md: "" });
    expect(isReady(line, emptyDraft(line))).toBe(false);
    expect(buildAnswer(line, { ...emptyDraft(line), point: "5/8" })).toEqual({ value: "5/8" });
    const sentence = step("build_sentence", { prompt_md: "", tiles: opts("t1", "t2") });
    expect(buildAnswer(sentence, { ...emptyDraft(sentence), tiles: ["t2", "t1"] })).toEqual({ order: ["t2", "t1"] });
    const notes = step("tap_notes", { prompt_md: "", in_order: true, count: 3 });
    expect(isReady(notes, { ...emptyDraft(notes), notes: [60, 64] })).toBe(false);
    expect(buildAnswer(notes, { ...emptyDraft(notes), notes: [60, 64, 67] })).toEqual({ notes: [60, 64, 67] });
    const doit = step("do_it", { prompt_md: "", how: [] });
    expect(isReady(doit, emptyDraft(doit))).toBe(false);
    expect(buildAnswer(doit, { ...emptyDraft(doit), went: "getting", heard: 2 })).toEqual({ went: "getting", heard: 2 });
    expect(buildAnswer(doit, { ...emptyDraft(doit), went: "easy" })).toEqual({ went: "easy" });
  });
});

describe("the second go", () => {
  const go = (answer: object, kept: object | null = null) => ({ answer, kept, outcome: "wrong", nudge: "" }) as never;

  it("keeps what was right and clears the rest", () => {
    const pairs = step("match_pairs", { prompt_md: "", left: opts("l1", "l2", "l3"), right: opts("r1", "r2", "r3") });
    expect(secondGo(pairs, go({ pairs: { l1: "r1", l2: "r3", l3: "r2" } }, { pairs: ["l1"] })).pairs).toEqual({ l1: "r1" });
    const words = step("build_sentence", { prompt_md: "", tiles: opts("a", "b", "c") });
    expect(secondGo(words, go({ order: ["a", "c", "b"] }, { first: 1 })).tiles).toEqual(["a"]);
    const worked = step("worked_example", { problem_md: "", steps: [{ id: "w1", blank: true, text_md: "", options: opts("a", "b") }, { id: "w2", blank: true, text_md: "", options: opts("c", "d") }] });
    expect(secondGo(worked, go({ blanks: { w1: "a", w2: "c" } }, { blanks: ["w1"] })).blanks).toEqual({ w1: "a" });
  });

  it("starts empty where the first try would only be in the way, and keeps written words", () => {
    const n = step("number", { question_md: "", pad: "fraction" });
    expect(fractionText(secondGo(n, go({ text: "3/6" })))).toBe("");
    const mcq = step("mcq", { question_md: "", options: opts("a", "b") });
    expect(secondGo(mcq, go({ option_id: "a" })).optionId).toBeNull();
    const text = step("explain_back", { prompt_md: "" });
    expect(secondGo(text, go({ text: "The sea pushes" })).text).toBe("The sea pushes");
  });
});

describe("helpers", () => {
  it("shows a fraction again in its boxes", () => {
    const s = step("number", { question_md: "", pad: "mixed" }, { answer: { text: "1 3/4" } });
    expect(draftFromAnswer(s)).toMatchObject({ whole: "1", top: "3", bottom: "4" });
  });

  it("a tap is the answer for choices only", () => {
    expect(isTap("mcq")).toBe(true);
    expect(isTap("order_steps")).toBe(false);
  });

  it("offers I-do-not-know on graded kinds except the student chat", () => {
    expect(canSayDontKnow("mcq")).toBe(true);
    expect(canSayDontKnow("explain_back")).toBe(true);
    expect(canSayDontKnow("explain")).toBe(false);
    expect(canSayDontKnow("teach_student")).toBe(false);
  });

  it("knows which kinds are marked at once", () => {
    expect(isInstant("order_steps")).toBe(true);
    expect(isInstant("scenario")).toBe(false);
  });

  it("moveItem ignores moves that go nowhere", () => {
    const o = ["a", "b", "c"];
    expect(moveItem(o, 0, 0)).toBe(o);
    expect(moveItem(o, 0, 5)).toBe(o);
    expect(moveItem(o, 0, 2)).toEqual(["b", "c", "a"]);
  });

  it("rebuilds what was sent, to show an answered step again", () => {
    const s = step("match_pairs", { prompt_md: "", left: opts("l1"), right: opts("r1") }, { answer: { pairs: { l1: "r1" } } });
    expect(draftFromAnswer(s).pairs).toEqual({ l1: "r1" });
    const o = step("order_steps", { prompt_md: "", items: opts("x", "y") }, { answer: { order: ["y", "x"] } });
    expect(draftFromAnswer(o).order).toEqual(["y", "x"]);
    const dk = step("order_steps", { prompt_md: "", items: opts("x", "y") }, { answer: { dont_know: true } });
    expect(draftFromAnswer(dk).order).toEqual(["x", "y"]);
  });
});
