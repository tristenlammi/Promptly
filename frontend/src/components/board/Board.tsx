import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as Keys, type PointerEvent as Press, type ReactNode } from "react";
import { Minus } from "lucide-react";

import { prefersReducedMotion } from "@/components/shared/usePresence";
import { cn } from "@/utils/cn";

import { bottomOf, firstFree, flow, GAP, inOrder, leastH, ofPlaces, pulled, put, read, roomFor, ROW, screenOf, snapped, tidy, viewOf, type Cell, type Corner, type Grid, type Limits, type Saved, type Screen } from "./grid";
import { pack, shapeOf, type Piece } from "./layout";
import "./board.css";

/** What a tile gets to know about the room it has. */
export interface Room {
  /** Columns and half rows. On a phone always one of each: a list there has one
   *  column, and is as high as what is in it. */
  w: number;
  h: number;
  /** How wide it is in cells: three to a column. */
  cells: number;
  /** The person made it this high: it doesn't grow with what is in it, so only what fits is shown. */
  set: boolean;
  phone: boolean;
  /** On a phone: the whole width, not half of it. */
  full: boolean;
  /** How wide it is on this screen, in pixels. */
  px: number;
}

export interface BoardTile {
  key: string;
  label: string;
  /** Columns it would like on a computer. */
  w: 1 | 2;
  /** Half rows it would like there, for its width: 2 is the smallest tile, 6 the highest. */
  h: number | ((w: number) => number);
  /** The whole width of a phone. */
  full?: boolean;
  /** On a phone, on a board where every tile has a height of its own (``exact``): in columns (of two) and half rows. */
  phone?: { w: 1 | 2; h: number };
  /** The page it opens, for the way it grows and shrinks. */
  to?: string;
  /** Comes and goes by itself: not to be moved or taken off. */
  fixed?: boolean;
  /** As high as the words in it, whatever was chosen; what is below makes room. */
  hugs?: boolean;
  /** How small and how large it may be made, in cells. */
  limits?: Partial<Limits>;
  body: (room: Room) => ReactNode;
}

const spring = "cubic-bezier(0.2, 0.8, 0.2, 1)";

function scroller(el: HTMLElement | null): HTMLElement | null {
  for (let e = el?.parentElement ?? null; e; e = e.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(e).overflowY)) return e;
  }
  return document.scrollingElement as HTMLElement | null;
}

/** Where it lies in the board, without what moves it. */
const spotOf = (el: HTMLElement) => ({ x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight });

/** The room there is for the board: known before it is first drawn. */
function useRoom(box: React.RefObject<HTMLElement>) {
  const [room, setRoom] = useState(() => ({ w: Math.min(window.innerWidth - (window.innerWidth <= 768 ? 28 : 56), 4000), h: window.innerHeight }));
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const look = () => setRoom((was) => (el.clientWidth && (was.w !== el.clientWidth || was.h !== window.innerHeight) ? { w: el.clientWidth, h: window.innerHeight } : was));
    look();
    if (typeof ResizeObserver === "undefined") return;
    const seen = new ResizeObserver(look);
    seen.observe(el);
    window.addEventListener("resize", look);
    return () => {
      seen.disconnect();
      window.removeEventListener("resize", look);
    };
  }, [box]);
  return room;
}

/** Three cells wide and two high, unless a tile says otherwise. */
const ANY: Limits = { w: 3, h: 2, mostW: 12, mostH: 10 };
/** A finger that stays this long takes the tile; one that moves on scrolls. */
const HOLD_MS = 170;
const CORNERS: Corner[] = ["nw", "ne", "sw", "se"];

/**
 * The board of tiles. Until the person changes something they lie where
 * ``layout.ts`` works out. In Customise it is a grid (``grid.ts``): a tile
 * goes where it is put, each corner makes it larger or smaller, and only what
 * is in the way moves. From then on that is the board for this kind of screen.
 */
