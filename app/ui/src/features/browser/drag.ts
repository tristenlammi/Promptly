import { create } from "zustand";
import { slot, type Area } from "./geometry";
import { aimMarks, commit, linger, useMarkDrag, type Held } from "./markdrag";
import { amongPins, LINE, lies, loose, onBar, pulled, readBar, type Lies } from "./stick";
import { shown, useWebStore, web } from "./store";
import { aimPins, aimTabs, landTabs, type InHand, type Place } from "./tabaim";

/** Where the tab in hand would go. */
export type Target =
  | { kind: "none" }
  /** Beside the pages that are shown, as the `at`th from the left. */
  | { kind: "page"; at: number }
  | { kind: "full" }
  /** Over the page, but of another group than the tab in front. */
  | { kind: "apart" }
  | { kind: "pin"; before: number | null }
  /** On the bookmarks: where exactly is in `markdrag.ts`. */
  | { kind: "mark" }
  | ({ kind: "list" } & Place);

interface Drag {
  id: number | null;
  /** A whole group is in hand instead. */
  group: number | null;
  /** With the pages it is split with. */
  whole: boolean;
  /** How high the gap is that opens for it. */
  size: number;
  x: number;
  y: number;
  /** Where it is drawn, on the bar or off it. */
  lies: Lies | null;
  target: Target;
  /** What the pages looked like when the drag began. The real ones wait behind them. */
  pictures: Record<number, string>;
  /** Dropped on the page: the pictures stay until the real pages lie where they belong. */
  settling: boolean;
}

export const useDrag = create<Drag>(() => ({ id: null, group: null, whole: false, size: 34, x: 0, y: 0, lies: null, target: { kind: "none" }, pictures: {}, settling: false }));

const NONE: Partial<Drag> = { id: null, group: null, whole: false, lies: null, target: { kind: "none" }, pictures: {}, settling: false };
/** The group that was just made, and asks for a name. */
export const useNaming = create<{ group: number | null }>(() => ({ group: null }));

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Where the pages lie, as long as no tab is in hand. Set by the stage. */
export const stage: { area: Area; panes: { id: number; area: Area }[]; peek: Area | null } = { area: [0, 0, 0, 0], panes: [], peek: null };

/** The line that is in hand as a whole. One page of a split has none: the others stay there. */
export function lineInHand({ id, group, whole }: Pick<Drag, "id" | "group" | "whole">): string | null {
  if (group !== null) return `g${group}`;
  if (id === null) return null;
  if (whole) return `s${id}`;
  return useWebStore.getState().state?.splits.some((s) => s.tabs.includes(id)) ? null : `t${id}`;
}

const inHand = (what: Pick<Drag, "id" | "group" | "whole">): InHand => ({ line: lineInHand(what), tab: what.id });

/** What is aimed at off the bar, or on it. */
function aim(what: Pick<Drag, "id" | "group" | "whole">, x: number, y: number, off: boolean): Target {
  const { id, whole } = what;
  const state = useWebStore.getState().state;
  if (!state) return { kind: "none" };
  const page = id === null ? undefined : state.tabs.find((t) => t.id === id);
  if (!off) {
    if (useMarkDrag.getState().held) useMarkDrag.setState({ held: null, aim: null });
    linger(null);
  } else if (page?.url && !whole) {
    const held: Held = { id: null, title: page.title, url: page.url, width: 0, height: 32, from: null };
    const to = aimMarks(x, y, held, useMarkDrag.getState().aim);
    linger(to);
    useMarkDrag.setState(to ? { held, aim: to, x, y } : { held: null, aim: null });
    if (to) return { kind: "mark" };
  }
  const [l, t, r, b] = stage.area;
  if (off && x > l && x < r && y > t && y < b) {
    if (state.panel || whole || !page) return { kind: "none" };
    const others = stage.panes.filter((p) => p.id !== id);
    if (!others.length) return { kind: "none" };
    if (page.group !== state.tabs.find((t) => t.id === state.active)?.group) return { kind: "apart" };
    if (others.length > 2) return { kind: "full" };
    return { kind: "page", at: slot(x, others.map((p) => p.area)) };
  }
  const list = document.querySelector(".br .tabs")?.getBoundingClientRect();
  if (!list || x < list.left || x > list.right || y < list.top || y > list.bottom) return { kind: "none" };
  const lane = document.querySelector<HTMLElement>('.br [data-lane=""]');
  if (!lane) return { kind: "none" };
  if (page && !whole && !state.private) {
    const pins = document.querySelector(".br [data-pins]")?.getBoundingClientRect();
    const top = lane.parentElement!.getBoundingClientRect().top;
    // With nothing pinned yet the room for it opens at the top of the list.
    if (pins ? amongPins(pins, y, useDrag.getState().target.kind === "pin") : y < top + 2 && y > top - 30) return { kind: "pin", before: aimPins([...document.querySelectorAll<HTMLElement>(".br [data-pin]")], x, y) };
  }
  const had = useDrag.getState().target;
  return { kind: "list", ...aimTabs(lane, y, inHand(what), had.kind === "list" ? had : null) };
}

