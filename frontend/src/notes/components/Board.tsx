import { DndContext, DragOverlay, MouseSensor, TouchSensor, pointerWithin, useDndContext, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { Box } from "lucide-react";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, createContext, type CSSProperties, type ReactNode } from "react";

import { tagColor } from "@/api/tags";
import { Skeleton } from "@/components/shared/Skeleton";
import { cn } from "@/utils/cn";

import type { Drawer } from "../board";
import { guess } from "../card";
import { displayTitle, type Note } from "../types";
import { NoteCard } from "./NoteCard";

/**
 * The board: cards in columns, each into the shortest one, that glide to
 * their new place. A card is dragged into a drawer (put away) or, among the
 * ones kept at hand, onto another. A finger holds the card: let go without
 * moving for everything you can do with it, or wipe it sideways off the board.
 */

const still = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** When a hold or a wipe ended: the tap that comes after it opens nothing. */
export const touched = { at: 0 };
export const justTouched = () => Date.now() - touched.at < 400;

const drawerId = (d: Pick<Drawer, "id">) => `drawer:${d.id ?? ""}`;

const Dragging = createContext<{ id: string | null }>({ id: null });

/** Around everything a card can be dragged over. */
export function BoardGround({
  notes,
  drawers,
  onAway,
  onMove,
  onHold,
  children,
}: {
  notes: Record<string, Note>;
  drawers: Drawer[];
  onAway: (id: string, drawer: Drawer) => void;
  /** Kept at hand: put ``id`` where ``over`` is. */
  onMove: (id: string, over: string) => void;
  onHold: (id: string, at: { x: number; y: number }) => void;
  children: ReactNode;
}) {
  const [active, setActive] = useState<{ id: string; width: number } | null>(null);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 450, tolerance: 8 } }),
  );
  const onEnd = (e: DragEndEvent) => {
    const id = String(e.active.id);
    const over = e.over ? String(e.over.id) : null;
    touched.at = Date.now();
    setActive(null);
    const t = (e.activatorEvent as TouchEvent).touches?.[0];
    if (t && Math.abs(e.delta.x) + Math.abs(e.delta.y) < 12) return onHold(id, { x: t.clientX, y: t.clientY });
    if (!over || over === id) return;
    const d = drawers.find((x) => drawerId(x) === over);
    if (d) onAway(id, d);
    else if (notes[id]?.pinned && notes[over]?.pinned) onMove(id, over);
  };
  const dragged = active ? notes[active.id] : null;
  const value = useMemo(() => ({ id: active?.id ?? null }), [active?.id]);
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={pointerWithin}
      onDragStart={(e) => {
        const el = document.querySelector<HTMLElement>(`[data-glide="${e.active.id}"]`);
        setActive({ id: String(e.active.id), width: Math.min(el?.offsetWidth ?? 240, 300) });
        try {
          if ((e.activatorEvent as TouchEvent).touches) navigator.vibrate?.(8);
        } catch {
          // nothing to feel
        }
      }}
      onDragCancel={() => setActive(null)}
      onDragEnd={onEnd}
      accessibility={{ screenReaderInstructions: { draggable: "" } }}
    >
      <Dragging.Provider value={value}>{children}</Dragging.Provider>
      <DragOverlay dropAnimation={null} zIndex={60}>
        {dragged && (
          <div className="rotate-[1.5deg] opacity-95 drop-shadow-xl" style={{ width: active!.width }}>
            <NoteCard note={dragged} rows={4} />
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
}

const colsFor = (w: number) => (w < 620 ? 2 : w < 900 ? 2 : w < 1500 ? 3 : 4);
/** How many columns fitted last time: the next page starts with as many. */
let lastWidth = 0;

function useWidth(): [(el: HTMLElement | null) => void, number] {
  const [width, setWidth] = useState(lastWidth);
  const ro = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLElement | null) => {
    ro.current?.disconnect();
    if (!el) return;
    const measure = () => {
      lastWidth = el.clientWidth;
      setWidth(lastWidth);
    };
    measure();
    ro.current = new ResizeObserver(measure);
    ro.current.observe(el);
  }, []);
  return [ref, width];
}