export function Board({
  tiles,
  wide,
  saved,
  editing,
  first,
  onGrid,
  onRemove,
  onMax,
  onPick,
  exact = false,
  name = "today",
}: {
  /** In the person's order. */
  tiles: BoardTile[];
  /** What was chosen before there was a grid: two columns, one, or nothing. */
  wide: (key: string) => boolean | undefined;
  saved?: Saved;
  editing: boolean;
  /** The tiles come in one after the other: only when the board first shows. */
  first?: boolean;
  onGrid: (screen: Screen, grid: Grid) => void;
  onRemove: (key: string) => void;
  /** How wide it is, for what stands over it. */
  onMax?: (px: number) => void;
  /** Pressed, not dragged, in Customise (or Enter): what this tile shows. */
  onPick?: (key: string) => void;
  /** Every tile is as high as it says from the start, not as high as what is in it: nothing jumps when Customise opens. */
  exact?: boolean;
  /** Which board it is, for the ids: ``today-tasks``. */
  name?: string;
}) {
  const outer = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const els = useRef(new Map<string, HTMLElement>());
  const room = useRoom(outer);
  /** The board while a tile is in hand. */
  const [draft, setDraft] = useState<Grid | null>(null);
  const [held, setHeld] = useState<{ key: string; how: "move" | "size" } | null>(null);
  const [said, setSaid] = useState("");
  /** How high the tiles were that a board nobody arranged made itself. */
  const seen = useRef(new Map<string, number>());
  const [needs, setNeeds] = useState<Record<string, number>>({});

  const of = new Map(tiles.map((t) => [t.key, t]));
  const phone = room.w < 720;
  const { screen, cols: across } = screenOf(room.w);
  const pieces = tiles.map((t): Piece => {
    const w = wide(t.key) ? 2 : wide(t.key) === false ? 1 : phone && t.phone ? t.phone.w : phone && t.full ? 2 : t.w;
    return { key: t.key, w, h: phone && exact && t.phone ? t.phone.h : phone && !exact ? 1 : typeof t.h === "number" ? t.h : t.h(w), grows: !t.fixed && wide(t.key) !== false };
  });
  const auto = shapeOf(pieces, room.w, room.h - 190);
  const { places } = pack(pieces, auto.cols);

  const limitsOf = (key: string): Limits => {
    const t = of.get(key);
    const l = { ...ANY, ...t?.limits };
    if (phone) return { ...l, w: 2, mostW: 4, h: t?.hugs ? (needs[key] ?? 2) : l.h };
    return t?.hugs ? { ...l, h: needs[key] ?? leastH(l, l.w) } : l;
  };
  /** The layout this screen has, or takes from a larger one. */
  const kept = ((): Grid | null => {
    const own = saved?.[screen];
    const g = own ? read(own) : screen === "narrow" && saved?.wide ? flow(read(saved.wide), across) : null;
    return g && screen === "wide" && !roomFor(g, room.w) ? flow(g, across) : g;
  })();
  const set = !!kept || editing || exact;

  const grid = useMemo((): Grid => {
    if (draft) return draft;
    if (!set) return ofPlaces(places, phone ? 2 : 3);
    const n = Math.max(across, 1);
    let g: Grid;
    if (kept) g = Object.fromEntries(Object.entries(kept).filter(([k]) => of.has(k)));
    else {
      // On a phone a tile is as high as what is in it, so that is what it starts from.
      g = phone && !exact ? ofPlaces(pack(pieces.map((p) => ({ ...p, grows: false, h: Math.max(2, seen.current.get(p.key) ?? 0) })), 2).places, 2) : phone ? ofPlaces(places, 2) : ofPlaces(places, 3, Math.max(0, Math.floor((n - auto.cols * 3) / 2)));
    }
    const width = Math.max(n, ...Object.values(g).map((c) => c.x + c.w));
    g = tidy(g, limitsOf, width);
    for (const p of pieces) {
      if (g[p.key]) continue;
      const l = limitsOf(p.key);
      const w = Math.max(l.w, Math.min(l.mostW, p.w * (phone ? 2 : 3)));
      const t = of.get(p.key)!;
      const h = phone && exact && t.phone ? t.phone.h : Math.max(leastH(l, w), typeof t.h === "number" ? t.h : t.h(1));
      // A gap that was left is the person's: what comes and goes by itself lies under the rest.
      g[p.key] = t.fixed && kept ? { x: 0, y: bottomOf(g), w, h } : firstFree(g, w, h, width);
    }
    return g;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- worked out anew when any of these say something else
  }, [draft, set, editing, room.w, room.h, JSON.stringify([pieces, kept, needs])]);

  const view = set ? viewOf(grid, room.w, editing) : { from: 0, cols: auto.cols * (phone ? 2 : 3), max: auto.max };
  const order = useRef<string[]>([]);
  // The one in hand mustn't change its place in the page.
  if (!draft) order.current = inOrder(grid);
  const keys = order.current.filter((k) => of.has(k) && grid[k]);
  useLayoutEffect(() => onMax?.(view.max), [view.max, onMax]);
  const drawing = JSON.stringify([view, grid]);

  // They slide from where they were seen last to where they are now.
  const was = useRef(new Map<string, { x: number; y: number }>());
  const slides = useRef(new Map<string, Animation>());
  useLayoutEffect(() => {
    const calm = prefersReducedMotion();
    const now = new Map<string, { x: number; y: number }>();
    const area = box.current?.getBoundingClientRect();
    els.current.forEach((el, key) => {
      const to = spotOf(el);
      now.set(key, to);
      if (!set) seen.current.set(key, Math.ceil((to.h + GAP) / ROW - 0.07));
      const before = was.current.get(key);
      if (!before || !area || calm || key === held?.key || (before.x === to.x && before.y === to.y)) return;
      const under = slides.current.get(key);
      const seenAt = under ? el.getBoundingClientRect() : null;
      const [mx, my] = seenAt ? [seenAt.left - area.left - to.x, seenAt.top - area.top - to.y] : [0, 0];
      under?.cancel();
      const run = el.animate([{ transform: `translate(${before.x + mx - to.x}px, ${before.y + my - to.y}px)` }, { transform: "none" }], { duration: 320, easing: spring });
      slides.current.set(key, run);
      run.onfinish = run.oncancel = () => void (slides.current.get(key) === run && slides.current.delete(key));
    });
    was.current = now;
  }, [drawing, held, room.w, set]);
  // A tile that got bigger by itself pushed others: that is where they are now.
  useEffect(() => {
    if (typeof ResizeObserver === "undefined" || !box.current) return;
    const watch = new ResizeObserver(() =>
      els.current.forEach((el, key) => {
        const at = spotOf(el);
        was.current.set(key, at);
        if (!set) seen.current.set(key, Math.ceil((at.h + GAP) / ROW - 0.07));
      }),
    );
    watch.observe(box.current);
    return () => watch.disconnect();
  }, [set]);

  // The day in words is as high as it is long.
  const hugs = tiles.filter((t) => t.hugs).map((t) => t.key).join();
  useLayoutEffect(() => {
    if (!set || !hugs) return;
    const look = () =>
      setNeeds((n) => {
        const next = { ...n };
        for (const key of hugs.split(",")) {
          const inside = els.current.get(key)?.querySelector<HTMLElement>(".board-in");
          if (inside) next[key] = Math.max(1, Math.ceil((inside.offsetHeight + GAP - 24) / ROW));
        }
        return Object.keys(next).every((k) => next[k] === n[k]) ? n : next;
      });
    look();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(look);
    for (const key of hugs.split(",")) {
      const inside = els.current.get(key)?.querySelector(".board-in");
      if (inside) watch.observe(inside);
    }
    return () => watch.disconnect();
  }, [set, hugs]);

  // What the pointer's handlers need, as it is now.
  const now = useRef({ grid, onGrid, onPick, limitsOf, screen, cols: view.cols });
  now.current = { grid, onGrid, onPick, limitsOf, screen, cols: view.cols };
  /** A finger holds a tile: the page stays where it is. */
  const holding = useRef(false);
  useEffect(() => {
    const el = box.current;
    if (!editing || !el) return;
    const stay = (e: TouchEvent) => void (holding.current && e.cancelable && e.preventDefault());
    el.addEventListener("touchmove", stay, { passive: false });
    return () => el.removeEventListener("touchmove", stay);
  }, [editing]);

  /** By a corner to make it larger or smaller, else to move it. */
  const take = (e: Press, key: string, corner?: Corner) => {
    if (!editing || e.button !== 0) return;
    const el = els.current.get(key);
    const area = box.current;
    if (!area || !el) return;
    e.stopPropagation();
    const finger = e.pointerType !== "mouse" && !corner;
    if (!finger) e.preventDefault();
    const before = now.current.grid;
    const from = before[key];
    const limits = now.current.limitsOf(key);
    const cols = now.current.cols;
    const start = { x: e.clientX, y: e.clientY };
    const r0 = el.getBoundingClientRect();
    /** From where the pointer is to the corner it pulls, or to the tile's own. */
    const grab = { x: e.clientX - (corner?.endsWith("e") ? r0.right : r0.left), y: e.clientY - (corner?.startsWith("s") ? r0.bottom : r0.top) };
    const pitch = (area.clientWidth + GAP) / cols;
    const pane = scroller(area);
    let at = start;
    let going = false;
    let last = "";
    let frame = 0;
    let wait = 0;

    const step = () => {
      frame = requestAnimationFrame(step);
      if (pane) {
        const p = pane === document.scrollingElement ? { top: 0, bottom: window.innerHeight } : pane.getBoundingClientRect();
        const by = at.y < p.top + 56 ? at.y - p.top - 56 : at.y > p.bottom - 120 ? at.y - p.bottom + 120 : 0;
        if (by) pane.scrollTop += Math.max(-14, Math.min(14, by / 4));
      }
      const r = area.getBoundingClientRect();
      const [x, y] = [at.x - r.left - grab.x, at.y - r.top - grab.y];
      let to: Cell;
      if (corner) {
        // The far edge of a cell is a gap short of the next one.
        const free = pulled(from, corner, (x + (corner.endsWith("e") ? GAP : 0)) / pitch, (y + (corner.startsWith("s") ? GAP : 0)) / ROW, limits, cols);
        to = snapped(free);
        el.style.width = `${free.w * pitch - GAP}px`;
        el.style.height = `${free.h * ROW - GAP}px`;
        el.style.transform = `translate(${free.x * pitch - el.offsetLeft}px, ${free.y * ROW - el.offsetTop}px)`;
      } else {
        const [fx, fy] = [Math.max(-24, Math.min(area.clientWidth - el.offsetWidth + 24, x)), Math.max(-24, y)];
        to = { ...from, x: Math.max(0, Math.min(cols - from.w, Math.round(fx / pitch))), y: Math.max(0, Math.round(fy / ROW)) };
        el.style.transform = `translate(${fx - el.offsetLeft}px, ${fy - el.offsetTop}px) scale(1.015)`;
      }
      const is = [to.x, to.y, to.w, to.h].join();
      if (is === last) return;
      last = is;
      // Always from how it was: what made way goes back when the tile moves on.
      setDraft(put(before, key, to, cols));
    };
    const begin = () => {
      going = true;
      holding.current = true;
      slides.current.get(key)?.cancel();
      setHeld({ key, how: corner ? "size" : "move" });
      setDraft(before);
      step();
    };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      at = { x: ev.clientX, y: ev.clientY };
      const far = Math.hypot(at.x - start.x, at.y - start.y);
      if (going) return;
      if (finger) return void (far > 9 && end(false));
      if (far >= (corner ? 1 : 5)) begin();
    };
    const end = (keep: boolean) => {
      window.clearTimeout(wait);
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", drop);
      window.removeEventListener("keydown", esc, true);
      holding.current = false;
      if (!going) return;
      going = false;
      const lay = { transform: el.style.transform, width: `${el.offsetWidth}px`, height: `${el.offsetHeight}px` };
      const next = now.current.grid;
      setHeld(null);
      if (keep && JSON.stringify(next) !== JSON.stringify(before)) now.current.onGrid(now.current.screen, next);
      setDraft(null);
      el.style.transform = el.style.width = el.style.height = "";
      if (prefersReducedMotion() || !keep) return;
      el.animate([lay, { transform: "none", width: `${el.offsetWidth}px`, height: `${el.offsetHeight}px` }], { duration: 260, easing: spring });
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      const pressed = !going && !corner;
      end(true);
      if (pressed) now.current.onPick?.(key);
    };
    const drop = () => end(false);
    const esc = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.stopPropagation();
      drop();
    };
    if (finger) wait = window.setTimeout(begin, HOLD_MS);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", drop);
    window.addEventListener("keydown", esc, true);
  };

  const nudge = (e: Keys, t: BoardTile) => {
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      return onRemove(t.key);
    }
    if (onPick && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      return onPick(t.key);
    }
    const by = { ArrowUp: [0, -1], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowRight: [1, 0] }[e.key];
    if (!by) return;
    e.preventDefault();
    const c = grid[t.key];
    const to = e.shiftKey
      ? snapped(pulled(c, "se", c.x + c.w + by[0], c.y + c.h + by[1], limitsOf(t.key), view.cols))
      : { ...c, x: Math.max(0, Math.min(view.cols - c.w, c.x + by[0])), y: Math.max(0, c.y + by[1]) };
    if (JSON.stringify(to) === JSON.stringify(c)) return;
    onGrid(screen, put(grid, t.key, to, view.cols));
    setSaid(e.shiftKey ? `${t.label}: ${to.w} wide, ${to.h} high` : `${t.label}: column ${to.x + 1}, row ${to.y + 1}`);
  };

  const hold = useCallback((key: string) => (el: HTMLElement | null) => void (el ? els.current.set(key, el) : els.current.delete(key)), []);
  const refs = useMemo(() => new Map<string, (el: HTMLElement | null) => void>(), []);
  const refOf = (key: string) => refs.get(key) ?? (refs.set(key, hold(key)), refs.get(key)!);
  const lies = (c: Cell) => ({ gridColumn: `${c.x - view.from + 1} / span ${c.w}`, gridRow: `${c.y + 1} / span ${c.h}` });
  // Room under the last one, to put something there.
  const high = set ? (bottomOf(grid) + (editing ? 2 : 0)) * ROW - GAP : undefined;

  return (
    <div ref={outer} className="w-full">
      <div
        ref={box}
        className="board"
        data-phone={phone || undefined}
        data-set={set || undefined}
        data-open={editing || undefined}
        data-first={first || undefined}
        data-testid={`${name}-board`}
        style={{ "--cols": view.cols, "--pitch": `${((phone ? room.w : view.max) + GAP) / view.cols}px`, maxWidth: phone ? undefined : view.max, minHeight: high } as CSSProperties}
      >
        {editing && (
          <p className="sr-only" role="status">
            {said}
          </p>
        )}
        {held && grid[held.key] && <div aria-hidden className="board-ghost" style={lies(grid[held.key])} />}
        {keys.map((key, i) => {
          const t = of.get(key)!;
          const c = grid[key];
          const mine = editing && !t.fixed;
          return (
            <div
              key={key}
              id={`${name}-${key}`}
              ref={refOf(key)}
              data-tile={key}
              data-to={t.to}
              data-full={(phone ? c.w > 2 : c.w > 3) || undefined}
              data-editing={mine || undefined}
              data-held={held?.key === key ? held.how : undefined}
              data-hugs={t.hugs || undefined}
              className="board-at"
              style={{ ...lies(c), "--i": Math.min(i, 12) } as CSSProperties}
            >
              <div {...(mine ? { inert: "" } : {})} className={cn("board-in", mine && "pointer-events-none")}>
                {t.body({ w: phone ? 1 : Math.max(1, Math.floor(c.w / 3)), h: c.h, cells: c.w, set, phone: phone && !set, full: !set && (phone ? c.w > 2 : c.w > 3), px: Math.round((c.w * ((phone ? room.w : view.max) + GAP)) / view.cols - GAP) })}
              </div>
              {mine && (
                <>
                  <button
                    type="button"
                    aria-label={`${t.label}: move with the arrow keys, change its size with Shift and the arrow keys, ${onPick ? "choose what it shows with Enter, " : ""}take it off with Delete`}
                    onPointerDown={(e) => take(e, key)}
                    onKeyDown={(e) => nudge(e, t)}
                    onContextMenu={(e) => e.preventDefault()}
                    className="board-grab"
                  />
                  {CORNERS.map((corner) => (
                    <span key={corner} aria-hidden data-corner={corner} onPointerDown={(e) => take(e, key, corner)} className="board-corner" />
                  ))}
                  <TakeOff label={t.label} onClick={() => onRemove(key)} className="left-1/2 top-0" />
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The minus on a tile's edge. */
function TakeOff({ label, onClick, className }: { label: string; onClick: () => void; className: string }) {
  return (
    <button
      type="button"
      data-tool
      aria-label={`Take ${label} off`}
      title="Take it off"
      onClick={onClick}
      className={cn("group ui-reach absolute z-10 flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full", className)}
    >
      <span className="flex h-7 w-7 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--over)] text-[var(--text)] shadow-[var(--shadow-md)] transition group-hover:bg-[var(--active)]">
        <Minus className="h-4 w-4" strokeWidth={2.5} />
      </span>
    </button>
  );
}