/** Where it would go, and where it lies meanwhile. `off`: it is off the bar already. */
function hold(what: Pick<Drag, "id" | "group" | "whole">, x: number, y: number, grip: { x: number; y: number }, off: boolean): { target: Target; lies: Lies | null } {
  const bar = readBar();
  if (!bar) return { target: aim(what, x, y, true), lies: null };
  if (pulled(bar, x, y, off)) {
    const target = aim(what, x, y, true);
    // Pulled to where it can do nothing it stays on.
    if (off || target.kind !== "none") return { target, lies: loose(bar, x, y, grip) };
  }
  const near = onBar(bar, x, y);
  const target = aim(what, near.x, near.y, false);
  return { target, lies: lies(bar, near.x, y, grip.y, target.kind === "pin") };
}

let dwell: { on: string; due: ReturnType<typeof setTimeout> } | null = null;

/** A group that is shut opens when something is held over it for a moment. */
function lingerTabs(to: Target) {
  const on = to.kind === "list" && to.into?.startsWith("g") ? to.into : null;
  if (dwell?.on === on) return;
  if (dwell) clearTimeout(dwell.due);
  dwell = null;
  const group = on ? Number(on.slice(1)) : null;
  if (!on || !useWebStore.getState().state?.groups.some((g) => g.id === group && !g.open)) return;
  dwell = { on, due: setTimeout(() => void web("group-set", { group: group!, on: true }), 480) };
}

/** Until the list shows what was done: the shell tells it by itself. */
async function told(before: unknown) {
  for (let i = 0; i < 15 && useWebStore.getState().state === before; i++) await wait(10);
}

async function dropInList(id: number, to: Place, whole: boolean) {
  const target = to.into ? Number(to.into.slice(1)) : null;
  if (target === null) return void (await web("place", { id, before: to.before, group: to.group, on: whole }));
  if (to.into!.startsWith("g")) return void (await web("group", { id, group: target }));
  // Two tabs make a group, where the one that lay still was.
  const made = await web("group", { id: target });
  if (typeof made !== "number") return;
  await web("group", { id, group: made });
  useNaming.setState({ group: made });
}

async function drop({ id, group, whole }: Pick<Drag, "id" | "group" | "whole">, to: Target) {
  const state = useWebStore.getState().state;
  if (group !== null) {
    if (to.kind !== "list") return;
    await web("group-place", { group, before: to.before });
    return told(state);
  }
  const tab = state?.tabs.find((t) => t.id === id);
  if (!state || !tab || id === null) return;
  const split = state.splits.some((s) => s.tabs.includes(id));
  if (to.kind === "page") {
    useDrag.setState({ settling: true });
    // Counted without itself, when it only changes its place.
    const now = shown(state).tabs.map((t) => t.id);
    const was = now.indexOf(id);
    await web("split", { id, at: was >= 0 && to.at >= was ? to.at + 1 : to.at });
    await wait(260);
  } else if (to.kind === "pin") {
    if (!tab.pinned) await web("pin", { id, on: true });
    if (to.before !== id) await web("place", { id, before: to.before });
    await told(state);
  } else if (to.kind === "mark") {
    const { held, aim: at } = useMarkDrag.getState();
    if (held && at) await commit(held, at);
  } else if (to.kind === "list") {
    if (tab.pinned && !whole) await web("pin", { id, on: false });
    if (split && !whole) await web("unsplit", { id });
    await dropInList(id, to, whole);
    await told(state);
  }
}

/** Where what is in hand flies to when it is let go; null: it is not in the way there. */
function landing(to: Target, what: InHand, size: number, from: DOMRect): { x: number; y: number; scale: number } | null {
  if (to.kind === "list") return landTabs(to, what, size);
  if (to.kind === "pin") {
    const r = document.querySelector(".br [data-pins] .hole")?.getBoundingClientRect();
    return r ? { x: r.left, y: r.top, scale: 1 } : null;
  }
  return to.kind === "page" || to.kind === "mark" ? null : { x: from.left, y: from.top, scale: 1 };
}

