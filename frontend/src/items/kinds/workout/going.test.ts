import { describe, expect, it, vi } from "vitest";

import { addDays, todayISO } from "@/items/ui";

import { better } from "./better";
import type { Ctx } from "./ctx";
import { now } from "./days";
import { nextStep } from "./Gym";
import { enough, headline, lastWeek, lifts, parts } from "./going";
import { asRoutine } from "./WorkoutSheet";
import { bestFirst, PLANS, resolve, schedule, startPlan, undoPlan, WEEKS } from "./plans";
import { historyIndex, recordBook } from "./science";
import { file, library, past, rx } from "./testdata";
import type { WorkoutData } from "./types";

vi.mock("@/api/client", () => ({ apiClient: {}, extractError: () => "" }));

const today = todayISO();
const ago = (n: number) => addDays(today, -n);
const ctxOf = (d: WorkoutData): Ctx => {
  const lib = library(d);
  const hist = historyIndex(d);
  const { records, prs } = recordBook(d, lib);
  return { lib, hist, records, prs };
};

describe("how it's going", () => {
  const up = file({
    workouts: [
      past("a", ago(40), { bench_press: [[70, 8]], back_squat: [[80, 6]] }),
      past("b", ago(30), { bench_press: [[72.5, 8]], back_squat: [[85, 6]] }),
      past("c", ago(10), { bench_press: [[75, 8]], back_squat: [[90, 6]] }),
      past("d", ago(3), { bench_press: [[77.5, 8]], back_squat: [[80, 6]] }),
    ],
  });

  it("says it in one sentence, from what was lifted", () => {
    const { list } = lifts(up, ctxOf(up));
    expect(list.map((x) => x.ex.id).sort()).toEqual(["back_squat", "bench_press"]);
    expect(headline(up, list)).toBe("Stronger on both big lifts");
    expect(list.find((x) => x.ex.id === "bench_press")).toMatchObject({ by: 5, say: "+5 kg", now: "77.5 kg × 8" });
  });

  it("doesn't call it stronger when it isn't", () => {
    const same = file({ workouts: [40, 25, 5].map((n, i) => past(`s${i}`, ago(n), { bench_press: [[70, 8]] })) });
    const { list } = lifts(same, ctxOf(same));
    expect(list[0].say).toBe("about the same");
    expect(headline(same, list)).toBe("Holding steady");
  });

  it("has words for nothing, a little and a long break", () => {
    expect(headline(file(), [])).toBe("Nothing yet");
    expect(headline(file({ workouts: [past("x", ago(2), { bench_press: [[60, 8]] })] }), [])).toBe("One workout in four weeks");
    expect(headline(file({ workouts: [past("x", ago(90), { bench_press: [[60, 8]] })] }), [])).toBe("It's been a while");
  });

  it("looks at the week that's over, and runs don't count for the legs", () => {
    const d = file({ workouts: [past("l", lastWeek(file().settings), { bench_press: Array(4).fill([80, 8]) as [number, number][], run: [[null, 1]] })] });
    const list = parts(d, ctxOf(d), lastWeek(d.settings));
    expect(list.find((p) => p.id === "legs")?.is).toBe("none");
    expect(list.some((p) => p.is !== "none")).toBe(true);
    const chest = library().catalog.muscles.chest;
    expect(enough(chest, 0)).toBe("none");
    expect(enough(chest, chest.mrv + 1)).toBe("lot");
  });
});

describe("better than last time", () => {
  it("compares with the last time, records first", () => {
    const w = past("now", today, { ohp: [[40, 9]], bench_press: [[82.5, 8]], barbell_row: [[60, 6]] });
    const d = file({ workouts: [past("old", ago(30), { bench_press: [[80, 8]], ohp: [[45, 9]], barbell_row: [[60, 8]] }), past("prev", ago(7), { bench_press: [[80, 8]], ohp: [[40, 8]], barbell_row: [[60, 8]] }), w] });
    expect(better(w, ctxOf(d), d.settings).map((x) => [x.id, x.say])).toEqual([["bench_press", "Heaviest ever"], ["ohp", "1 rep more"]]);
  });

  it("knows a first time", () => {
    const w = past("now", today, { bench_press: [[50, 8]] });
    expect(better(w, ctxOf(file({ workouts: [w] })), file().settings)[0].say).toBe("First time");
  });
});

describe("plans", () => {
  it("shows a beginner the whole body one first", () => {
    expect(bestFirst({ ...file().settings, experience: "beginner", days_per_week: 3 })[0].id).toBe("fb3");
    expect(bestFirst({ ...file().settings, days_per_week: 4 })[0].id).toBe("ul4");
  });

  it("only asks for what is there", () => {
    const d = file({}, { equipment: ["dumbbell", "bodyweight"] as never });
    const lib = library(d);
    for (const p of PLANS) for (const r of resolve(p, lib, d.settings)) expect(r.exercises.length, `${p.id} ${r.name}`).toBeGreaterThan(1);
    expect(resolve(PLANS[0], lib, d.settings)[0].exercises.map((x) => x.exercise_id)).not.toContain("back_squat");
  });

  it("is six weeks with an easy last one, and can be taken back", () => {
    const old = { id: "s_old", date: addDays(today, 2), name: "Old", exercises: [rx("bench_press")], status: "planned" as const };
    const d = file({ planned: [old], programs: [{ id: "g_old", name: "Old", start_date: ago(7), weeks: [], status: "active" } as never] }, { training_days: [0, 2, 4] });
    const before = structuredClone(d);
    const made = schedule(PLANS[0], resolve(PLANS[0], library(d), d.settings), d.settings, 3);
    expect(made.sessions.every((x) => x.date >= today && [1, 3, 5].includes(new Date(`${x.date}T12:00`).getDay()))).toBe(true);
    expect(made.sessions.filter((x) => x.deload).every((x) => x.week === WEEKS)).toBe(true);
    startPlan(d, made);
    startPlan(d, made); // the same change twice is one change
    expect(d.planned).toHaveLength(made.sessions.length);
    expect(d.programs.map((p) => p.status)).toEqual(["done", "active"]);
    undoPlan(d, made.program.id, { planned: before.planned, active: ["g_old"] });
    expect(d.planned).toEqual(before.planned);
    expect(d.programs).toEqual(before.programs);
  });

  it("keeps a workout made up on the way, as something to do again", () => {
    const w = past("w", today, { bench_press: [[80, 8], [80, 7]], pullup: [[null, 6]] });
    const r = asRoutine(w, "Push and pull");
    expect(r).toMatchObject({ name: "Push and pull" });
    expect(r.exercises.map((x) => [x.exercise_id, x.sets])).toEqual([["bench_press", 2], ["pullup", 1]]);
  });
});

describe("today", () => {
  it("knows what's on, what was missed and what's next", () => {
    const s = (id: string, date: string, status = "planned") => ({ id, date, name: id, exercises: [rx("bench_press")], status }) as never;
    const n = now(file({ planned: [s("missed", ago(1)), s("done", ago(2), "done"), s("long", ago(20)), s("now", today), s("next", addDays(today, 2))] }));
    expect([n.session?.id, n.open?.id, n.next.map((x) => x.id)]).toEqual(["now", "missed", ["next"]]);
  });
});

describe("one step on the dial", () => {
  const s = file().settings;
  const lib = library();
  it("goes by the plates that are there, and never below nothing", () => {
    expect(nextStep("kg", { kg: 60 }, 1, lib.get("bench_press"), s).kg).toBe(62.5);
    expect(nextStep("reps", { reps: 1 }, -1, lib.get("bench_press"), s).reps).toBeGreaterThanOrEqual(0);
  });
});
