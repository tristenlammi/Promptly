import { create } from "zustand";
import { slot, type Area } from "./geometry";
import { aimMarks, commit, linger, useMarkDrag, type Held } from "./markdrag";
import { shown, useWebStore, web } from "./store";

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
  | { kind: "list"; before: number | null; group: number | null; y: number };

interface Drag {
  id: number | null;
  /** With the pages it is split with. */
  whole: boolean;
  x: number;
  y: number;
  target: Target;
  /** What the pages looked like when the drag began. The real ones wait behind them. */
  pictures: Record<number, string>;
  /** Dropped on the page: the pictures stay until the real pages lie where they belong. */
  settling: boolean;
}

export const useDrag = create<Drag>(() => ({ id: null, whole: false, x: 0, y: 0, target: { kind: "none" }, pictures: {}, settling: false }));

const NONE: Partial<Drag> = { id: null, whole: false, target: { kind: "none" }, pictures: {}, settling: false };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Where the pages lie, as long as no tab is in hand. Set by the stage. */
export const stage: { area: Area; panes: { id: number; area: Area }[] } = { area: [0, 0, 0, 0], panes: [] };

function aim(id: number, whole: boolean, x: number, y: number): Target {
  const state = useWebStore.getState().state;
  if (!state) return { kind: "none" };
  const page = state.tabs.find((t) => t.id === id);
  if (page?.url && !whole) {
    const held: Held = { id: null, title: page.title, url: page.url, width: 0, height: 32, from: null };
    const to = aimMarks(x, y, held, useMarkDrag.getState().aim);
    linger(to);
    useMarkDrag.setState(to ? { held, aim: to, x, y } : { held: null, aim: null });
    if (to) return { kind: "mark" };
  }
  const [l, t, r, b] = stage.area;
  if (x > l && x < r && y > t && y < b) {
    if (state.panel || whole) return { kind: "none" };
    const others = stage.panes.filter((p) => p.id !== id);
    if (!others.length) return { kind: "none" };
    if (page?.group !== state.tabs.find((t) => t.id === state.active)?.group) return { kind: "apart" };
    if (others.length > 2) return { kind: "full" };
    return { kind: "page", at: slot(x, others.map((p) => p.area)) };
  }
  const list = document.querySelector(".br .tabs")?.getBoundingClientRect();
  if (!list || x < list.left || x > list.right || y < list.top || y > list.bottom) return { kind: "none" };
  const pins = document.querySelector(".br [data-pins]")?.getBoundingClientRect();
  if (pins && y < pins.bottom + 4 && !whole) {
    const near = [...document.querySelectorAll<HTMLElement>(".br [data-pin]")].find((e) => {
      const p = e.getBoundingClientRect();
      return y < p.bottom && x < p.left + p.width / 2;
    });
    return { kind: "pin", before: near ? Number(near.dataset.pin) : null };
  }
  const rows = [...document.querySelectorAll<HTMLElement>(".br .tl [data-tab]")];
  const next = rows.find((e) => {
    const p = e.getBoundingClientRect();
    return y < p.top + p.height / 2;
  });
  const at = next ? rows.indexOf(next) : rows.length;
  const line = next?.getBoundingClientRect().top ?? rows[rows.length - 1]?.getBoundingClientRect().bottom ?? list.top;
  // In a group when it lies between two of its tabs, or right on its name.
  const head = [...document.querySelectorAll<HTMLElement>(".br [data-group]")].find((e) => {
    const p = e.getBoundingClientRect();
    return y >= p.top && y <= p.bottom;
  });
  const group = (e: HTMLElement | undefined) => (e?.dataset.in ? Number(e.dataset.in) : null);
  const [above, below] = [group(rows[at - 1]), group(next)];
  const box = [...document.querySelectorAll<HTMLElement>(".br .in")].find((e) => {
    const p = e.getBoundingClientRect();
    return y >= p.top - 2 && y <= p.bottom + 2;
  });
  const into = head ? Number(head.dataset.group) : above !== null && above === below ? above : box?.dataset.of ? Number(box.dataset.of) : null;
  return { kind: "list", before: next ? Number(next.dataset.tab) : null, group: into, y: (head?.getBoundingClientRect().bottom ?? line) - list.top };
}

async function drop(id: number, to: Target, whole: boolean) {
  const state = useWebStore.getState().state;
  const tab = state?.tabs.find((t) => t.id === id);
  if (!state || !tab) return;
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
  } else if (to.kind === "mark") {
    const { held, aim: at } = useMarkDrag.getState();
    if (held && at) await commit(held, at);
  } else if (to.kind === "list" && whole) {
    await web("place", { id, before: to.before, group: to.group, on: true });
  } else if (to.kind === "list") {
    if (tab.pinned) await web("pin", { id, on: false });
    if (split) await web("unsplit", { id });
    await web("place", { id, before: to.before, group: to.group });
  }
}

/**
 * Follows a tab that was pressed on. It is in hand once it has moved a little; until then a
 * press is a press. Everything is read from the pointer, not from the system's drag and drop:
 * that one cannot be drawn, and stops at the edge of the app's page.
 */
export function grab(e: React.PointerEvent, id: number, whole = false) {
  if (e.button !== 0) return;
  const from = { x: e.clientX, y: e.clientY };
  let held = false;
  const root = document.querySelector<HTMLElement>(".br");
  const move = (m: PointerEvent) => {
    if (!held) {
      if (Math.hypot(m.clientX - from.x, m.clientY - from.y) < 6) return;
      held = true;
      root?.setPointerCapture(m.pointerId);
      useDrag.setState({ ...NONE, id, whole });
      for (const p of stage.panes)
        void web("picture", { id: p.id }).then((shot) => {
          if (typeof shot === "string" && useDrag.getState().id === id) useDrag.setState((s) => ({ pictures: { ...s.pictures, [p.id]: shot } }));
        });
    }
    useDrag.setState({ x: m.clientX, y: m.clientY, target: aim(id, whole, m.clientX, m.clientY) });
  };
  const end = async (how: "drop" | "leave") => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", leave);
    window.removeEventListener("keydown", key, true);
    if (!held) return;
    // The click that comes after is not one.
    window.addEventListener("click", stop, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", stop, true), 60);
    if (how === "drop") await drop(id, useDrag.getState().target, whole);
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
