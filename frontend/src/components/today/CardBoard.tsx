import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { GripHorizontal, Minus, RectangleHorizontal, Square } from "lucide-react";

import { cn } from "@/utils/cn";
import { columnsFor, moved, place, under, type Spot } from "./masonry";

/**
 * A page of cards. While it is being edited a card can be taken anywhere with
 * the mouse (by its grip with a finger, or with the arrow keys), and the
 * others slide out of its way; each can be made wide, or taken off.
 */
export interface BoardCard {
  key: string;
  label: string;
  body: ReactNode;
}

const GAP = 14;

interface Held {
  key: string;
  /** Where on the card it was taken. */
  dx: number;
  dy: number;
  x: number;
  y: number;
}

function scroller(el: HTMLElement | null): HTMLElement | null {
  for (let e = el?.parentElement ?? null; e; e = e.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(e).overflowY)) return e;
  }
  return document.scrollingElement as HTMLElement | null;
}

export function CardBoard({
  cards,
  wide,
  editing,
  onOrder,
  onWide,
  onRemove,
}: {
  /** In the person's order. */
  cards: BoardCard[];
  wide: Set<string>;
  editing: boolean;
  onOrder: (keys: string[]) => void;
  onWide: (key: string) => void;
  onRemove: (key: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const els = useRef(new Map<string, HTMLElement>());
  const [width, setWidth] = useState(0);
  const [heights, setHeights] = useState<Record<string, number>>({});
  /** The order while a card is in hand. */
  const [draft, setDraft] = useState<string[] | null>(null);
  const [held, setHeld] = useState<Held | null>(null);
  // Nothing slides on the way to its first place.
  const [settled, setSettled] = useState(false);
  const [said, setSaid] = useState("");

  const keys = cards.map((c) => c.key);
  const all = keys.join(" ");
  const order = draft ? [...draft.filter((k) => keys.includes(k)), ...keys.filter((k) => !draft.includes(k))] : keys;
  const { spots, height } = place(order.map((key) => ({ key, height: heights[key] ?? 0, wide: wide.has(key) })), width, GAP);
  const two = columnsFor(width) > 1;

  // Compared here and not inside ``setHeights(had => …)``: while a slower update waits,
  // React runs such a function again on every render, and each run made a new object, so
  // the page went round until React stopped it ("This page hit a problem").
  const last = useRef<{ width: number; heights: Record<string, number> }>({ width: 0, heights: {} });
  const measure = useCallback(() => {
    const had = last.current;
    const wide = box.current?.clientWidth ?? had.width;
    const high: Record<string, number> = {};
    els.current.forEach((el, k) => (high[k] = el.offsetHeight));
    const same = Object.keys(high).length === Object.keys(had.heights).length && Object.entries(high).every(([k, v]) => had.heights[k] === v);
    if (same && wide === had.width) return;
    last.current = { width: wide, heights: same ? had.heights : high };
    setWidth(wide);
    setHeights(last.current.heights);
  }, []);
  useLayoutEffect(measure);
  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const seen = new ResizeObserver(measure);
    if (box.current) seen.observe(box.current);
    els.current.forEach((el) => seen.observe(el));
    return () => seen.disconnect();
  }, [measure, all]);
  useEffect(() => {
    if (!width) return;
    const t = requestAnimationFrame(() => requestAnimationFrame(() => setSettled(true)));
    return () => cancelAnimationFrame(t);
  }, [width]);

  // What the pointer's handlers need, as it is now.
  const now = useRef({ spots, order, onOrder });
  now.current = { spots, order, onOrder };

  const take = (e: React.PointerEvent, key: string, grip: boolean) => {
    // With a finger the page scrolls, except by the grip.
    if (!editing || e.button !== 0 || (e.pointerType !== "mouse" && !grip) || (e.target as HTMLElement).closest("[data-tool]")) return;
    const area = box.current;
    const spot = now.current.spots[key];
    if (!area || !spot) return;
    e.preventDefault();
    e.stopPropagation();
    const before = now.current.order;
    const start = [e.clientX, e.clientY] as const;
    const r0 = area.getBoundingClientRect();
    const [dx, dy] = [e.clientX - r0.left - spot.x, e.clientY - r0.top - spot.y];
    const pane = scroller(area);
    let at = [e.clientX, e.clientY] as [number, number];
    let going = false;
    let over: string | null = key;
    let frame = 0;

    const step = () => {
      frame = requestAnimationFrame(step);
      if (pane) {
        const p = pane === document.scrollingElement ? { top: 0, bottom: window.innerHeight } : pane.getBoundingClientRect();
        const by = at[1] < p.top + 56 ? at[1] - p.top - 56 : at[1] > p.bottom - 56 ? at[1] - p.bottom + 56 : 0;
        if (by) pane.scrollTop += Math.max(-14, Math.min(14, by / 4));
      }
      const r = area.getBoundingClientRect();
      const [x, y] = [at[0] - r.left, at[1] - r.top];
      setHeld((h) => (h && h.x === x && h.y === y ? h : { key, dx, dy, x, y }));
      const on = under(now.current.spots, now.current.order, x, y);
      // Only when it comes onto another: cards of different heights would trade places for ever.
      if (on === over) return;
      over = on;
      if (on && on !== key) setDraft(moved(now.current.order, key, on));
    };
    const move = (ev: PointerEvent) => {
      at = [ev.clientX, ev.clientY];
      if (going || Math.hypot(at[0] - start[0], at[1] - start[1]) < 5) return;
      going = true;
      setDraft(before);
      step();
    };
    const end = (keep: boolean) => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", drop);
      window.removeEventListener("keydown", esc, true);
      setHeld(null);
      const next = now.current.order;
      if (going && keep && next.join() !== before.join()) now.current.onOrder(next);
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

  const nudge = (e: React.KeyboardEvent, c: BoardCard) => {
    const by = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[e.key];
    const to = by && order[order.indexOf(c.key) + by];
    if (!by) return;
    e.preventDefault();
    if (!to) return;
    const next = moved(order, c.key, to);
    onOrder(next);
    setSaid(`${c.label}: ${next.indexOf(c.key) + 1} of ${next.length}`);
  };

  const at = (s: Spot | undefined, key: string): React.CSSProperties =>
    held?.key === key ? { left: held.x - held.dx, top: held.y - held.dy, width: s?.w } : { left: s?.x ?? 0, top: s?.y ?? 0, width: s?.w || "100%" };

  return (
    <div ref={box} className="relative" style={{ height: height || undefined }} data-testid="today-board">
      {editing && (
        <p className="sr-only" role="status">
          {said}
        </p>
      )}
      {cards.map((c) => {
        const mine = held?.key === c.key;
        const big = wide.has(c.key);
        return (
          <div
            key={c.key}
            id={`today-${c.key}`}
            ref={(el) => {
              if (el) els.current.set(c.key, el);
              else els.current.delete(c.key);
            }}
            onPointerDown={(e) => take(e, c.key, false)}
            className={cn(
              "absolute scroll-mt-4 rounded-card",
              settled && !mine && "transition-[left,top,box-shadow] duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)] motion-reduce:transition-none",
              !settled && !width && "opacity-0",
              editing && "cursor-grab select-none outline outline-1 outline-offset-2 outline-[var(--border-strong,var(--border))]",
              mine && "z-20 cursor-grabbing shadow-2xl outline-[var(--highlight)]",
            )}
            style={at(spots[c.key], c.key)}
          >
            <div {...(editing ? { inert: "" } : {})} className={cn(editing && "pointer-events-none")}>
              {c.body}
            </div>
            {editing && (heights[c.key] ?? 1) > 0 ? (
              <>
                <TakeOff label={c.label} onClick={() => onRemove(c.key)} className="left-1 top-1" />
                <div className="absolute -top-3 left-1/2 z-10 flex -translate-x-1/2 items-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)] shadow-sm">
                  <button
                    type="button"
                    aria-label={`Move ${c.label}`}
                    title="Drag to move, or use the arrow keys"
                    onPointerDown={(e) => take(e, c.key, true)}
                    onKeyDown={(e) => nudge(e, c)}
                    className="flex h-6 w-9 cursor-grab touch-none items-center justify-center rounded-full hover:text-[var(--text)]"
                  >
                    <GripHorizontal className="h-3.5 w-3.5" />
                  </button>
                  {two && (
                    <button
                      type="button"
                      data-tool
                      aria-pressed={big}
                      aria-label={big ? `Make ${c.label} one column wide` : `Make ${c.label} two columns wide`}
                      title={big ? "One column" : "Two columns"}
                      onClick={() => onWide(c.key)}
                      className="flex h-6 w-8 items-center justify-center rounded-full hover:text-[var(--text)]"
                    >
                      {big ? <Square className="h-3 w-3" /> : <RectangleHorizontal className="h-3.5 w-3.5" />}
                    </button>
                  )}
                </div>
              </>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/** The minus at a card's corner. On a touch screen it takes a bigger area than it shows. */
export function TakeOff({ label, onClick, className }: { label: string; onClick: () => void; className: string }) {
  return (
    <button
      type="button"
      data-tool
      aria-label={`Take ${label} off`}
      title="Take it off"
      onClick={onClick}
      className={cn("group absolute z-10 flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full", className)}
    >
      <span className="flex h-6 w-6 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-sm transition group-hover:bg-[var(--danger-fill)] group-hover:text-white">
        <Minus className="h-3.5 w-3.5" strokeWidth={3} />
      </span>
    </button>
  );
}
