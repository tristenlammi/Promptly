import { describe, expect, it } from "vitest";

import { aimOf, allDone, bestOf, dropSet, endOf, finish, kept, later, logSet, makeExercise, missing, nextAfter, openSets, openWarmups, putBack, removeWorkout, reopen, restAfter, setAim, start, swapIn, toWarmUp, warmedUp, warmupFor, whereNow } from "./live";
import { buildActive, historyIndex, recordBook } from "./science";
import { counter, did, file, library, past, rx } from "./testdata";
import type { Workout, WorkoutData } from "./types";

const AT = (min: number) => new Date(Date.UTC(2026, 10, 2, 7, 0) + min * 60_000).toISOString();

function going(over: Partial<WorkoutData> = {}, plan = [rx("bench_press", 2), rx("barbell_row", 2), rx("cable_curl", 1)]) {
  const d = file({
    planned: [{ id: "s1", date: "2026-11-02", name: "Upper body", exercises: plan, status: "planned" }],
    workouts: [past("w0", "2026-10-28", { bench_press: [[80, 8], [80, 8]], cable_curl: [[20, 12]] })],
    ...over,
  });
  const lib = library(d);
  const made = buildActive(d, lib, historyIndex(d), counter(), { name: "Upper body", rxs: plan, sessionId: "s1", startedAt: AT(0) });
  start(d, made);
  return { d, lib, w: d.active as Workout, s: d.settings };
}
const [BENCH, ROW, CURL] = [0, 1, 2];

function doOne(w: Workout, i: number, min: number, kg = 80, reps = 8) {
  const we = w.exercises[i];
  logSet(w, we.id, { id: openSets(we)[0].id, kg, reps, at: AT(min) });
}

describe("set by set", () => {
  it("goes on where it was left, also after it was closed", () => {
    const { w } = going();
    expect(whereNow(w)).toBe(w.exercises[BENCH].id);
    doOne(w, BENCH, 5);
    expect(whereNow(w)).toBe(w.exercises[BENCH].id);
    doOne(w, BENCH, 9);
    expect(whereNow(w)).toBe(w.exercises[ROW].id);
    // Somebody was in the way: curls first, then back to the rows.
    doOne(w, CURL, 12, 20, 12);
    expect(whereNow(w)).toBe(w.exercises[ROW].id);
    doOne(w, ROW, 15);
    doOne(w, ROW, 18);
    expect(allDone(w)).toBe(true);
    expect(nextAfter(w, w.exercises[ROW].id)).toBeNull();
  });
  it("counts one press once, and the next set starts from what was lifted", () => {
    const { w } = going();
    const we = w.exercises[BENCH];
    const id = openSets(we)[0].id;
    logSet(w, we.id, { id, kg: 82.5, reps: 7, at: AT(5) }, { until: AT(8), seconds: 180 });
    logSet(w, we.id, { id, kg: 82.5, reps: 7, at: AT(5) }, { until: AT(8), seconds: 180 });
    expect(we.sets.filter((x) => x.done)).toHaveLength(1);
    expect(we.sets.find((x) => x.id === id)).toMatchObject({ kg: 82.5, reps: 7, done: true });
    expect(aimOf(we, library().get("bench_press"), file().settings).kg).toBe(82.5);
    expect(w.rest_until).toBe(AT(8));
  });
  it("keeps what the dials say", () => {
    const { w, s, lib } = going();
    const we = w.exercises[BENCH];
    const ex = lib.get("bench_press");
    setAim(w, we.id, { kg: 60 }, { ex, s });
    expect(aimOf(we, ex, s).kg).toBe(60);
    expect(openWarmups(we).at(-1)?.suggest_kg).toBeLessThan(60);
  });
  it("starts light where nothing is known", () => {
    const { s, lib } = going();
    const make = (id: string) => makeExercise(lib.get(id), undefined, s, counter(), { sets: 3 });
    expect(aimOf(make("back_squat"), lib.get("back_squat"), s).kg).toBe(20);
    const row = aimOf(make("seated_cable_row"), lib.get("seated_cable_row"), s).kg ?? 0;
    expect(row).toBeGreaterThan(0);
    expect(row).toBeLessThan(40);
    expect(aimOf(make("plank"), lib.get("plank"), s)).toMatchObject({ reps: null, seconds: 30 });
    expect(aimOf(make("pullup"), lib.get("pullup"), s).kg).toBeNull();
  });
  it("warms up with one tap, and never after the first set", () => {
    const { w, s, lib } = going();
    const we = w.exercises[BENCH];
    expect(toWarmUp(we)).toBe(true);
    const ramp = warmupFor(we, lib.get("bench_press"), s, 80);
    warmedUp(w, we.id, ramp.map((x, i) => ({ id: `u${i}`, type: "warmup", ...x, done: true, at: AT(1) })));
    expect(toWarmUp(we)).toBe(false);
    expect(openSets(we)).toHaveLength(2);
    expect(whereNow(w)).toBe(we.id);
    doOne(w, BENCH, 5);
    warmedUp(w, we.id, []);
    expect(we.sets.filter((x) => x.type === "warmup")).toHaveLength(ramp.length);
  });
  it("takes a set back to do again, or out", () => {
    const { w } = going();
    const we = w.exercises[BENCH];
    doOne(w, BENCH, 5);
    const id = we.sets.find((x) => x.done)?.id ?? "";
    dropSet(w, we.id, id, true);
    expect(openSets(we).map((x) => x.id)[0]).toBe(id);
    dropSet(w, we.id, id, false);
    expect(openSets(we)).toHaveLength(1);
  });
});

