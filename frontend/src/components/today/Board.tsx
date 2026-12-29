import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as Keys, type PointerEvent as Press, type ReactNode } from "react";
import { GripHorizontal, Minus, RectangleHorizontal, Square } from "lucide-react";

import { prefersReducedMotion } from "@/components/shared/usePresence";
import { cn } from "@/utils/cn";

import { moved, pack, shapeOf, type Piece } from "./layout";
import "./board.css";

/** What a tile gets to know about the room it has. */
export interface Room {
  /** Columns and half rows. On a phone always one of each: a list there has one
   *  column, and is as high as what is in it. */
  w: number;
  h: number;
  phone: boolean;
  /** On a phone: the whole width, not half of it. */
  full: boolean;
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
  /** The page it opens, for the way it grows and shrinks. */
  to?: string;
  /** Always there, always first: not to be moved or taken off. */
  fixed?: boolean;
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

/**
 * The board of tiles. Each lies in a grid at a place ``layout.ts`` works out;
 * when something changes they slide there. While it is being put in order a
 * tile can be taken anywhere with the mouse (by its grip with a finger, or
 * with the arrow keys) and the others make way; each can be made wide or
 * narrow, or taken off.
 */
export function Board({
  tiles,
  wide,
  editing,
  first,
  onOrder,
  onWide,
  onRemove,
  onMax,
}: {
  /** In the person's order. */
  tiles: BoardTile[];
  /** What the person chose: two columns, one, or nothing. */
  wide: (key: string) => boolean | undefined;
  editing: boolean;
  /** The tiles come in one after the other: only when the board first shows. */
  first?: boolean;
  onOrder: (keys: string[]) => void;
  onWide: (key: string, wide: boolean) => void;
  onRemove: (key: string) => void;
  /** How wide it is, for what stands over it. */
  onMax?: (px: number) => void;
}) {
  const outer = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const els = useRef(new Map<string, HTMLElement>());
  const room = useRoom(outer);
  /** The order while a tile is in hand. */
  const [draft, setDraft] = useState<string[] | null>(null);
  const [held, setHeld] = useState<string | null>(null);
  const [said, setSaid] = useState("");

  const keys = tiles.map((t) => t.key);
  const order = draft ? [...draft.filter((k) => keys.includes(k)), ...keys.filter((k) => !draft.includes(k))] : keys;
  const of = new Map(tiles.map((t) => [t.key, t]));
  const phone = room.w < 720;
  const pieces = order.map((key): Piece => {
    const t = of.get(key)!;
    const w = wide(key) ? 2 : wide(key) === false ? 1 : phone && t.full ? 2 : t.w;
    return { key, w, h: phone ? 1 : typeof t.h === "number" ? t.h : t.h(w), grows: !t.fixed && wide(key) !== false };
  });
  const { cols, max } = shapeOf(pieces, room.w, room.h - 190);
  const { places } = pack(pieces, cols);
  useLayoutEffect(() => onMax?.(max), [max, onMax]);
  const drawing = JSON.stringify([cols, places]);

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
      const before = was.current.get(key);
      if (!before || !area || calm || key === held || (before.x === to.x && before.y === to.y)) return;
      const under = slides.current.get(key);
      const seen = under ? el.getBoundingClientRect() : null;
      const [mx, my] = seen ? [seen.left - area.left - to.x, seen.top - area.top - to.y] : [0, 0];
      under?.cancel();
      const run = el.animate([{ transform: `translate(${before.x + mx - to.x}px, ${before.y + my - to.y}px)` }, { transform: "none" }], { duration: 320, easing: spring });
      slides.current.set(key, run);
      run.onfinish = run.oncancel = () => void (slides.current.get(key) === run && slides.current.delete(key));
    });
    was.current = now;
  }, [drawing, held, room.w]);
  // A tile that got bigger by itself pushed others: that is where they are now.
  useEffect(() => {
    if (typeof ResizeObserver === "undefined" || !box.current) return;
    const seen = new ResizeObserver(() => els.current.forEach((el, key) => was.current.set(key, spotOf(el))));
    seen.observe(box.current);
    return () => seen.disconnect();
  }, []);

  // What the pointer's handlers need, as it is now.
  const now = useRef({ order, onOrder });
  now.current = { order, onOrder };

  const take = (e: Press, key: string, grip: boolean) => {
    // With a finger the board scrolls, except by the grip.
    if (!editing || e.button !== 0 || (e.pointerType !== "mouse" && !grip) || (e.target as HTMLElement).closest("[data-tool]")) return;
    const el = els.current.get(key);
    const area = box.current;
    if (!area || !el) return;
    e.preventDefault();
    e.stopPropagation();
    const before = now.current.order;
    const start = { x: e.clientX, y: e.clientY };
    const r0 = el.getBoundingClientRect();
    const grab = { x: e.clientX - r0.left, y: e.clientY - r0.top };
    const pane = scroller(area);
    let at = start;
    let going = false;
    let over: string | null = key;
    let frame = 0;

    const step = () => {
      frame = requestAnimationFrame(step);
      if (pane) {
        const p = pane === document.scrollingElement ? { top: 0, bottom: window.innerHeight } : pane.getBoundingClientRect();
        const by = at.y < p.top + 56 ? at.y - p.top - 56 : at.y > p.bottom - 120 ? at.y - p.bottom + 120 : 0;
        if (by) pane.scrollTop += Math.max(-14, Math.min(14, by / 4));
      }
      const r = area.getBoundingClientRect();
      const [x, y] = [at.x - r.left, at.y - r.top];
      el.style.transform = `translate(${x - grab.x - el.offsetLeft}px, ${y - grab.y - el.offsetTop}px) scale(1.02)`;
      const on = now.current.order.find((k) => {
        const s = k !== key && !of.get(k)?.fixed && els.current.get(k);
        return s && x >= s.offsetLeft && x <= s.offsetLeft + s.offsetWidth && y >= s.offsetTop && y <= s.offsetTop + s.offsetHeight;
      });
      // Only when it comes onto another: tiles of different sizes would trade places for ever.
      if ((on ?? null) === over) return;
      over = on ?? null;
      if (on) setDraft(moved(now.current.order, key, on));
    };
    const move = (ev: PointerEvent) => {
      at = { x: ev.clientX, y: ev.clientY };
      if (going || Math.hypot(at.x - start.x, at.y - start.y) < 5) return;
      going = true;
      setHeld(key);
      setDraft(before);
      step();
    };
    const end = (keep: boolean) => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", drop);
      window.removeEventListener("keydown", esc, true);
      if (!going) return;
      const lay = el.style.transform;
      el.style.transform = "";
      if (!prefersReducedMotion()) el.animate([{ transform: lay }, { transform: "none" }], { duration: 260, easing: spring });
      setHeld(null);
      const next = now.current.order;
      if (keep && next.join() !== before.join()) now.current.onOrder(next);
      setDraft(null);
    };
    const up = () => end(true);
    const drop = () => end(false);
    const esc = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.stopPropagation();
      drop();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", drop);
    window.addEventListener("keydown", esc, true);
  };

  const nudge = (e: Keys, t: BoardTile) => {
    const by = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[e.key];
    if (!by) return;
    e.preventDefault();
    const to = order[order.indexOf(t.key) + by];
    if (!to || of.get(to)?.fixed) return;
    const next = moved(order, t.key, to);
    onOrder(next);
    setSaid(`${t.label}: ${next.indexOf(t.key) + 1} of ${next.length}`);
  };

  const hold = useCallback((key: string) => (el: HTMLElement | null) => void (el ? els.current.set(key, el) : els.current.delete(key)), []);
  const refs = useMemo(() => new Map<string, (el: HTMLElement | null) => void>(), []);
  const refOf = (key: string) => refs.get(key) ?? (refs.set(key, hold(key)), refs.get(key)!);

  return (
    <div ref={outer} className="w-full">
      <div ref={box} className="board" data-phone={phone || undefined} data-first={first || undefined} data-testid="today-board" style={{ "--cols": cols, maxWidth: phone ? undefined : max } as CSSProperties}>
        {editing && (
          <p className="sr-only" role="status">
            {said}
          </p>
        )}
        {order.map((key, i) => {
          const t = of.get(key)!;
          const p = places[key];
          const big = pieces[i].w > 1;
          return (
            <div
              key={key}
              id={`today-${key}`}
              ref={refOf(key)}
              data-tile={key}
              data-to={t.to}
              data-full={p.w > 1 || undefined}
              data-editing={(editing && !t.fixed) || undefined}
              data-held={held === key || undefined}
              onPointerDown={t.fixed ? undefined : (e) => take(e, key, false)}
              className="board-at"
              style={{ gridColumn: `${p.col + 1} / span ${p.w}`, gridRow: `${p.row + 1} / span ${p.h}`, "--i": Math.min(i, 12) } as CSSProperties}
            >
              <div {...(editing && !t.fixed ? { inert: "" } : {})} className={cn("board-in", editing && !t.fixed && "pointer-events-none")}>
                {t.body({ w: phone ? 1 : p.w, h: p.h, phone, full: p.w > 1 })}
              </div>
              {editing && !t.fixed && (
                <>
                  <TakeOff label={t.label} onClick={() => onRemove(key)} className="left-1.5 top-1.5" />
                  <div className="absolute -top-3 left-1/2 z-10 flex -translate-x-1/2 items-center rounded-[10px] border border-[var(--border)] bg-[var(--over)] text-[var(--text-muted)] shadow-[var(--shadow-md)]">
                    <button
                      type="button"
                      aria-label={`Move ${t.label}`}
                      title="Drag to move, or use the arrow keys"
                      onPointerDown={(e) => take(e, key, true)}
                      onKeyDown={(e) => nudge(e, t)}
                      className="flex h-7 w-10 cursor-grab touch-none items-center justify-center rounded-[9px] hover:text-[var(--text)] max-md:h-9 max-md:w-12"
                    >
                      <GripHorizontal className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      data-tool
                      aria-pressed={big}
                      aria-label={big ? `Make ${t.label} one column wide` : `Make ${t.label} two columns wide`}
                      title={big ? "One column" : "Two columns"}
                      onClick={() => onWide(key, !big)}
                      className="flex h-7 w-9 items-center justify-center rounded-[9px] hover:text-[var(--text)] max-md:h-9 max-md:w-11"
                    >
                      {big ? <Square className="h-3.5 w-3.5" /> : <RectangleHorizontal className="h-4 w-4" />}
                    </button>
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The minus at a tile's corner. */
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
