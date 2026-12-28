import { DndContext, DragOverlay, MeasuringStrategy, MouseSensor, pointerWithin, TouchSensor, useDraggable, useDroppable, useSensor, useSensors, type DragOverEvent } from "@dnd-kit/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, House, Minus, Pencil, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { homeApi, type Home } from "@/api/home";
import { useBottomBarInset } from "@/components/shared/ToastViewport";
import { Skeleton } from "@/components/shared/Skeleton";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

import { AutomationsWidget } from "../automations/AutomationsWidget";
import { useAutomations } from "../automations/useAutomations";
import { CardShows, type Card } from "../CardShows";
import type { SheetName } from "../HomeSheets";
import type { SettingsView } from "../HomeSettingsSheet";
import { AddWidgetSheet } from "./AddWidgetSheet";
import { insideTemp, showsOf } from "../shows";
import { cardOf, Customising, RoomCard } from "./RoomCard";
import { added, changed, find, gone, isFull, itemsOf, MAX_WIDGETS, move, nameOf, nudge, resized, restRooms, roomsOf, same, scenesIn, SIZE_WORDS, sizeOf, sizesIn, spansOf, startingLayout, stillTheirs, tidy, without, type Widget, type WidgetSize } from "./layout";
import { useSettle } from "./settle";
import { DeviceWidget, GoneWidget, GroupWidget, LightsWidget, MusicWidget, RoomFull, RoomsWidget, ScenesWidget } from "./widgets";

/**
 * The home's page as widgets, in the person's own order and sizes.
 *
 * Until they customise it, it is worked out from what the home has. "Make it
 * yours" then moves things by hand: drag a widget (a finger rests on it a
 * moment first, so the page still scrolls), pull its corner to resize it,
 * tap its minus to take it off, "Add" for more; or, from the keyboard, the
 * arrow keys, plus and minus, and Delete. "Done" saves it for this person
 * in this home, on every device they use. Tapping a card (or Enter) says
 * what it shows, and lets that be changed (``CardShows``).
 */

export const layoutKey = (homeId: string) => ["home", "layout", homeId];