type Places = Map<string, { x: number; y: number }>;
const placesIn = (root: HTMLElement | null): Places => {
  const at: Places = new Map();
  if (!root) return at;
  const o = root.getBoundingClientRect();
  root.querySelectorAll<HTMLElement>("[data-glide]").forEach((el) => {
    const r = el.getBoundingClientRect();
    at.set(el.dataset.glide ?? "", { x: r.left - o.left, y: r.top - o.top });
  });
  return at;
};

export function Cards({ notes, label, onWipe }: { notes: Note[]; label: string; /** A finger wiped it off sideways. */ onWipe?: (note: Note) => void }) {
  const [measure, width] = useWidth();
  const phone = width < 620;
  const gap = phone ? 12 : 16;
  const cols = Math.max(1, colsFor(width));
  // On a phone the shopping list is as wide as the page, above the rest.
  const wide = phone && notes[0]?.shopping ? notes[0] : null;
  const rest = wide ? notes.slice(1) : notes;
  const root = useRef<HTMLDivElement | null>(null);
  const rows = (n: Note) => (n.shopping ? (phone ? 4 : 6) : 5);

  // Laid out again when a card comes, goes or moves; not while one is ticked.
  const key = `${cols}|${phone}|${notes.map((n) => n.id).join()}`;
  // How high each card really is, once it has been drawn at this width.
  const heights = useRef(new Map<string, number>());
  const [measured, setMeasured] = useState(0);
  const at = (id: string) => `${id}|${Math.round(width / cols)}`;
  const columns = useMemo(() => {
    const w = (width - gap * (cols - 1)) / cols;
    const high = new Array<number>(cols).fill(0);
    const out: string[][] = high.map(() => []);
    for (const n of rest) {
      const c = high.indexOf(Math.min(...high));
      out[c].push(n.id);
      high[c] += (heights.current.get(at(n.id)) ?? guess(n, w, rows(n))) + gap;
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, measured]);
  useLayoutEffect(() => {
    let news = false;
    root.current?.querySelectorAll<HTMLElement>("[data-glide]").forEach((el) => {
      const k = at(el.dataset.glide ?? "");
      if (heights.current.has(k)) return;
      heights.current.set(k, el.offsetHeight);
      news = true;
    });
    if (news) setMeasured((m) => m + 1); // laid out once more before it is seen
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, width]);
  const by = new Map(notes.map((n) => [n.id, n]));

  // Cards glide from where they were just before this change.
  const drawn = useRef<string | null>(null);
  const before = useRef<Places | null>(null);
  if (drawn.current !== null && drawn.current !== key && !before.current) before.current = placesIn(root.current);
  useLayoutEffect(() => {
    const was = before.current;
    before.current = null;
    const first = drawn.current === null;
    drawn.current = key;
    if (first || !was || !root.current || was.size > 200 || still()) return;
    const now = placesIn(root.current);
    let added = 0;
    for (const id of now.keys()) if (!was.has(id)) added++;
    if (added > 3) return; // another list altogether
    root.current.querySelectorAll<HTMLElement>("[data-glide]").forEach((el) => {
      if (typeof el.animate !== "function") return;
      const a = was.get(el.dataset.glide ?? "");
      const b = now.get(el.dataset.glide ?? "")!;
      if (!a) {
        el.animate([{ opacity: 0, transform: "scale(0.92)" }, { opacity: 1, transform: "none" }], { duration: 280, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
      } else if (Math.abs(a.x - b.x) + Math.abs(a.y - b.y) > 1) {
        el.animate([{ transform: `translate(${a.x - b.x}px, ${a.y - b.y}px)` }, { transform: "none" }], { duration: 340, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
      }
    });
  }, [key]);

  const cell = (n: Note | undefined) =>
    n && (
      <li key={n.id} data-glide={n.id} className="relative list-none">
        <Held note={n} onWipe={onWipe && !n.shopping ? () => onWipe(n) : undefined}>
          {(handle, over) => <NoteCard note={n} rows={rows(n)} handle={handle} over={over} />}
        </Held>
      </li>
    );

  return (
    <section aria-label={label}>
      <div
        ref={(el) => {
          root.current = el;
          measure(el);
        }}
      >
        {wide && (
          <ul style={{ marginBottom: rest.length ? gap : 0 }}>{cell(wide)}</ul>
        )}
        <div className="flex items-start" style={{ gap }}>
          {columns.map((c, i) => (
            <ul key={i} className="flex min-w-0 flex-1 flex-col" style={{ gap }}>
              {c.map((id) => cell(by.get(id)))}
            </ul>
          ))}
        </div>
      </div>
    </section>
  );
}

/** Placeholder cards in the board's shape while your notes load. */
export function CardsSkeleton({ label = "Loading your notes…" }: { label?: string }) {
  const [ref, width] = useWidth();
  const cols = colsFor(width);
  const lines = [5, 2, 3, 4, 2, 6, 3, 4, 2];
  return (
    <div ref={ref} role="status" aria-busy="true">
      <span className="sr-only">{label}</span>
      <div className="flex items-start gap-3 sm:gap-4" aria-hidden>
        {Array.from({ length: cols }, (_, c) => (
          <div key={c} className="flex min-w-0 flex-1 flex-col gap-3 sm:gap-4">
            {lines.map((n, i) =>
              i % cols === c && i < cols * 3 ? (
                <div key={i} className="note-c note-card flex flex-col gap-2.5 px-4 py-4">
                  <Skeleton className="h-4 w-3/5" />
                  {Array.from({ length: n }, (_, l) => (
                    <Skeleton key={l} className={cn("h-3", l === n - 1 ? "w-2/5" : "w-11/12")} />
                  ))}
                </div>
              ) : null,
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

type Wipe = { x: number; y: number; at: number; mode: "?" | "wipe" | "no"; dx: number };

function Held({ note, onWipe, children }: { note: Note; onWipe?: () => void; children: (handle: Record<string, unknown>, over: boolean) => ReactNode }) {
  const drag = useDraggable({ id: note.id });
  const drop = useDroppable({ id: note.id, disabled: !note.pinned });
  const { id: dragging } = useContext(Dragging);
  const { active } = useDndContext();
  const el = useRef<HTMLDivElement | null>(null);
  const under = useRef<HTMLDivElement>(null);
  const touch = useRef<Wipe | null>(null);
  const settle = (smooth: boolean) => {
    if (under.current) under.current.style.opacity = "0";
    if (!el.current) return;
    el.current.style.transition = smooth ? "transform 160ms ease-out, opacity 160ms ease-out" : "";
    el.current.style.transform = "";
    el.current.style.opacity = "";
  };
  useEffect(() => {
    if (dragging && touch.current) touch.current.mode = "no";
  }, [dragging]);

  const wipe = onWipe && {
    onTouchStartCapture: (e: React.TouchEvent) => {
      const p = e.touches[0];
      // One finger, and not from the very edge (that is the phone's own Back).
      touch.current = e.touches.length !== 1 || p.clientX < 24 || p.clientX > window.innerWidth - 24 ? null : { x: p.clientX, y: p.clientY, at: Date.now(), mode: "?", dx: 0 };
    },
    onTouchMove: (e: React.TouchEvent) => {
      const t = touch.current;
      const n = el.current;
      if (!t || !n || t.mode === "no") return;
      const dx = e.touches[0].clientX - t.x;
      const dy = e.touches[0].clientY - t.y;
      if (t.mode === "?") {
        if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) t.mode = "no"; // scrolling
        if (t.mode === "no" || Math.abs(dx) <= 14 || Math.abs(dx) <= Math.abs(dy) * 1.5) return;
        if (Date.now() - t.at > 400) {
          t.mode = "no"; // held first: that is dragging it
          return;
        }
        t.mode = "wipe";
        n.style.transition = "none";
      }
      t.dx = dx;
      n.style.transform = `translateX(${dx}px)`;
      n.style.opacity = String(Math.max(0.4, 1 - Math.abs(dx) / (n.offsetWidth * 1.4)));
      if (under.current) {
        under.current.style.opacity = "1";
        under.current.style.justifyContent = dx > 0 ? "flex-start" : "flex-end";
      }
    },
    onTouchEnd: () => {
      const t = touch.current;
      touch.current = null;
      if (t?.mode !== "wipe") return;
      touched.at = Date.now();
      const n = el.current;
      if (!n || Math.abs(t.dx) < Math.min(140, n.offsetWidth * 0.4)) return settle(true);
      n.style.transition = "transform 150ms ease-in, opacity 150ms ease-in";
      n.style.transform = `translateX(${t.dx > 0 ? "110%" : "-110%"})`;
      n.style.opacity = "0";
      window.setTimeout(() => {
        onWipe();
        // Still here? Put it back.
        window.setTimeout(() => settle(false), 500);
      }, 150);
    },
    onTouchCancel: () => {
      const wiping = touch.current?.mode === "wipe";
      touch.current = null;
      if (wiping) settle(true);
    },
  };
  const over = drop.isOver && active?.id !== note.id;
  return (
    <>
      {onWipe && (
        <div ref={under} aria-hidden className="pointer-events-none absolute inset-0 flex items-center rounded-[var(--r-card)] bg-[var(--highlight-soft)] px-4 text-[var(--text-muted)] opacity-0">
          <Box className="h-5 w-5" />
        </div>
      )}
      <div
        ref={(node) => {
          el.current = node;
          drag.setNodeRef(node);
          drop.setNodeRef(node);
        }}
        className={cn("relative transition-opacity", onWipe && "touch-pan-y", dragging === note.id && "opacity-30")}
        {...(wipe || {})}
      >
        {/* Only the pointer's listeners: the card's own buttons are the keyboard's way in. */}
        {children((drag.listeners as Record<string, unknown>) ?? {}, over)}
      </div>
    </>
  );
}

/** What is put away, one drawer for each label. */
export function Drawers({ drawers, open, onOpen }: { drawers: Drawer[]; open?: string | null; onOpen: (d: Drawer) => void }) {
  if (!drawers.length) return null;
  return (
    <nav aria-label="Put away">
      <h2 className="px-1.5 pb-2.5 text-[15px] font-semibold text-[var(--text-muted)]">Put away</h2>
      <div>
        {drawers.map((d) => (
          <DrawerRow key={d.id ?? ""} drawer={d} current={open !== undefined && open === (d.id ?? "none")} onOpen={() => onOpen(d)} />
        ))}
      </div>
    </nav>
  );
}

function DrawerRow({ drawer: d, current, onOpen }: { drawer: Drawer; current: boolean; onOpen: () => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: drawerId(d) });
  return (
    <button
      ref={setNodeRef}
      type="button"
      onClick={onOpen}
      aria-current={current ? "page" : undefined}
      aria-label={`${d.name}, ${d.notes.length === 1 ? "1 note" : `${d.notes.length} notes`} put away`}
      data-over={isOver || undefined}
      data-color={d.id === null ? "default" : "label"}
      className="note-c note-drawer"
      style={d.id === null ? undefined : ({ "--note-tint": tagColor({ name: d.name, color: d.color }) } as CSSProperties)}
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[17px] font-semibold md:text-[16px]">{d.name}</span>
        <span className="note-muted block truncate text-[14px]">{d.notes.length ? d.notes.slice(0, 4).map((n) => displayTitle(n).replace(/[.,;:!]+$/, "")).join(", ") : "All of it is on the board"}</span>
      </span>
      {d.notes.length > 0 && <span className="note-muted text-[15px] tabular-nums">{d.notes.length}</span>}
    </button>
  );
}
