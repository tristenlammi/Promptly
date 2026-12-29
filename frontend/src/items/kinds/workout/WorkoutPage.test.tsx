// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { apiClient } from "@/api/client";
import type { ItemDoc } from "@/items/api";
import { todayISO } from "@/items/ui";
import type { ItemHandle } from "@/items/useItem";

import { kept } from "./live";
import { file, past, rx } from "./testdata";
import type { WorkoutData } from "./types";
import { WorkoutPage } from "./WorkoutPage";

const rests = vi.hoisted(() => ({ started: [] as [string, number, unknown][], stopped: [] as string[], timers: [] as { id: string; from: string }[] }));
vi.mock("@/clock/start", () => ({
  startFrom: (from: string, ms: number, _label: string, opts: unknown) => {
    rests.started.push([from, ms, opts]);
    rests.timers.push({ id: `t${rests.started.length}`, from });
  },
  stopTimer: (id: string) => {
    rests.stopped.push(id);
    rests.timers.splice(0, rests.timers.length, ...rests.timers.filter((t) => t.id !== id));
  },
}));
vi.mock("@/clock/store", () => ({ useClock: { getState: () => ({ timers: [...rests.timers] }) } }));

apiClient.defaults.adapter = async (config) => ({ data: { habits: ["Move"], health: true }, status: 200, statusText: "OK", headers: {}, config });
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = () => {};
window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} })) as unknown as typeof window.matchMedia;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as never;

let now: WorkoutData;
let put: (d: WorkoutData) => void;
let where = "";
let saved = true;

function Page({ start }: { start: WorkoutData }) {
  const [data, setData] = useState(start);
  now = data;
  put = setData;
  const at = useLocation();
  where = at.search;
  const item = {
    fileId: "f1", data, revision: 1, canEdit: true, status: saved ? "saved" : "offline", connected: saved,
    update: (fn: (d: WorkoutData) => void) =>
      setData((was) => {
        const next = structuredClone(was);
        fn(next);
        return next;
      }),
    runAction: async () => ({ summary: "", result: undefined as never }), saveNow: () => undefined,
    undo: () => {}, canUndo: false, accept: () => {}, refresh: async () => {},
  } as unknown as ItemHandle<WorkoutData>;
  return <WorkoutPage item={item} isPhone ask={() => {}} goTo={() => {}} doc={{ is_owner: true, title: "Workout" } as ItemDoc<WorkoutData>} shell={{ menu: [], asking: false, toggleAsk: () => {} }} />;
}

let root: Root;
let host: HTMLDivElement;
const text = () => document.body.textContent ?? "";
const button = (name: string | RegExp) => {
  const all = [...document.querySelectorAll<HTMLElement>("button, [role=menuitem], [role=radio], [role=tab]")];
  const of = (b: HTMLElement) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim();
  const hit = all.find((b) => (typeof name === "string" ? of(b) === name : name.test(of(b))));
  if (!hit) throw new Error(`no button ${name} among: ${all.map(of).join(" | ")}`);
  return hit;
};
const later = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const press = async (name: string | RegExp) => {
  await act(async () => button(name).click());
  await later(1000);
};
const open = async (d: WorkoutData, search = "") => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={[`/apps/workout/f1${search}`]}>
          <Page start={d} />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  await later(50);
};

