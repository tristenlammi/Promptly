import { spot } from "./sort";

/** A place among the tabs, as with the bookmarks: the others make room there. */
export interface Place {
  /** The group whose tabs it is among; null: none. */
  group: number | null;
  /** Among the others there. */
  at: number;
  /** On top of this line: together they become a group, or it goes into that one. */
  into: string | null;
  /** The tab it comes before, as the shell wants to know it. */
  before: number | null;
}

/** What is in hand: the line it lay in, if that was its own, and the tab. */
export interface InHand {
  line: string | null;
  tab: number | null;
}

/**
 * The lines of the list as it stands on the screen. Every line lies in a `.ln`, which opens the
 * gap; `[data-lane]` is the whole list ("") or an open group. Lines are named by their first
 * tab ("t7"), pages side by side ("s7") or the group ("g3").
 */
const lines = (lane: HTMLElement, held: string | null) =>
  [...lane.children].map((l) => l.firstElementChild).filter((e): e is HTMLElement => e instanceof HTMLElement && !!e.dataset.line && e.dataset.line !== held);

export const headOf = (line: HTMLElement) => (line.dataset.line!.startsWith("g") ? line.firstElementChild! : line).getBoundingClientRect();

/** Where a thing held at this height would go. */
export function aimTabs(lane: HTMLElement, y: number, held: InHand, had: Place | null): Place {
  const group = lane.dataset.lane ? Number(lane.dataset.lane) : null;
  const all = lines(lane, held.line);
  const place = (at: number): Place => ({ group, at, into: null, before: Number(all.slice(at).find((e) => e.dataset.first)?.dataset.first) || null });
  const box = all.map((e) => e.getBoundingClientRect());
  const count = box.filter((r) => (r.top + r.bottom) / 2 < y).length;
  const i = box.findIndex((r) => y >= r.top && y <= r.bottom);
  if (i < 0) return place(count);
  const line = all[i]!;
  const key = line.dataset.line!;
  // The gap stays where it is, so that nothing moves away from under what is held.
  const into = (): Place => ({ ...(had ?? place(count)), into: key });
  const whole = held.line?.startsWith("g");
  if (key.startsWith("g") && !whole) {
    const head = headOf(line);
    const inner = line.querySelector<HTMLElement>("[data-lane]");
    if (inner && y > head.bottom) return aimTabs(inner, y, held, had);
    const where = spot(y, head.top, head.bottom, true, true);
    if (where === "into") return into();
    if (where === "after" && inner) return aimTabs(inner, inner.getBoundingClientRect().top - 1, held, had);
    return place(where === "before" ? i : i + 1);
  }
  const joins = !whole && group === null && line.dataset.joins !== undefined && !(held.tab !== null && line.querySelector(`[data-tab="${held.tab}"]`));
  const where = spot(y, box[i]!.top, box[i]!.bottom, false, joins);
  return where === "into" ? into() : place(where === "before" ? i : i + 1);
}

/** Where the thing in hand flies to when it is let go there. */
export function landTabs(to: Place, held: InHand, size: number): { x: number; y: number; scale: number } | null {
  if (to.into) {
    const line = document.querySelector<HTMLElement>(`.br [data-line="${to.into}"]`);
    const r = line && headOf(line);
    return r ? { x: r.left + 4, y: r.top, scale: 0.4 } : null;
  }
  const lane = document.querySelector<HTMLElement>(`.br [data-lane="${to.group ?? ""}"]`);
  if (!lane) return null;
  const all = lines(lane, held.line);
  const [above, below, own] = [all[to.at - 1]?.getBoundingClientRect(), all[to.at]?.getBoundingClientRect(), lane.getBoundingClientRect()];
  return { x: (above ?? below ?? own).left, y: above ? above.bottom : below ? below.top - size : own.top, scale: 1 };
}

/** The tile a pinned tab would come before. */
export function aimPins(tiles: HTMLElement[], x: number, y: number): number | null {
  const next = tiles.find((e) => {
    const r = e.getBoundingClientRect();
    return y < r.top || (y < r.bottom && x < r.left + r.width / 2);
  });
  return next ? Number(next.dataset.pin) : null;
}