describe("rest", () => {
  it("is as long as the exercise asks, and none after the last set", () => {
    const { w, s, lib } = going();
    doOne(w, BENCH, 5);
    expect(restAfter(w, w.exercises[BENCH].id, lib, s)).toBe(180);
    for (const [i, m] of [[BENCH, 8], [ROW, 12], [ROW, 15], [CURL, 18]]) doOne(w, i, m);
    expect(restAfter(w, w.exercises[CURL].id, lib, s)).toBe(0);
    w.fly = true;
    expect(restAfter(w, w.exercises[CURL].id, lib, s)).toBe(90);
    expect(restAfter(w, w.exercises[CURL].id, lib, { ...s, rest_timer: false })).toBe(0);
  });
  it("comes in a superset when both are done", () => {
    const { w, s, lib } = going({}, [rx("bench_press", 2, { superset: "A" }), rx("barbell_row", 2, { superset: "A" })]);
    const [a, b] = w.exercises.map((x) => x.id);
    doOne(w, 0, 5);
    expect([nextAfter(w, a), restAfter(w, a, lib, s)]).toEqual([b, 0]);
    doOne(w, 1, 6);
    expect([nextAfter(w, b), restAfter(w, b, lib, s)]).toEqual([a, 180]);
  });
});

describe("taken?", () => {
  it("does it later, or something else with what was done kept", () => {
    const { d, w, lib, s } = going();
    later(w, w.exercises[BENCH].id);
    expect(w.exercises.map((x) => x.exercise_id)).toEqual(["barbell_row", "cable_curl", "bench_press"]);
    doOne(w, 0, 5, 70, 8);
    const made = makeExercise(lib.get("seated_cable_row"), historyIndex(d).get("seated_cable_row"), s, counter(), { sets: 1, warm: false });
    swapIn(w, w.exercises[0].id, { ...made, id: "new" });
    swapIn(w, w.exercises[0].id, { ...made, id: "new" });
    expect(w.exercises.map((x) => [x.exercise_id, x.sets.length])).toEqual([["barbell_row", 1], ["seated_cable_row", 1], ["cable_curl", 1], ["bench_press", w.exercises[3].sets.length]]);
    expect(whereNow(w)).toBe("new");
  });
});

