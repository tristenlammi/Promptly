import { queryOptions, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { homeApi, type Home, type HomeEntity } from "@/api/home";

import { keyOf } from "./kinds";

/**
 * The person's homes and their devices, kept fresh while the page is in
 * front, and what was just asked of a device.
 *
 * A tap shows at once. Until the device says it did it, what was asked is
 * laid over what it reports: a lamp fading up sends a burst of in-between
 * levels, and a report from just before the tap would switch the tile back.
 * If a device never says so, its own word is back after a few seconds; if
 * the request failed, straight away.
 */

export const HOMES_KEY = ["home", "homes"];
const POLL_MS = 2000;
const WAIT_MS = 6000;

export type Patch = Partial<Omit<HomeEntity, "x">> & { x?: Partial<NonNullable<HomeEntity["x"]>> };
interface Want {
  patch: Patch;
  /** What the device itself last said. */
  truth: HomeEntity;
  /** The state it was in when it was asked. */
  from: string;
  timer: ReturnType<typeof setTimeout>;
}
const wants = new Map<string, Want>();

const near = (a: unknown, b: unknown, by: number) => (typeof a === "number" && typeof b === "number" ? Math.abs(a - b) <= by : a === b);

/** The device has said what was asked of it (or something else that settles it). */
export function met(e: HomeEntity, patch: Patch, from: string): boolean {
  if (e.state === "unavailable" || e.state === "unknown") return true;
  // Locking, opening: on its way until its state moves at all.
  if (patch.state && ["locking", "unlocking", "opening", "closing"].includes(patch.state)) return e.state !== from;
  // A TV that was turned on says "idle"; a speaker says "buffering" before it plays.
  const same = e.domain === "media_player" ? (patch.state === "on" ? !["off", "standby"].includes(e.state) : patch.state === "playing" && e.state === "buffering") : false;
  if (patch.state !== undefined && e.state !== patch.state && !same) return false;
  if (patch.bri !== undefined && !near(e.bri, patch.bri, 2)) return false;
  const x = patch.x ?? {};
  const far = { k: 80, pos: 3, pct: 2, vol: 1, target: 0 } as Record<string, number>;
  return Object.entries(x).every(([k, v]) => (k in far ? near((e.x as Record<string, unknown> | undefined)?.[k], v, far[k]) : k === "muted" ? e.x?.muted === v : true));
}

const over = (e: HomeEntity, p: Patch): HomeEntity => ({ ...e, ...p, x: p.x ? { ...e.x, ...p.x } : e.x });

/** What the server says, with what was just asked laid over it. */
export function overlay(entities: HomeEntity[]): HomeEntity[] {
  if (wants.size === 0) return entities;
  return entities.map((e) => {
    const w = wants.get(keyOf(e));
    if (!w) return e;
    if (met(e, w.patch, w.from)) {
      clearTimeout(w.timer);
      wants.delete(keyOf(e));
      return e;
    }
    w.truth = e;
    return over(e, w.patch);
  });
}

function swap(qc: QueryClient, homeId: string, by: Map<string, HomeEntity>) {
  qc.setQueryData<Home[]>(HOMES_KEY, (old) => old?.map((h) => (h.id === homeId ? { ...h, entities: h.entities.map((e) => by.get(keyOf(e)) ?? e) } : h)));
}

/** Show these as done before they are. Returns what takes it back. */
export function want(qc: QueryClient, homeId: string, asked: [HomeEntity, Patch][]): () => void {
  const shown = new Map<string, HomeEntity>();
  const keys: string[] = [];
  for (const [e, patch] of asked) {
    const key = keyOf(e);
    const had = wants.get(key);
    if (had) clearTimeout(had.timer);
    const truth = had?.truth ?? e;
    const w: Want = {
      truth,
      from: truth.state,
      patch: had ? { ...had.patch, ...patch, x: { ...had.patch.x, ...patch.x } } : patch,
      timer: setTimeout(() => forget(qc, homeId, [key]), WAIT_MS),
    };
    wants.set(key, w);
    keys.push(key);
    shown.set(key, over(truth, w.patch));
  }
  swap(qc, homeId, shown);
  return () => forget(qc, homeId, keys);
}

function forget(qc: QueryClient, homeId: string, keys: string[]) {
  const back = new Map<string, HomeEntity>();
  for (const key of keys) {
    const w = wants.get(key);
    if (!w) continue;
    clearTimeout(w.timer);
    wants.delete(key);
    back.set(key, w.truth);
  }
  if (back.size > 0) swap(qc, homeId, back);
}

/** Tests. */
export const reset = () => wants.clear();

export const homesQuery = queryOptions({
  queryKey: HOMES_KEY,
  queryFn: async () => (await homeApi.homes()).map((h) => ({ ...h, entities: overlay(h.entities) })),
});

/** Ask now instead of at the next two seconds. False: the server didn't answer. */
export async function look(qc: QueryClient, homeId: string, after = -1): Promise<boolean> {
  try {
    const now = await homeApi.state(homeId, after);
    if (now.changed) {
      const { rev, boxes, areas, entities, shows, pin, now: clock } = now;
      // (react-query keeps what's equal as the same object: see ``alike``.)
      qc.setQueryData<Home[]>(HOMES_KEY, (old) => old?.map((h) => (h.id === homeId ? { ...h, rev, boxes, areas, shows, pin, now: clock, entities: overlay(entities) } : h)));
    }
    return true;
  } catch {
    return false; // offline or signed out: the next look (or the page's own error) says so
  }
}

/** Who looks at which home right now: a page, or several of its cards on Today. Together they ask once. */
const watched = new Map<string, { n: number; stop: () => void }>();

function watch(qc: QueryClient, id: string): () => void {
  let stopped = false;
  let timer = 0;
  const rev = () => qc.getQueryData<Home[]>(HOMES_KEY)?.find((h) => h.id === id)?.rev ?? -1;
  const tick = async () => {
    if (document.visibilityState === "visible") await look(qc, id, rev());
    if (!stopped) timer = window.setTimeout(tick, POLL_MS);
  };
  timer = window.setTimeout(tick, POLL_MS);
  const front = () => {
    if (document.visibilityState !== "visible") return;
    window.clearTimeout(timer);
    void tick();
  };
  document.addEventListener("visibilitychange", front);
  return () => {
    stopped = true;
    window.clearTimeout(timer);
    document.removeEventListener("visibilitychange", front);
  };
}

/** Keep the open home fresh while the page is in front. */
export function useLive(home: Home | null) {
  const qc = useQueryClient();
  const id = home?.id;
  useEffect(() => {
    if (!id) return;
    const it = watched.get(id) ?? { n: 0, stop: watch(qc, id) };
    watched.set(id, it);
    it.n += 1;
    return () => {
      it.n -= 1;
      if (it.n > 0) return;
      it.stop();
      watched.delete(id);
    };
  }, [id, qc]);
}
