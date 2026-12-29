/**
 * A tab in hand stays on the bar it came from and slides along it, as if it lay on a rail. It
 * comes off only when it is clearly pulled away, and only where that does something: over the
 * pages, or on the bookmarks.
 */

/** How far it has to be pulled out, sideways or over the top, before it comes off. */
export const PULL = 44;
/** What a line of the list is high. */
export const LINE = 34;

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The bar as it stands on the screen. */
export interface Bar {
  /** All of it. */
  whole: Box;
  /** The part of the list that is seen, down to the last tab. */
  list: Box;
  /** The pinned tabs, if there are any, and how big one is. */
  pins: (Box & { width: number; height: number }) | null;
  /** The list something would go into, a group's being further in. */
  lane: Pick<Box, "left" | "right">;
}

/** Where what is in hand is drawn. */
export interface Lies {
  x: number;
  y: number;
  width: number;
  height: number;
  /** As a pinned tab: only its icon. */
  tile: boolean;
}

const between = (n: number, low: number, high: number) => Math.max(low, Math.min(n, Math.max(low, high)));

/** Is it pulled off? Once it is off it goes back on only over the bar itself. */
export function pulled({ whole }: Bar, x: number, y: number, off: boolean): boolean {
  const by = off ? 0 : PULL;
  return x < whole.left - by || x > whole.right + by || y < whole.top - by;
}

/** The place on the bar that is next to the pointer: what is aimed at while it stays on. */
export function onBar({ whole, list, pins }: Bar, x: number, y: number): { x: number; y: number } {
  // Above the list there is only room for the pinned ones.
  const top = pins ? pins.top + 1 : list.top - 28;
  return { x: between(x, whole.left + 1, whole.right - 1), y: between(y, top, list.bottom - 1) };
}

/** `grip`: how far under its upper edge it was taken. */
export function lies({ list, pins, lane }: Bar, x: number, y: number, grip: number, pin: boolean): Lies {
  if (pin && pins)
    return {
      x: between(x - pins.width / 2, pins.left, pins.right - pins.width),
      y: between(y - pins.height / 2, pins.top, pins.bottom - pins.height),
      width: pins.width,
      height: pins.height,
      tile: true,
    };
  return {
    x: lane.left,
    // Where nothing is pinned yet the room for it opens just over the list.
    y: between(y - grip, pin ? list.top - 28 : list.top, list.bottom - LINE),
    width: lane.right - lane.left,
    height: LINE,
    tile: false,
  };
}

/** Held on top of a line it moves in, so that the one under it, with its icon, is still seen. */
export const onTop = (l: Lies): Lies => (l.tile || l.width < 90 ? l : { ...l, x: l.x + 30, width: l.width - 30 });

const box = (e: Element): Box => {
  const { left, top, right, bottom } = e.getBoundingClientRect();
  return { left, top, right, bottom };
};

/** Reads the bar from the screen. `group`: the one it would go into. */
export function readBar(group: number | null): Bar | null {
  const whole = document.querySelector(".br .tabs");
  const lane = document.querySelector<HTMLElement>('.br [data-lane=""]');
  const seen = lane?.parentElement;
  if (!whole || !lane || !seen) return null;
  const [all, view] = [box(lane), box(seen)];
  // The last line is "New tab", and nothing goes under that.
  const last = lane.querySelector(":scope > .ln:last-child > .new")?.getBoundingClientRect().height ?? 0;
  const pins = document.querySelector(".br [data-pins]:not(.empty)");
  const tile = pins?.querySelector("[data-pin], .hole")?.getBoundingClientRect();
  const inner = group === null ? null : document.querySelector(`.br [data-lane="${group}"]`);
  return {
    whole: box(whole),
    list: { ...view, bottom: Math.max(view.top + LINE, Math.min(view.bottom, all.bottom - last)) },
    pins: pins && tile ? { ...box(pins), width: tile.width, height: tile.height } : null,
    lane: box(inner ?? lane),
  };
}
