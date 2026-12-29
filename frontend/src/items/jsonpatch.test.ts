// Changes kept for later, on a file that has moved on since.
import { describe, expect, it } from "vitest";

import { applyKept, applyPatch, changes, diff, draftOf } from "./jsonpatch";

const set = (id: string, more: object = {}) => ({ id, reps: 8, done: false, ...more });
const file = () => ({
  settings: { units: "kg" },
  active: { id: "w9", notes: "", exercises: [{ id: "e1", sets: [set("t1"), set("t2")] }] } as null | { id: string; notes: string; exercises: { id: string; sets: object[] }[] },
  workouts: [{ id: "w1", notes: "" }, { id: "w2", notes: "" }] as { id: string; notes: string; exercises?: { id: string; sets: object[] }[] }[],
});

/** What was changed from ``a`` to ``b``, replayed on ``now``. */
function replay(a: object, b: object, now: object) {
  const { draft, done } = draftOf(now);
  applyKept(draft, changes(a, b));
  return done() as ReturnType<typeof file>;
}

describe("a change kept for later", () => {
  it("finds its workout again, whatever was put before it", () => {
    const a = file();
    const b = file();
    b.workouts[1].notes = "good one";
    const now = file();
    now.workouts.unshift({ id: "w0", notes: "" });
    expect(replay(a, b, now).workouts).toEqual([{ id: "w0", notes: "" }, { id: "w1", notes: "" }, { id: "w2", notes: "good one" }]);
  });
  it("follows a live workout that another device has finished", () => {
    const a = file();
    const b = file();
    b.active!.exercises[0].sets[1] = set("t2", { done: true, reps: 7 });
    const now = file();
    now.workouts.push(now.active!);
    now.active = null;
    const out = replay(a, b, now);
    expect(out.active).toBeNull();
    expect(out.workouts[2].exercises![0].sets).toEqual([set("t1"), set("t2", { done: true, reps: 7 })]);
  });
  it("is one change when it had already arrived", () => {
    const a = file();
    const b = file();
    b.active!.exercises[0].sets.push(set("t3"));
    b.workouts.splice(1, 0, { id: "w5", notes: "" });
    expect(replay(a, b, b)).toEqual(b);
    expect(replay(a, b, a)).toEqual(b);
  });
  it("doesn't touch another live workout than the one it was about", () => {
    const a = file();
    const b = { ...file(), active: null };
    const now = file();
    now.active!.id = "w10";
    expect(replay(a, b, now).active!.id).toBe("w10");
    const c = file();
    c.active!.notes = "hard";
    expect(replay(a, c, now).active!.notes).toBe("");
  });
  it("leaves out what was about something that's gone", () => {
    const a = file();
    const b = file();
    b.workouts[0].notes = "x";
    b.settings.units = "lb";
    const now = file();
    now.workouts.shift();
    const out = replay(a, b, now);
    expect(out.workouts).toHaveLength(1);
    expect(out.settings.units).toBe("lb");
  });
  it("removes, moves and replaces like the plain one", () => {
    const list = (...ids: string[]) => ({ x: ids.map((id) => ({ id, n: 1 })), plain: [1, 2, 3] });
    for (const [a, b] of [
      [list("a", "b", "c", "d"), list("a", "d")],
      [list("a", "b", "c"), list("c", "a", "b")],
      [list("a"), list("z", "a", "y", "q")],
      [list("a", "b"), { ...list("b", "a"), plain: [3] }],
      [list("a", "b", "c"), list()],
    ]) {
      expect(applyPatch(a, diff(a, b))).toEqual(b);
      expect(replay(a, b, a)).toEqual(b);
    }
  });
});

describe("a draft", () => {
  it("copies only what is touched", () => {
    const base = file();
    const { draft, done } = draftOf(base);
    draft.active!.exercises[0].sets.push(set("t3"));
    const out = done();
    expect(out.workouts).toBe(base.workouts);
    expect(out.active).not.toBe(base.active);
    expect(base.active!.exercises[0].sets).toHaveLength(2);
    expect(diff(base, out)).toHaveLength(1);
  });
  it("takes new, replaced and removed parts", () => {
    const base = file();
    const { draft, done } = draftOf(base) as { draft: any; done: () => any };
    draft.active = null;
    draft.extra = { a: 1 };
    delete draft.settings;
    expect(done()).toEqual({ active: null, workouts: base.workouts, extra: { a: 1 } });
  });
});

describe("a change kept for later, landed or not", () => {
  type Doc = { list: { id: string; n?: number }[]; log: { day: string; v: number }[]; name?: string };
  const doc = (ids: string[], more: Partial<Doc> = {}): Doc => ({ list: ids.map((id) => ({ id })), log: [], ...more });
  const tick = (day: string, v = 1) => ({ day, v });
  const log = (...l: Doc["log"]) => doc([], { log: l });
  const cases: [string, Doc, Doc][] = [
    ["one added", doc(["a"]), doc(["a", "b"])],
    ["one added in front", doc(["a"]), doc(["b", "a"])],
    ["one taken out", doc(["a", "b", "c"]), doc(["a", "c"])],
    ["one taken out and another changed", doc(["a", "b", "c"]), { ...doc([]), list: [{ id: "b" }, { id: "c", n: 2 }] }],
    ["a field", doc(["a"]), doc(["a"], { name: "x" })],
    ["a tick without an id", log(), log(tick("1"))],
    ["a second glass, the same as the first", log(tick("1")), log(tick("1"), tick("1"))],
    ["a tick taken back", log(tick("1"), tick("2"), tick("3")), log(tick("1"), tick("3"))],
    ["one of two the same taken back", log(tick("1"), tick("1")), log(tick("1"))],
    ["a tick that counts for more now", log(tick("1"), tick("2")), log(tick("1", 4), tick("2"))],
    ["ticks in another order", log(tick("1"), tick("2")), log(tick("2"), tick("1"))],
    ["all gone", log(tick("1"), tick("2")), log()],
  ];
  it.each(cases)("%s: does nothing when it had landed", (_, a, b) => expect(replay(a, b, b)).toEqual(b));
  it.each(cases)("%s: is made when it hadn't", (_, a, b) => expect(replay(a, b, a)).toEqual(b));
  it("landed, and somebody added more since", () => {
    expect(replay(doc(["a", "b"]), doc(["a", "b", "c"]), doc(["a", "b", "c", "d"]))).toEqual(doc(["a", "b", "c", "d"]));
    expect(replay(log(tick("1")), log(tick("1"), tick("2")), log(tick("0"), tick("1"), tick("2")))).toEqual(log(tick("0"), tick("1"), tick("2")));
  });
  it("takes out the one it meant, wherever it is now", () => {
    expect(replay(doc(["a", "b"]), doc(["b"]), doc(["x", "a", "b"]))).toEqual(doc(["x", "b"]));
    expect(replay(log(tick("1"), tick("2")), log(tick("2")), log(tick("0"), tick("1"), tick("2")))).toEqual(log(tick("0"), tick("2")));
  });
  it("reads what an older version kept", () => {
    const { draft, done } = draftOf(log(tick("1")));
    applyKept(draft, [{ op: "add", path: "/log/-", value: tick("2") }, { op: "remove", path: "/log/0" }]);
    expect(done()).toEqual(log(tick("2")));
  });
});