/**
 * Follows a tab that was pressed on. It is in hand once it has moved a little; until then a
 * press is a press. Everything is read from the pointer, not from the system's drag and drop:
 * that one cannot be drawn, and stops at the edge of the app's page.
 */
export const grab = (e: React.PointerEvent, id: number, whole = false) => follow(e, { id, group: null, whole });
/** The same with a whole group, by its name. */
export const grabGroup = (e: React.PointerEvent, group: number) => follow(e, { id: null, group, whole: false });

function follow(e: React.PointerEvent, what: Pick<Drag, "id" | "group" | "whole">) {
  if (e.button !== 0) return;
  const from = { x: e.clientX, y: e.clientY };
  const at = { ...from };
  const lay = e.currentTarget as HTMLElement;
  const box = lay.getBoundingClientRect();
  // Taken from the page's own handle it is off the bar from the start.
  let off = !lay.closest(".tabs");
  const small = off || !!lay.closest("[data-pins]");
  const grip = { x: small ? 18 : Math.max(0, from.x - (lay.closest('[data-lane=""]') ?? lay).getBoundingClientRect().left), y: small ? LINE / 2 : Math.max(4, Math.min(LINE - 4, from.y - box.top)) };
  let held = false;
  let roll: ReturnType<typeof setInterval> | undefined;
  const root = document.querySelector<HTMLElement>(".br");
  const move = (m: PointerEvent) => {
    if (!held) {
      if (Math.hypot(m.clientX - from.x, m.clientY - from.y) < 6) return;
      held = true;
      root?.setPointerCapture(m.pointerId);
      const line = lineInHand(what);
      // Of a group only the name keeps its room: its tabs wait in it.
      useDrag.setState({ ...NONE, ...what, size: what.group !== null ? 36 : ((line && lay.closest<HTMLElement>(".ln")?.offsetHeight) || 34) });
      roll = setInterval(scroll, 16);
      for (const p of what.id === null ? [] : stage.panes)
        void web("picture", { id: p.id }).then((shot) => {
          if (typeof shot === "string" && useDrag.getState().id === what.id) useDrag.setState((s) => ({ pictures: { ...s.pictures, [p.id]: shot } }));
        });
    }
    [at.x, at.y] = [m.clientX, m.clientY];
    look();
  };
  const look = () => {
    const { target, lies } = hold(what, at.x, at.y, grip, off);
    off = !lies || lies.off;
    lingerTabs(target);
    useDrag.setState({ ...at, target, lies });
  };
  // A long list goes on at its ends.
  const scroll = () => {
    const list = document.querySelector('.br [data-lane=""]')?.parentElement;
    if (!list || useDrag.getState().target.kind !== "list") return;
    const r = list.getBoundingClientRect();
    const by = at.y < r.top + 20 ? -6 : at.y > r.bottom - 20 ? 6 : 0;
    const was = list.scrollTop;
    list.scrollTop += by;
    if (list.scrollTop !== was) look();
  };
  const end = async (how: "drop" | "leave") => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", leave);
    window.removeEventListener("keydown", key, true);
    clearInterval(roll);
    lingerTabs({ kind: "none" });
    if (!held) return;
    // The click that comes after is not one.
    window.addEventListener("click", stop, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", stop, true), 60);
    const { target, size } = useDrag.getState();
    const to = landing(how === "drop" ? target : { kind: "none" }, inHand(what), size, box);
    const hand = document.querySelector(".hand");
    if (hand?.animate && to && !window.matchMedia("(prefers-reduced-motion: reduce)").matches)
      await hand
        .animate([{}, { transform: `translate(${to.x}px, ${to.y}px) scale(${to.scale})`, opacity: to.scale < 1 ? 0 : 1 }], { duration: 170, easing: "cubic-bezier(.2,.8,.2,1)", fill: "forwards" })
        .finished.catch(() => {});
    if (how === "drop") await drop(what, target);
    linger(null);
    useDrag.setState(NONE);
    useMarkDrag.setState({ held: null, aim: null });
  };
  const stop = (c: Event) => c.stopPropagation();
  const up = () => void end("drop");
  const leave = () => void end("leave");
  const key = (k: KeyboardEvent) => {
    if (k.key !== "Escape" || !held) return;
    k.stopImmediatePropagation();
    void end("leave");
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", leave);
  window.addEventListener("keydown", key, true);
}
