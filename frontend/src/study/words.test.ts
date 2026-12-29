import { describe, expect, it } from "vitest";

import type { Concept, Subject, SubjectFull } from "@/api/study";

import { fresh, fromWords, gone, rowState, rowWords } from "./course/plan";
import { asLink, asMaterial } from "./course/material";
import { inFront, nextOf, under, weekWords } from "./home/words";
import { questionSays } from "./homework/says";
import { backOn, canWords, closedWords, nudgeWords } from "./lesson/says";
import { speechFor } from "./steps/speech";

const NOW = new Date(2026, 4, 6, 12);
const inDays = (n: number) => new Date(2026, 4, 6 + n, 12).toISOString();
const subject = (x: object = {}) => ({ id: "a", kind: "course", title: "Fractions", status: "active", archived: false, due_count: 0, back_at: null, next_concept: null, next_capstone: null, sheet: null, ...x }) as unknown as Subject;

describe("what is said after an answer", () => {
  const step = (x: object) => ({ kind: "mcq", tries: [], void: false, objection: null, reveal: null, answer: {}, grade: { outcome: "correct", feedback_md: "" }, ...x }) as never;

  it("never says wrong, and gives something to go on", () => {
    expect(nudgeWords(step({ tries: [{ outcome: "wrong", nudge: "Look at the bottoms." }] }))).toEqual({ title: "Not yet", text: "Look at the bottoms.", yes: false });
    expect(nudgeWords(step({ tries: [{ outcome: "partial", nudge: "" }] }))).toMatchObject({ title: "Nearly", text: "Have another look." });
    expect(nudgeWords(step({}))).toBeNull();
    for (const s of [step({ grade: { outcome: "wrong", feedback_md: "" } }), step({ answer: { dont_know: true }, grade: { outcome: "wrong" } }), step({ kind: "predict", grade: { outcome: "wrong" } })])
      expect(closedWords(s).title).not.toMatch(/wrong|incorrect|fail/i);
  });

  it("gives them their due when the teacher was wrong", () => {
    expect(closedWords(step({ grade: { outcome: "correct" }, objection: { state: "done", agreed: true, say: "Quite so." } }))).toEqual({ title: "You were right", text: "Quite so.", yes: true });
    expect(closedWords(step({ void: true }))).toMatchObject({ title: "This one doesn't count" });
  });

  it("says when something comes back", () => {
    expect([0, 1, 3, 8, 14, 60].map((n) => backOn(inDays(n), NOW))).toEqual(["today", "tomorrow", "on Saturday", "in a week", "in 2 weeks", "in 2 months"]);
    expect(canWords("Add fractions.")).toBe("You can add fractions.");
    expect(canWords("You can add")).toBe("You can add.");
    expect(canWords("  ")).toBe("");
  });
});

describe("homework", () => {
  const q = (x: object) => ({ done: null, tries: [], similar: null, shown: null, can_show: false, goes_left: 2, checked: null, ...x }) as never;

  it("says nothing before a go, and never the answer before it is shown", () => {
    expect(questionSays(q({}))).toBeNull();
    const s = questionSays(q({ tries: [{ outcome: "wrong", nudge: "Same size first.", real: true }] }));
    expect(s).toEqual({ title: "Not yet", text: "Same size first.", yes: false });
    expect(questionSays(q({ tries: [{ outcome: "wrong", nudge: "", real: false }] }))!.text).toContain("proper go");
  });

  it("says what came of looking again", () => {
    const missed = { tries: [{ outcome: "wrong", nudge: "Same size first.", real: true }] };
    expect(questionSays(q({ ...missed, look: { right: false, say: "I still get another number." } }))).toEqual({ title: "I looked again", text: "I still get another number.", yes: false });
    expect(questionSays(q({ ...missed, done: "alone", look: { right: true, say: "I had it wrong." } }))).toEqual({ title: "You were right", text: "I had it wrong.", yes: true });
  });

  it("knows the ways a question ends", () => {
    expect(questionSays(q({ done: "own" }))!.title).toBe("Yes, that was right already");
    expect(questionSays(q({ done: "alone", tries: [{}, {}] }))!.title).toBe("Yes, that's it");
    expect(questionSays(q({ done: "shown", similar: { done: true, right: true, tries: [] } }))!.yes).toBe(true);
    expect(questionSays(q({ done: "shown", similar: { done: true, right: false, tries: [], reveal: { answer: "3/4" } } }))!.text).toContain("The answer is 3/4.");
  });
});

