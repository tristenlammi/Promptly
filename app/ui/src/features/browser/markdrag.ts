import { create } from "zustand";
import type { PpBookmark, PpMarkEdit } from "@/lib/shell";
import { findMark, holds, placeOf, putMark, spot } from "./sort";
import { loadMarks, useWebStore, web } from "./store";

/** What is in hand: a bookmark or folder, or (without an id) the page of a tab. */
export interface Held {
  id: string | null;
  title: string;
  url?: string;
  children?: PpBookmark[];
  /** Its size where it lay, which is the size of the gap that opens for it. */
  width: number;
  height: number;
  from: { parent: string; at: number } | null;
}

export interface Aim {
  parent: string;
  /** Among the others there. */
  at: number;
  /** On top of this one: into it, or into a new folder with it. */
  into: string | null;
}

interface MarkDrag {
  held: Held | null;
  aim: Aim | null;
  x: number;
  y: number;
}

export const useMarkDrag = create<MarkDrag>(() => ({ held: null, aim: null, x: 0, y: 0 }));

/** The folders that are open, each in the one before, and the one that is being named. */
export const useFolders = create<{ open: string[]; naming: string | null }>(() => ({ open: [], naming: null }));

export const PROMPTLY = "promptly";
const DWELL = 480;

/** Opens a folder under the ones it is in, and closes the others. */
export function openFolder(id: string | null) {
  if (id === null) return useFolders.setState({ open: [] });
  const path: string[] = [];
  for (let at: string | null = id; at; ) {
    const found = findMark(useWebStore.getState().marks, at);
    // The bar and the other places are not folders one opens, except when they stand on the bar.
    if (found && !found.parent && path.length && document.querySelector(`[data-root="${CSS.escape(at)}"]`) === null) break;
    path.unshift(at);
    at = found?.parent?.id ?? null;
  }
  useFolders.setState({ open: path });
}

const within = (r: DOMRect, x: number, y: number) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;

/** Where a thing held at this point would go, if it is over the bookmarks. */
export function aimMarks(x: number, y: number, held: Pick<Held, "id" | "children">, had: Aim | null): Aim | null {
  // The last folder that was opened lies on top.
  const boxes = [...document.querySelectorAll<HTMLElement>(".br [data-marks], [data-over] [data-marks]")].reverse();
  const box = boxes.find((b) => within(b.getBoundingClientRect(), x, y));
  if (!box) return null;
  const parent = box.dataset.marks!;
  if (held.id && held.children && holds({ id: held.id, title: "", children: held.children }, parent)) return null;
  const root = [...box.querySelectorAll<HTMLElement>("[data-root]")].find((e) => within(e.getBoundingClientRect(), x, y));
  const row = box.dataset.way === "row";
  const items = [...box.querySelectorAll<HTMLElement>("[data-mark]")].filter((e) => e.dataset.mark !== held.id);
  const ends = (e: HTMLElement) => {
    const r = e.getBoundingClientRect();
    return row ? [r.left, r.right] : [r.top, r.bottom];
  };
  const along = row ? x : y;
  const count = items.filter((e) => (ends(e)[0]! + ends(e)[1]!) / 2 < along).length;
  if (root) return root.dataset.root === PROMPTLY ? { parent, at: 0, into: null } : { parent, at: count, into: root.dataset.root! };
  const i = items.findIndex((e) => within(e.getBoundingClientRect(), x, y));
  if (i < 0) return { parent, at: count, into: null };
  const [start, end] = ends(items[i]!);
  const folder = items[i]!.dataset.folder !== undefined;
  // A folder goes into a folder, but does not make a new one with a page.
  const where = spot(along, start!, end!, folder, folder || !held.children);
  // The gap stays where it is, so that nothing moves away from under what is held.
  if (where === "into") return { parent, at: had?.parent === parent ? had.at : count, into: items[i]!.dataset.mark! };
  return { parent, at: where === "before" ? i : i + 1, into: null };
}

let dwell: { on: string; due: ReturnType<typeof setTimeout> } | null = null;

/** A folder opens when something is held over it for a moment. */
export function linger(aim: Aim | null) {
  const on = aim?.into ?? null;
  if (dwell?.on === on) return;
  if (dwell) clearTimeout(dwell.due);
  dwell = null;
  if (!on || !findMark(useWebStore.getState().marks, on)?.mark.children) return;
  dwell = { on, due: setTimeout(() => openFolder(on), DWELL) };
}

export async function edit(mark: PpMarkEdit): Promise<string | undefined> {
  const id = await web("mark", { mark });
  await loadMarks();
  return typeof id === "string" ? id : undefined;
}