describe("the end", () => {
  it("ticks the plan, keeps only what was really done, and can be taken back", () => {
    const { d, w } = going();
    const id = w.id;
    doOne(w, BENCH, 5);
    warmedUp(w, w.exercises[ROW].id, [did("u1", 20, 10, { type: "warmup" })]);
    const was = structuredClone(w);
    finish(d, id, AT(50));
    expect(d.active).toBeNull();
    expect(d.planned[0]).toMatchObject({ status: "done", workout_id: id });
    expect(d.workouts.at(-1)?.exercises.map((x) => x.exercise_id)).toEqual(["bench_press"]);
    reopen(d, was);
    expect(d.active).toEqual(was);
    expect(d.planned[0].status).toBe("planned");
    finish(d, id, AT(50));
    removeWorkout(d, id);
    expect([d.workouts.length, d.planned[0].status]).toEqual([1, "planned"]);
  });
  it("isn't one with only warm-ups", () => {
    const { d, w } = going();
    warmedUp(w, w.exercises[BENCH].id, [did("u1", 20, 10, { type: "warmup" })]);
    finish(d, w.id, AT(10));
    expect(d.active?.id).toBe(w.id);
    expect(d.planned[0].status).toBe("planned");
  });
  it("was when the last set was, if it lay open all evening", () => {
    const { w } = going();
    doOne(w, BENCH, 5);
    expect(endOf(w, AT(20))).toBe(AT(20));
    expect(endOf(w, AT(300))).toBe(AT(5));
  });
  it("saves the one that was still open when another starts", () => {
    const { d, w } = going();
    doOne(w, BENCH, 5);
    start(d, { ...w, id: "w2", exercises: [], started_at: AT(600) });
    expect(d.active?.id).toBe("w2");
    expect(d.workouts.map((x) => x.id)).toContain(w.id);
  });
});

describe("kept on the phone", () => {
  it("comes back when the app was closed before anything was saved", () => {
    const { d, w } = going();
    const before = structuredClone(d);
    doOne(w, BENCH, 5);
    const k = { workout: structuredClone(w), finished: false };
    expect(missing(before, k)).toBe(true);
    putBack(before, k);
    expect(before.active?.exercises[BENCH].sets.filter((x) => x.done)).toHaveLength(1);
    expect(missing(before, k)).toBe(false);
    const never = file();
    putBack(never, k);
    expect(never.active?.id).toBe(w.id);
  });
  it("adds a set to a workout finished on another device, and takes nothing away", () => {
    const { d, w } = going();
    const mine = structuredClone(w);
    doOne(mine, BENCH, 6, 77.5, 8);
    doOne(w, ROW, 5, 60, 8);
    finish(d, w.id, AT(50));
    putBack(d, { workout: mine, finished: false });
    expect(d.active).toBeNull();
    const last = d.workouts.at(-1);
    expect(last?.exercises.map((x) => x.exercise_id).sort()).toEqual(["barbell_row", "bench_press"]);
  });
  it("is nothing when there is nothing", () => expect(kept("none")).toBeNull());
});

describe("a small moment", () => {
  it("only when it is one", () => {
    const { d, w, lib, s } = going();
    const rec = recordBook(d, lib).records;
    const we = w.exercises[BENCH];
    const ex = lib.get("bench_press");
    const say = (kg: number, reps: number) => bestOf(did("x", kg, reps), we, ex, rec.get(ex.id), s);
    expect(say(80, 8)).toBeNull();
    expect(say(80, 10)).toBe("Your best set ever");
    expect(say(82.5, 5)).toBe("Your heaviest ever");
    doOne(w, BENCH, 5, 85, 5);
    expect(say(85, 5)).toBeNull();
    // The first time isn't a record.
    expect(bestOf(did("x", 60, 8), w.exercises[ROW], lib.get("barbell_row"), rec.get("barbell_row"), s)).toBeNull();
  });
});