describe("the first page", () => {
  it("knows what Start would open", () => {
    expect(nextOf(subject({ next_concept: { title: "Halves" } }))).toEqual({ title: "Halves", kind: "lesson" });
    expect(nextOf(subject({ kind: "sheet", title: "Sums", sheet: { left: 2 } }))).toEqual({ title: "Sums", kind: "sheet" });
    expect(nextOf(subject({ status: "complete", due_count: 1 }))?.kind).toBe("review");
    expect(nextOf(subject({ status: "building", next_concept: { title: "x" } }))).toBeNull();
  });

  it("says it in a line", () => {
    expect(under(subject({ status: "complete", back_at: inDays(1) }), NOW)).toBe("Learned. One question comes back tomorrow");
    expect(under(subject({ kind: "sheet", sheet: { left: 0 } }))).toBe("All done");
    expect(under(subject({ status: "building" }))).toBe("Making your plan");
    expect(weekWords([true, false, true])).toBe("2 days this week");
    expect(weekWords([])).not.toMatch(/0/);
  });

  it("puts the chosen one in front while it has something to do", () => {
    const a = subject({ id: "a", next_concept: { title: "x" } });
    const b = subject({ id: "b", next_concept: { title: "y" } });
    const done = subject({ id: "c", status: "complete" });
    expect(inFront([a, b], "b")?.id).toBe("b");
    expect(inFront([done, a], "c")?.id).toBe("a");
    expect(inFront([{ ...a, archived: true }], "a")).toBeNull();
  });
});

describe("the plan", () => {
  const c = (x: object) => ({ id: "c", state: "new", can: "", summary: "", origin: "planned", reason: "", due: false, due_at: null, ...x }) as unknown as Concept;
  const plan = (...ids: string[]) => ({ units: [{ concepts: ids.map((id) => c({ id })) }] }) as unknown as SubjectFull;

  it("marks what is done, now and later", () => {
    const s = { next_concept: { id: "c" } } as never;
    expect(rowState(s, c({ state: "mastered" }))).toBe("done");
    expect(rowState(s, c({}))).toBe("now");
    expect(rowState(s, c({ id: "z" }))).toBe("later");
    expect(rowWords(c({ state: "known" }), "done")).toBe("You knew this already.");
    expect(rowWords(c({ state: "mastered", due_at: inDays(1) }), "done", NOW)).toContain("tomorrow");
  });

  it("sees what came and what went", () => {
    expect(fresh(plan("a", "b"), plan("a", "c"))).toEqual(["c"]);
    expect(gone(plan("a", "b"), plan("a", "c"))).toEqual(["b"]);
    expect(fresh(undefined, plan("a"))).toEqual([]);
  });

  it("never says all of it was read when some of it wasn't", () => {
    expect(fromWords({ read: true, note: "Page 9 is a picture or empty, so it isn't used.", pages: 12 })).toContain("Page 9");
    expect(fromWords({ read: true, note: "", pages: 12 })).toBe("12 pages, all read");
    expect(fromWords({ read: false, note: "", pages: null })).toBe("This couldn't be read");
  });

  it("takes an address as it is typed, and nothing that isn't one", () => {
    expect(asLink("example.org/tides")).toBe("https://example.org/tides");
    for (const bad of ["tides", "two words.org", "javascript:alert(1)", "file:///c:/x", ""]) expect(asLink(bad)).toBeNull();
    expect(asMaterial([{ kind: "file", id: "1", name: "" }, { kind: "link", id: "https://example.org", name: "" }])).toEqual({ file_ids: ["1"], note_ids: [], links: ["https://example.org"] });
  });
});

describe("read aloud", () => {
  it("says the new steps too, and never the answer", () => {
    const say = (kind: string, pub: object) => speechFor({ kind, public: { sources: [], ...pub } } as never);
    expect(say("bars", { question_md: "How much together?", bars: [{ top: 1, bottom: 2 }, { top: 1, bottom: 4 }] })).toContain("One bar is 1 over 2. One bar is 1 over 4.");
    expect(say("do_it", { prompt_md: "Change chords.", how: ["Slowly", "Then faster"] })).toContain("2. Then faster");
    for (const kind of ["number", "number_line"]) expect(say(kind, { question_md: "Where?" })).toBe("Where?");
    for (const kind of ["build_sentence", "tap_notes"]) expect(say(kind, { prompt_md: "Say it" })).toBe("Say it");
  });
});