export function Board({
  home,
  head,
  customise,
  onSheet,
  onSettings,
  onEditing,
}: {
  home: Home;
  /** What stands above it while it's being used, and not changed. */
  head: ReactNode;
  /** Goes up by one each time "Customise this page" is pressed in the page's header. */
  customise: number;
  onSheet: (s: SheetName) => void;
  onSettings: (v: SettingsView) => void;
  onEditing: (on: boolean) => void;
}) {
  const qc = useQueryClient();
  const key = layoutKey(home.id);
  const { data: stored = null, isPending } = useQuery({ queryKey: key, queryFn: () => homeApi.layout(home.id).then(tidy), staleTime: 60_000 });
  const saved = useMemo(() => stillTheirs(home, stored), [home, stored]);
  const autos = useAutomations(home);
  // The layout being customised; ``null`` when the page is just being used.
  const [draft, setDraft] = useState<Widget[] | null>(null);
  const from = useRef<Widget[]>([]);
  const [adding, setAdding] = useState(false);
  const [changing, setChanging] = useState<Widget | null>(null);
  const [card, setCard] = useState<Card | null>(null);
  const [lifted, setLifted] = useState<{ id: string; w: number; h: number } | null>(null);
  const wait = useRef(0);
  const grid = useRef<HTMLDivElement>(null);
  const custom = draft !== null;
  const start = useMemo(() => startingLayout(home), [home]);
  const widgets = draft ?? saved ?? start;
  useSettle(grid, custom ? widgets : null);
  const [columns, board] = useColumns();
  useBottomBarInset(80, custom);
  useEffect(() => onEditing(custom), [custom]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useMutation({
    mutationFn: (now: Widget[]) => homeApi.saveLayout(home.id, now),
    onSuccess: (_r, now) => {
      qc.setQueryData(key, now);
      setDraft(null);
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't save your page. Try again.")),
  });
  const reset = useMutation({
    mutationFn: () => homeApi.resetLayout(home.id),
    onSuccess: () => {
      const was = saved;
      qc.setQueryData(key, null);
      setDraft(null);
      toast.success("Your page is as it came", was ? { action: { label: "Undo", onClick: () => patch.mutate(was) } } : undefined);
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't reset your page. Try again.")),
  });
  // A gone widget taken off while the page is being used: saved quietly.
  const patch = useMutation({
    mutationFn: (now: Widget[]) => homeApi.saveLayout(home.id, now),
    onMutate: (now) => qc.setQueryData(key, now),
    onError: () => void qc.invalidateQueries({ queryKey: key }),
  });

  // The header's button starts it (once the saved page is known), and ends it.
  const asked = useRef(customise);
  useEffect(() => {
    if (customise === asked.current || isPending) return;
    asked.current = customise;
    if (draft) done();
    else if (home.entities.length > 0) {
      from.current = saved ?? start;
      setDraft(from.current);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customise, isPending]);
  const done = () => {
    if (!draft) return;
    // Nothing moved: leave the page as it comes (so it keeps following the home).
    if (same(draft, from.current)) setDraft(null);
    else save.mutate(draft);
  };
  const change = (f: (d: Widget[]) => Widget[]) => setDraft((d) => d && f(d));
  const takeOff = (w: Widget) => {
    const was = widgets;
    change((d) => without(d, w.id));
    toast.info(`${nameOf(home, w)} taken off`, { action: { label: "Undo", onClick: () => setDraft((d) => d && was) } });
  };

  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 6 } }), useSensor(TouchSensor, { activationConstraint: { delay: 190, tolerance: 8 } }));
  const over = (ev: DragOverEvent) => {
    const [a, b] = [String(ev.active.id), ev.over ? String(ev.over.id) : ""];
    if (!b || a === b || performance.now() < wait.current) return;
    // A tall one is only passed once the finger is well into it, or it would jump back and forth.
    const r = ev.over!.rect;
    const y = ev.active.rect.current.translated ? ev.active.rect.current.translated.top + ev.active.rect.current.translated.height / 2 : 0;
    const down = widgets.findIndex((w) => w.id === b) > widgets.findIndex((w) => w.id === a);
    if (r.height > 260 && (down ? y < r.top + 60 : y > r.bottom - 60)) return;
    wait.current = performance.now() + 260;
    navigator.vibrate?.(6);
    change((d) => move(d, a, b));
  };

  const rooms = useMemo(() => roomsOf(home), [home]);
  const rest = useMemo(() => restRooms(home, widgets), [home, widgets]);
  const scenes = useMemo(() => scenesIn(home), [home]);

  /** What a widget draws, or ``null`` for nothing at all (so it takes no room on the page). */
  const draw = (w: Widget): ReactNode => {
    const size = sizeOf(home, w);
    if (gone(home, w)) return <GoneWidget name={nameOf(home, w)} what={w.type === "room" ? "room" : w.type === "device" ? "device" : "devices"} onRemove={custom || saved === null ? undefined : () => patch.mutate(without(saved, w.id))} />;
    if (home.entities.length === 0) return null;
    switch (w.type) {
      case "rest":
        return rest.length > 0 ? <RoomsWidget home={home} rooms={rest} /> : null;
      case "room": {
        const r = rooms.find((x) => x.id === (w.area ?? ""));
        // A room with nothing in it (yet, or any more) shows nothing.
        if (!r) return null;
        return size === "l" ? <RoomFull home={home} {...r} /> : <RoomCard {...cardOf(home, r.id, r.name, r.list, size === "m")} />;
      }
      case "device": {
        const e = find(home, w.key);
        return e ? <DeviceWidget home={home} e={e} size={size} /> : null;
      }
      case "scenes": {
        const list = w.items?.length ? itemsOf(home, w) : scenes;
        return list.length > 0 ? <ScenesWidget widget={{ ...w, size }} list={list} onAll={() => onSheet("scenes")} /> : null;
      }
      case "group":
        return <GroupWidget home={home} widget={w} />;
      case "music":
        return <MusicWidget home={home} widget={w} size={size} />;
      case "lights":
        return <LightsWidget home={home} onOpen={() => onSheet("lights")} />;
      default:
        return autos.list.length > 0 || autos.canEdit ? <AutomationsWidget it={autos} onOpen={() => onSettings("automations")} /> : null;
    }
  };
  /** Tapped while customising: what this one shows. ``at``: which room, in a widget that has several. */
  const ask = (w: Widget, at?: string) => {
    if (gone(home, w)) return;
    if (w.type === "room" && w.area) setCard({ room: w.area });
    else if (w.type === "rest") setCard(at ? { room: at } : { rooms: rest.filter((r) => r.id).map((r) => r.id) });
    else if (w.type === "lights") setCard({ top: true });
    else if (w.type === "device" || w.type === "music") setCard({ own: w });
    else if (w.type === "group" || (w.type === "scenes" && w.items?.length)) { setChanging(w); setAdding(true); }
  };
  const cell = (w: Widget) => (isFull(home, w) ? cn("full", w.type !== "scenes" && "tall") : gone(home, w) ? "m" : sizeOf(home, w));

  // Not the page as it comes and then the person's own a moment later: wait for theirs.
  if (isPending) {
    return <div className="hm-tiles pt-2" aria-hidden>{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-[118px] !rounded-[20px]" />)}</div>;
  }
  if (!custom) {
    const cells = widgets.map((w) => ({ w, body: draw(w) })).filter((c) => c.body !== null);
    const spans = spansOf(cells.map(({ w }) => (isFull(home, w) ? "full" : gone(home, w) ? "m" : sizeOf(home, w))), columns);
    return (
      <>
        {head}
        {cells.length > 0 && <div ref={board} className="hm-board" data-testid="home-board">{cells.map(({ w, body }, i) => <div key={w.id} className={cn("hm-w", cell(w))} style={spans[i] > 2 && !isFull(home, w) ? { gridColumn: `span ${spans[i]}` } : undefined} data-widget={w.type} data-size={w.size}><div className="in">{body}</div></div>)}</div>}
        {saved !== null && cells.length === 0 && home.entities.length > 0 && <p className="hm-muted">Your page has nothing on it. Customise it to add something, or put it back as it came.</p>}
      </>
    );
  }
  const up = lifted ? widgets.find((w) => w.id === lifted.id) : undefined;
  const top = showsOf(home);
  const inside = insideTemp(home);
  return (
    <Customising.Provider value>
      <section className="hm-how" aria-label="Customise this page">
        <div className="hm-grow">
          <h2>Make it yours</h2>
          <p className="hm-sub">{window.matchMedia("(pointer: coarse)").matches ? "Hold and drag" : "Drag"} to move, pull a corner to resize, tap to choose what it shows. Only you see this layout.</p>
        </div>
        {saved !== null && <button type="button" className="hm-link !mr-0" disabled={reset.isPending} onClick={() => reset.mutate()}>Put it back as it came</button>}
      </section>
      <div className="hm-list hm-topcard">
        <button type="button" className="hm-li" onClick={() => setCard({ top: true })}>
          <span className="hm-ic"><House width={18} height={18} aria-hidden /></span>
          <span className="hm-grow"><span className="nm">The top of the page</span><span className={top.several.includes("temp") ? "st !font-medium !text-[var(--text)]" : "st"}>{top.several.includes("temp") ? "Choose a sensor" : [inside && !inside.silent ? inside.says : "", "lights, doors and what it warns about"].filter(Boolean).join(", ")}</span></span>
          <ChevronRight className="h-[18px] w-[18px] shrink-0 text-[var(--text-muted)]" aria-hidden />
        </button>
      </div>
      <DndContext
        sensors={sensors}
        collisionDetection={pointerWithin}
        measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
        onDragStart={(ev) => {
          const el = grid.current?.querySelector(`[data-id="${ev.active.id}"]`);
          const r = el?.getBoundingClientRect();
          setLifted({ id: String(ev.active.id), w: r?.width ?? 0, h: r?.height ?? 0 });
        }}
        onDragOver={over}
        onDragMove={over}
        onDragEnd={() => setLifted(null)}
        onDragCancel={() => setLifted(null)}
      >
        <div ref={grid} className="hm-board hm-editing" role="list" aria-label="Your widgets" data-testid="home-board">
          {widgets.map((w) => (
            <Frame
              key={w.id}
              w={w}
              name={nameOf(home, w)}
              size={sizeOf(home, w)}
              sizes={sizesIn(home, w)}
              className={cell(w)}
              onMove={(dir) => change((d) => nudge(d, w.id, dir))}
              onSize={(to) => change((d) => (typeof to === "string" && to !== "next" ? changed(d, w.id, { size: to }) : resized(home, d, w.id, to as 1 | -1 | "next")))}
              onOff={() => takeOff(w)}
              onTap={(at) => ask(w, at)}
              onChange={(w.type === "group" || (w.type === "scenes" && w.items?.length)) && !gone(home, w) ? () => { setChanging(w); setAdding(true); } : undefined}
            >
              {draw(w) ?? <div className="hm-tile"><div className="hm-tx"><b>{nameOf(home, w)}</b><span>Nothing to show right now</span></div></div>}
            </Frame>
          ))}
        </div>
        {widgets.length === 0 && <p className="hm-muted">Nothing on your page yet. Add something.</p>}
        {createPortal(
          <DragOverlay dropAnimation={null} zIndex={60}>
            {up && lifted && <div className="hm hm-editing" style={{ width: lifted.w, height: lifted.h }}><div className={cn("hm-w hm-ghost !h-full", isFull(home, up) && "full")}><div className="in">{draw(up)}</div></div></div>}
          </DragOverlay>,
          document.body,
        )}
      </DndContext>
      <div className="hm-bar" role="toolbar" aria-label="Customise this page">
        <button type="button" className="hm-btn" onClick={() => setDraft(null)}>Cancel</button>
        <button type="button" className="hm-btn" disabled={widgets.length >= MAX_WIDGETS} onClick={() => { setChanging(null); setAdding(true); }}><Plus className="h-[18px] w-[18px]" aria-hidden />Add</button>
        <button type="button" className="hm-btn go" disabled={save.isPending} onClick={done}>{save.isPending ? "Saving…" : "Done"}</button>
      </div>
      <AddWidgetSheet
        open={adding}
        home={home}
        widgets={widgets}
        editing={changing}
        draw={draw}
        onClose={() => setAdding(false)}
        onAdd={(w) => change((d) => added(d, w))}
        onTakeOff={(id) => change((d) => without(d, id))}
        onChange={(id, to) => change((d) => changed(d, id, to))}
      />
      <CardShows home={home} card={card} onClose={() => setCard(null)} onOwn={(id, key) => change((d) => d.map((w) => (w.id === id ? { ...w, key, title: find(home, key)?.name } : w)))} />
    </Customising.Provider>
  );
}

/** How many columns the page has room for right now (``home.css`` decides). */
function useColumns() {
  const [n, setN] = useState(0);
  const seen = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLElement | null) => {
    seen.current?.disconnect();
    if (!el) return;
    const count = () => setN(getComputedStyle(el).gridTemplateColumns.split(" ").length);
    count();
    seen.current = new ResizeObserver(count);
    seen.current.observe(el);
  }, []);
  return [n, ref] as const;
}