/** Does what was aimed at. The list shows it at once; the browser follows. */
export async function commit(held: Held, aim: Aim) {
  const { marks } = useWebStore.getState();
  const mark: PpBookmark = held.id ? (findMark(marks, held.id)?.mark ?? { id: held.id, title: held.title, url: held.url }) : { id: "new", title: held.title, url: held.url };
  const target = aim.into ? findMark(marks, aim.into) : null;
  if (target && !target.mark.children) {
    // Two pages make a folder, where the one that lay still was.
    const [parent, at] = [target.parent!, target.at];
    const both: PpBookmark = { id: "made", title: "New folder", children: [target.mark, mark] };
    useWebStore.setState({ marks: putMark(marks, both, parent.id, at).map((m) => drop(m, [target.mark.id, mark.id], "made")) });
    const second = held.id ?? ((await web("mark", { mark: { do: "add", parent: parent.id, title: mark.title, url: mark.url! } })) as string | undefined);
    if (!second) return void loadMarks();
    const made = await edit({ do: "folder", parent: parent.id, at, title: "New folder", ids: [target.mark.id, second] });
    if (made) {
      openFolder(made);
      useFolders.setState({ naming: made });
    }
    return;
  }
  const parent = target ? target.mark : findMark(marks, aim.parent)?.mark;
  if (!parent?.children) return;
  const at = target ? parent.children.filter((c) => c.id !== held.id).length : aim.at;
  useWebStore.setState({ marks: putMark(marks, mark, parent.id, at) });
  const place = placeOf(parent.children, held.id, at);
  if (held.id) await edit({ do: "move", id: held.id, parent: parent.id, at: place });
  else await edit({ do: "add", parent: parent.id, at: place, title: mark.title, url: mark.url! });
}

/** `mark` without these, except in the folder `keep`. */
function drop(mark: PpBookmark, ids: string[], keep: string): PpBookmark {
  if (!mark.children || mark.id === keep) return mark;
  return { ...mark, children: mark.children.filter((c) => !ids.includes(c.id)).map((c) => drop(c, ids, keep)) };
}

/** Where the thing in hand flies to when it is let go. */
function landing(aim: Aim, held: Held): { x: number; y: number; scale: number } | null {
  const of = (sel: string) => document.querySelector(sel)?.getBoundingClientRect();
  if (aim.into) {
    const r = of(`[data-mark="${CSS.escape(aim.into)}"], [data-root="${CSS.escape(aim.into)}"]`);
    return r ? { x: r.left + 4, y: r.top, scale: 0.4 } : null;
  }
  const box = document.querySelector<HTMLElement>(`[data-marks="${CSS.escape(aim.parent)}"]`);
  if (!box) return null;
  const items = [...box.querySelectorAll<HTMLElement>("[data-mark]")].filter((e) => e.dataset.mark !== held.id);
  const [before, after] = [items[aim.at - 1]?.getBoundingClientRect(), items[aim.at]?.getBoundingClientRect()];
  const row = box.dataset.way === "row";
  if (before) return row ? { x: before.right + 1, y: before.top, scale: 1 } : { x: before.left, y: before.bottom, scale: 1 };
  if (after) return row ? { x: after.left - held.width - 1, y: after.top, scale: 1 } : { x: after.left, y: after.top - held.height, scale: 1 };
  return null;
}

/** Follows a bookmark that was pressed on, as `drag.ts` does a tab. */
export function grabMark(e: React.PointerEvent<HTMLElement>, mark: PpBookmark) {
  if (e.button !== 0) return;
  const start = { x: e.clientX, y: e.clientY };
  const box = e.currentTarget.getBoundingClientRect();
  const root = document.querySelector<HTMLElement>(".br");
  let held: Held | null = null;
  const move = (m: PointerEvent) => {
    if (!held) {
      if (Math.hypot(m.clientX - start.x, m.clientY - start.y) < 6) return;
      const found = findMark(useWebStore.getState().marks, mark.id);
      if (!found?.parent) return;
      held = { ...mark, id: mark.id, width: box.width, height: box.height, from: { parent: found.parent.id, at: found.at } };
      root?.setPointerCapture(m.pointerId);
      // Its own folder would hang in the air.
      const { open } = useFolders.getState();
      const own = open.indexOf(mark.id);
      if (own >= 0) useFolders.setState({ open: open.slice(0, own) });
    }
    const aim = aimMarks(m.clientX, m.clientY, held, useMarkDrag.getState().aim);
    linger(aim);
    useMarkDrag.setState({ held, aim, x: m.clientX, y: m.clientY });
  };
  const end = async (keep: boolean) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", leave);
    window.removeEventListener("keydown", key, true);
    linger(null);
    if (!held) return;
    window.addEventListener("click", stop, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", stop, true), 60);
    const { aim } = useMarkDrag.getState();
    const go = keep && aim;
    const to = go ? landing(aim, held) : { x: box.left, y: box.top, scale: 1 };
    const hand = document.querySelector(".hand");
    if (hand?.animate && to && !window.matchMedia("(prefers-reduced-motion: reduce)").matches)
      await hand
        .animate([{}, { transform: `translate(${to.x}px, ${to.y}px) scale(${to.scale})`, opacity: to.scale < 1 ? 0 : 1 }], { duration: 170, easing: "cubic-bezier(.2,.8,.2,1)", fill: "forwards" })
        .finished.catch(() => {});
    const done = go ? commit(held, aim) : null;
    useMarkDrag.setState({ held: null, aim: null });
    await done;
  };
  const stop = (c: Event) => c.stopPropagation();
  const up = () => void end(true);
  const leave = () => void end(false);
  const key = (k: KeyboardEvent) => {
    if (k.key !== "Escape" || !held) return;
    k.stopImmediatePropagation();
    void end(false);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", leave);
  window.addEventListener("keydown", key, true);
}