const today = todayISO();
const planned = () =>
  file({
    planned: [{ id: "s1", date: today, name: "Push", exercises: [rx("bench_press", 2, { load_kg: 80 }), rx("triceps_pushdown", 1, { load_kg: 30 })], status: "planned" } as never],
    workouts: [past("w0", "2026-01-05", { bench_press: [[77.5, 8], [77.5, 8]], triceps_pushdown: [[30, 8]] })],
  });

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.clear();
  rests.started.length = rests.stopped.length = rests.timers.length = 0;
  saved = true;
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe("a workout from start to end", () => {
  it("one button logs each set, starts the rest and goes on to the next exercise", async () => {
    await open(planned());
    expect(text()).toContain("Push");
    await press("Start");
    expect(where).toBe("?gym=1");
    expect(text()).toContain("Bench press");
    expect(text()).toContain("Last time");
    await press(/^Warm up/);
    await press("Set 1 done");
    expect(now.active?.exercises[0].sets.filter((x) => x.done && x.type !== "warmup")).toHaveLength(1);
    expect(rests.started.at(-1)).toEqual([`workout:${now.active?.id}`, 180_000, { soft: true }]);
    await press("Set 2 done");
    expect(text()).toContain("Triceps pushdown");
    await press("Set 1 done");
    await press("Finish");
    expect(now.active).toBeNull();
    expect(now.workouts).toHaveLength(2);
    expect(now.planned[0].status).toBe("done");
    expect(rests.timers).toHaveLength(0);
    expect(where).toContain("done=");
    expect(text()).toContain("Good work");
    expect(text()).toContain("Heaviest ever");
    await later(200);
    expect(text()).toContain("Move");
    await press("Not finished yet");
    expect(now.active?.exercises).toHaveLength(2);
    expect(now.workouts).toHaveLength(1);
    expect(now.planned[0].status).toBe("planned");
  });

  it("a second press right after the first doesn't count", async () => {
    await open(planned());
    await press("Start");
    await act(async () => button("Set 1 done").click());
    await later(100);
    await act(async () => button("Set 2 done").click());
    expect(now.active?.exercises[0].sets.filter((x) => x.done && x.type !== "warmup")).toHaveLength(1);
  });

  it("one that's taken: swapped for today, and with one more tap always", async () => {
    const d = planned();
    d.planned.push({ ...structuredClone(d.planned[0]), id: "s2", date: "2099-01-01" });
    await open(d);
    await press("Start");
    await press("Taken?");
    await press(/^Dumbbell bench press/);
    expect(now.active?.exercises.map((x) => x.exercise_id)).toContain("db_bench");
    expect(text()).toContain("Just today, instead of bench press");
    expect(now.planned[1].exercises[0].exercise_id).toBe("bench_press");
    await press("Always");
    expect(text()).toContain("From now on, instead of bench press");
    expect(now.planned[1].exercises[0].exercise_id).toBe("db_bench");
  });

  it("nothing done yet: it isn't kept as a workout", async () => {
    await open(planned());
    await press("Start");
    await press("All exercises");
    await press("Not today after all");
    expect(now.active).toBeNull();
    expect(now.workouts).toHaveLength(1);
    expect(now.planned[0].status).toBe("planned");
    expect(where).toBe("");
  });
});

describe("on the fly", () => {
  it("somebody new sees a few good ones first, all of them real", async () => {
    await open(file({ workouts: [] }));
    await press(/pick as I go/);
    expect(text()).toContain("Good to start with");
    const first = [...(document.querySelector(".wk-pick ul")?.querySelectorAll("b") ?? [])].map((b) => b.textContent);
    expect(first).toHaveLength(7);
    expect(first.slice(0, 4)).toEqual(["Leg press", "Machine chest press", "Lat pulldown", "Goblet squat"]);
  });

  it("asks for an exercise and its sets, then for the next one, until Finish; then once whether to keep it", async () => {
    await open(file({ workouts: [past("w0", "2026-01-05", { pullup: [[null, 8]], bench_press: [[60, 8], [60, 8]] })] }));
    await press(/pick as I go/);
    expect(text()).toContain("What first?");
    await press(/^Bench press/);
    expect(document.querySelector(".wk-count")?.textContent).toBe("2 sets");
    await press("Fewer sets");
    await press("Start");
    expect(now.active).toMatchObject({ fly: true });
    await press("Set 1 done");
    expect(text()).toContain("Next exercise?");
    expect(text()).toContain("Done: bench press");
    await press(/^Pull-up/);
    await press("Start");
    expect(text()).toContain("Pull-up");
    await press("Set 1 done");
    await later(2000);
    await press("Finish");
    expect(now.workouts.at(-1)?.exercises.map((x) => x.exercise_id)).toEqual(["bench_press", "pullup"]);
    expect(text()).toContain("Save as a plan?");
  });
});

describe("nothing gets lost", () => {
  it("without a connection every set is on the phone at once, and comes back after the app was closed", async () => {
    saved = false;
    await open(planned());
    await press("Start");
    await press("Set 1 done");
    const id = now.active?.id;
    expect(kept("f1")?.workout.id).toBe(id);
    // Closed by the phone; what opens again is what the server last had.
    await act(async () => root.unmount());
    host.remove();
    await open(planned(), "?gym=1");
    expect(now.active?.id).toBe(id);
    expect(now.active?.exercises[0].sets.filter((x) => x.done && x.type !== "warmup")).toHaveLength(1);
    expect(text()).toContain("Set 2 done");
  });

  it("finished on another device: this one shows it as done", async () => {
    await open(planned());
    await press("Start");
    await press("Set 1 done");
    const w = { ...structuredClone(now.active!), ended_at: new Date().toISOString() };
    await act(async () => put({ ...now, active: null, workouts: [...now.workouts, w] }));
    await later(50);
    expect(text()).toContain("Good work");
    expect(rests.timers).toHaveLength(0);
  });
});

describe("old links", () => {
  it("history is part of Progress, and settings opens", async () => {
    await open(planned(), "?tab=history");
    expect(text()).toContain("Before this");
    await act(async () => root.unmount());
    host.remove();
    await open(planned(), "?tab=settings");
    expect(text()).toContain("Rest clock");
  });
});