/** One widget while the page is being customised. The whole of it is the handle. */
function Frame({ w, name, size, sizes, className, onMove, onSize, onOff, onTap, onChange, children }: { w: Widget; name: string; size: WidgetSize; sizes: WidgetSize[]; className: string; onMove: (dir: 1 | -1) => void; onSize: (to: WidgetSize | 1 | -1 | "next") => void; onOff: () => void; /** What it shows; ``at``: the room under the finger. */ onTap: (at?: string) => void; onChange?: () => void; children: ReactNode }) {
  const drag = useDraggable({ id: w.id });
  const drop = useDroppable({ id: w.id });
  const box = useRef<HTMLDivElement | null>(null);
  const pull = useRef<{ id: number; x: number; y: number; w: number; h: number; went: boolean } | null>(null);
  const stop = { onMouseDown: (e: { stopPropagation: () => void }) => e.stopPropagation(), onTouchStart: (e: { stopPropagation: () => void }) => e.stopPropagation() };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "ArrowLeft" || e.key === "ArrowUp") onMove(-1);
    else if (e.key === "ArrowRight" || e.key === "ArrowDown") onMove(1);
    else if (e.key === "+" || e.key === "=") onSize(1);
    else if (e.key === "-") onSize(-1);
    else if (e.key === "Enter" || e.key === " ") return e.preventDefault(), onTap();
    else if (e.key === "Delete" || e.key === "Backspace") onOff();
    else return;
    e.preventDefault();
    // It keeps the keyboard wherever it went.
    const el = e.currentTarget as HTMLElement;
    window.setTimeout(() => el.isConnected && el.focus({ preventScroll: false }), 0);
  };
  const pulled = (e: PointerEvent) => {
    const p = pull.current;
    if (!p || p.id !== e.pointerId || !box.current) return;
    const [dx, dy] = [e.clientX - p.x, e.clientY - p.y];
    p.went ||= Math.hypot(dx, dy) > 6;
    const board = box.current.parentElement!;
    const columns = getComputedStyle(board).gridTemplateColumns.split(" ").length;
    const cell = board.clientWidth / columns;
    const [across, tall] = [(p.w + dx) / cell, (p.h + dy) / 130];
    const best = sizes
      .map((z) => {
        // A room or a row of scenes is the whole page wide at its largest.
        const full = z === "l" && (w.type === "room" || w.type === "scenes");
        return [z, Math.abs((z === "s" ? 1 : full ? columns : 2) - across) + Math.abs((z === "l" && !full ? 2 : 1) - tall) * (full ? 0.2 : 1)] as const;
      })
      .sort((a, b) => a[1] - b[1])[0][0];
    if (best !== size) {
      navigator.vibrate?.(6);
      onSize(best);
    }
  };
  return (
    <div
      ref={(el) => {
        box.current = el;
        drag.setNodeRef(el);
        drop.setNodeRef(el);
      }}
      {...drag.listeners}
      role="listitem"
      tabIndex={0}
      aria-label={`${name}, ${isWhole(className) ? "whole width" : SIZE_WORDS[size]}. Enter says what it shows. Arrow keys move it, plus and minus resize it, Delete takes it off.`}
      data-id={w.id}
      data-widget={w.type}
      data-size={size}
      className={cn("hm-w", className, drag.isDragging && "lift")}
      onKeyDown={onKeyDown}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("button")) return;
        // (What's inside is out of reach while customising, so it's found by where it is.)
        const room = [...(box.current?.querySelectorAll<HTMLElement>("[data-room]") ?? [])].find((el) => {
          const r = el.getBoundingClientRect();
          return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
        });
        onTap(room?.dataset.room);
      }}
    >
      <div className="in" {...{ inert: "" }}>{children}</div>
      <button type="button" className="hm-x" aria-label={`Take off ${name}`} {...stop} onClick={onOff}><i><Minus className="h-4 w-4" aria-hidden /></i></button>
      {onChange && <button type="button" className="hm-x hm-pen" aria-label={`Change what's in ${name}`} {...stop} onClick={onChange}><i><Pencil className="h-3.5 w-3.5" aria-hidden /></i></button>}
      {sizes.length > 1 && (
        <button
          type="button"
          className="hm-rz"
          aria-label={`Resize ${name}`}
          {...stop}
          onPointerDown={(e) => {
            const r = box.current!.getBoundingClientRect();
            pull.current = { id: e.pointerId, x: e.clientX, y: e.clientY, w: r.width, h: r.height, went: false };
            e.currentTarget.setPointerCapture?.(e.pointerId);
          }}
          onPointerMove={pulled}
          onPointerUp={() => window.setTimeout(() => (pull.current = null), 0)}
          onPointerCancel={() => (pull.current = null)}
          onClick={() => !pull.current?.went && onSize("next")}
        />
      )}
    </div>
  );
}
const isWhole = (cls: string) => cls.startsWith("full");
