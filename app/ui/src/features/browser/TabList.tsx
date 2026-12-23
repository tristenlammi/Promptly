import { ChevronDown, Columns2, Copy, FolderPlus, House, KeyRound, Moon, PanelLeft, PanelRight, Pin, PinOff, Plus, Undo2, Ungroup, Volume2, VolumeX, X } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ContextMenu, Spinner, type MenuEntry } from "@/components/ui";
import { cn } from "@/lib/cn";
import type { PpWebGroup, PpWebState, PpWebTab } from "@/lib/shell";
import { grab, useDrag } from "./drag";
import { Fav } from "./Fav";
import { setLook, shown, useWebStore, web } from "./store";

const COLOURS = ["Clay", "Ochre", "Moss", "Teal", "Blue", "Plum"];

/** The tabs: pinned ones as tiles, then the others from top to bottom, some of them in groups. */
export function TabList({ state, head }: { state: PpWebState; head?: ReactNode }) {
  const { rail, side } = useWebStore((s) => s.look);
  const drag = useDrag();
  const list = useRef<HTMLDivElement>(null);
  useGlide(list, state);
  const pins = state.tabs.filter((t) => t.pinned);
  const rest = state.tabs.filter((t) => !t.pinned);

  // A group's tabs lie together; a split's are one line, where its first tab is.
  const lines: ReactNode[] = [];
  const done = new Set<number>();
  const line = (t: PpWebTab): ReactNode => {
    if (done.has(t.id)) return null;
    const split = state.splits.find((s) => s.tabs.includes(t.id));
    const cells = split?.tabs.map((id) => rest.find((x) => x.id === id && x.group === t.group)).filter((x) => x !== undefined) ?? [t];
    cells.forEach((c) => done.add(c.id));
    return cells.length > 1 && !rail ? (
      <div key={`s${cells[0]!.id}`} className={cn("pair", cells.some((c) => c.id === state.active) && "on")}>
        {cells.map((c) => (
          <Row key={c.id} tab={c} state={state} cell />
        ))}
      </div>
    ) : (
      cells.map((c) => <Row key={c.id} tab={c} state={state} />)
    );
  };
  for (const t of rest) {
    if (done.has(t.id)) continue;
    const group = state.groups.find((g) => g.id === t.group);
    if (!group) {
      lines.push(line(t));
      continue;
    }
    const own = rest.filter((x) => x.group === group.id);
    lines.push(
      <div key={`g${group.id}`} style={{ "--group": `var(--tile-${group.colour})` } as React.CSSProperties}>
        <GroupHead group={group} tabs={own} />
        {group.open ? (
          <div className="in" data-of={group.id}>
            {own.map(line)}
          </div>
        ) : null}
      </div>,
    );
    own.forEach((x) => done.add(x.id));
  }

  const target = drag.id === null ? null : drag.target;
  return (
    <aside aria-label="Tabs" className={cn("tabs", rail && "rail", drag.id !== null && "dragging")}>
      {rail ? null : head}
      {pins.length || target ? (
        <div className={cn("pins", target?.kind === "pin" && "aim", !pins.length && "empty")} data-pins>
          {pins.map((t) => (
            <PinTile key={t.id} tab={t} state={state} />
          ))}
          {!pins.length && !rail ? <span>Drop here to pin</span> : null}
        </div>
      ) : null}
      <div className="tl" ref={list}>
        {lines}
        <button type="button" className="new" title="New tab (Ctrl+T)" onClick={() => void web("new")}>
          <Plus className="i" />
          <span>New tab</span>
        </button>
      </div>
      <div className="foot">
        <button type="button" className={cn("ib", state.panel === "vault" && "on")} disabled={!state.extension} aria-pressed={state.panel === "vault"} title={state.extension ? "Passwords and bookmarks" : "Passwords did not load"} aria-label="Passwords and bookmarks" onClick={() => void web("panel", { text: "vault" })}>
          <KeyRound className="i" />
        </button>
        <span className="sp" />
        {state.closed && !rail ? (
          <button type="button" className="ib" title="Open the last closed tab again (Ctrl+Shift+T)" aria-label="Open the last closed tab again" onClick={() => void web("reopen")}>
            <Undo2 className="i" />
          </button>
        ) : null}
        <button type="button" className="ib" title={rail ? "Show the names" : "Icons only"} aria-label={rail ? "Show the names" : "Icons only"} onClick={() => setLook({ rail: !rail })}>
          {side === "left" ? <PanelLeft className="i" /> : <PanelRight className="i" />}
        </button>
      </div>
      {target?.kind === "list" ? <i aria-hidden className={cn("line", target.group !== null && "inner")} style={{ top: target.y }} /> : null}
    </aside>
  );
}

/** What can be done with a tab. The same from its line and its tile. */
function useTabMenu(tab: PpWebTab, state: PpWebState): MenuEntry[] {
  const now = shown(state).tabs;
  const split = state.splits.some((s) => s.tabs.includes(tab.id));
  const seen = now.some((t) => t.id === tab.id);
  const name = (g: PpWebGroup) => g.name || state.tabs.find((t) => t.group === g.id)?.title || "Group";
  return [
    { label: tab.pinned ? "Unpin" : "Pin", icon: tab.pinned ? <PinOff /> : <Pin />, disabled: !tab.url, onSelect: () => void web("pin", { id: tab.id, on: !tab.pinned }) },
    ...(tab.pinned ? [{ label: "Back to where it was pinned", icon: <House />, onSelect: () => void web("home", { id: tab.id }) }] : []),
    split
      ? { label: "Take out of the split", icon: <Columns2 />, onSelect: () => void web("unsplit", { id: tab.id }) }
      : { label: "Show beside this page", icon: <Columns2 />, disabled: seen || now.length > 2, onSelect: () => void web("split", { id: tab.id, at: now.length }) },
    {
      label: "Group",
      icon: <FolderPlus />,
      items: [
        { label: "New group", icon: <Plus />, onSelect: () => void web("group", { id: tab.id }) },
        ...state.groups.filter((g) => g.id !== tab.group).map((g) => ({ label: name(g), icon: <i className="swatch" style={{ background: `var(--tile-${g.colour})` }} />, onSelect: () => void web("group", { id: tab.id, group: g.id }) })),
        ...(tab.group !== null ? [{ label: "Take out of the group", icon: <Ungroup />, onSelect: () => void web("place", { id: tab.id, group: null }) }] : []),
      ],
    },
    {},
    { label: tab.muted ? "Turn the sound on" : "Turn the sound off", icon: tab.muted ? <Volume2 /> : <VolumeX />, onSelect: () => void web("mute", { id: tab.id, on: !tab.muted }) },
    { label: "Open again beside it", icon: <Copy />, disabled: !tab.url, onSelect: () => void web("new", { text: tab.url }) },
    ...(tab.pinned ? [] : [{ label: "Put to sleep", icon: <Moon />, disabled: seen || tab.asleep || !tab.url, onSelect: () => void web("sleep", { id: tab.id }) }]),
    {},
    { label: "Close", icon: <X />, chord: tab.id === state.active ? "mod+w" : undefined, onSelect: () => void web("close", { id: tab.id }) },
    { label: "Close the others", onSelect: () => void web("close-others", { id: tab.id }) },
  ];
}

function Row({ tab, state, cell = false }: { tab: PpWebTab; state: PpWebState; cell?: boolean }) {
  const menu = useTabMenu(tab, state);
  const held = useDrag((s) => s.id === tab.id);
  const on = tab.id === state.active;
  const name = tab.title || tab.url || "New tab";
  return (
    <ContextMenu items={menu}>
      <div data-tab={tab.id} data-in={tab.group ?? undefined} className={cn("t", on && "on", cell && "cell", held && "held", tab.asleep && "asleep")} onAuxClick={(e) => e.button === 1 && void web("close", { id: tab.id })} onPointerDown={(e) => grab(e, tab.id)}>
        <button type="button" title={tab.asleep ? `${name}\nAsleep, to save memory` : name} aria-current={on ? "page" : undefined} onClick={() => void web("select", { id: tab.id })}>
          {tab.loading ? <Spinner size="sm" label="Loading" /> : <Fav url={tab.url} />}
          <span className="n">{name}</span>
        </button>
        <Sound tab={tab} />
        <button type="button" className="x" aria-label={`Close ${name}`} title="Close" onPointerDown={(e) => e.stopPropagation()} onClick={() => void web("close", { id: tab.id })}>
          <X className="i" />
        </button>
      </div>
    </ContextMenu>
  );
}

function Sound({ tab }: { tab: PpWebTab }) {
  if (!tab.sound && !tab.muted) return null;
  const label = tab.muted ? "Turn the sound on" : "Turn the sound off";
  return (
    <button type="button" className="snd" title={label} aria-label={label} onPointerDown={(e) => e.stopPropagation()} onClick={() => void web("mute", { id: tab.id, on: !tab.muted })}>
      {tab.muted ? <VolumeX className="i" /> : <Volume2 className="i" />}
    </button>
  );
}

function PinTile({ tab, state }: { tab: PpWebTab; state: PpWebState }) {
  const menu = useTabMenu(tab, state);
  const held = useDrag((s) => s.id === tab.id);
  const near = shown(state).tabs.some((t) => t.id === tab.id);
  return (
    <ContextMenu items={menu}>
      <button
        type="button"
        data-pin={tab.id}
        className={cn("pin", tab.id === state.active && "on", near && "near", held && "held")}
        title={`${tab.title}\nPinned: stays on this site`}
        aria-label={tab.title}
        aria-current={tab.id === state.active ? "page" : undefined}
        onPointerDown={(e) => grab(e, tab.id)}
        onClick={() => void web("select", { id: tab.id })}
        onDoubleClick={() => void web("home", { id: tab.id })}
      >
        {tab.loading ? <Spinner size="sm" label="Loading" /> : <Fav url={tab.url} size={18} />}
        {tab.sound && !tab.muted ? <Volume2 className="i mini" /> : null}
      </button>
    </ContextMenu>
  );
}

function GroupHead({ group, tabs }: { group: PpWebGroup; tabs: PpWebTab[] }) {
  // A new group has no name yet, and asks for one.
  const [naming, setNaming] = useState(group.name === "" && tabs.length === 1);
  const set = (args: Parameters<typeof web>[1]) => void web("group-set", { group: group.id, ...args });
  const name = group.name || tabs[0]?.title || "Group";
  const items: MenuEntry[] = [
    { label: "Rename", onSelect: () => setTimeout(() => setNaming(true), 60) },
    { label: "Colour", items: COLOURS.map((c, i) => ({ label: c, icon: <i className="swatch" style={{ background: `var(--tile-${i + 1})` }} />, onSelect: () => set({ colour: i + 1 }) })) },
    {},
    { label: "Take the group apart", icon: <Ungroup />, onSelect: () => void web("ungroup", { group: group.id }) },
    { label: "Close all its tabs", icon: <X />, onSelect: () => void web("group-close", { group: group.id }) },
  ];
  if (naming)
    return (
      <form
        className="grp"
        onSubmit={(e) => {
          e.preventDefault();
          (document.activeElement as HTMLElement | null)?.blur();
        }}
      >
        <i />
        <input
          autoFocus
          aria-label="Name of the group"
          placeholder="Name this group"
          maxLength={40}
          defaultValue={group.name}
          onBlur={(e) => {
            set({ text: e.target.value });
            setNaming(false);
          }}
          onKeyDown={(e) => e.key === "Escape" && setNaming(false)}
        />
      </form>
    );
  return (
    <ContextMenu items={items}>
      <button type="button" data-group={group.id} className={cn("grp", !group.open && "shut")} title={name} aria-expanded={group.open} onClick={() => set({ on: !group.open })} onDoubleClick={() => setNaming(true)}>
        <i />
        <span>{name}</span>
        {group.open ? null : <em>{tabs.length}</em>}
        <ChevronDown className="i" />
      </button>
    </ContextMenu>
  );
}

/** Tabs glide to where they go when the order changes. */
function useGlide(list: React.RefObject<HTMLElement | null>, state: PpWebState) {
  const had = useRef(new Map<string, number>());
  const order = state.tabs.map((t) => `${t.id}.${t.group ?? ""}${t.pinned ? "p" : ""}`).join() + state.groups.map((g) => g.open).join();
  useLayoutEffect(() => {
    const now = new Map<string, number>();
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    for (const e of list.current?.querySelectorAll<HTMLElement>("[data-tab]") ?? []) {
      const id = e.dataset.tab!;
      const top = e.offsetTop;
      now.set(id, top);
      const was = had.current.get(id);
      if (was !== undefined && was !== top && !still) e.animate?.([{ transform: `translateY(${was - top}px)` }, { transform: "none" }], { duration: 200, easing: "cubic-bezier(.2,.8,.2,1)" });
    }
    had.current = now;
  }, [list, order]);
}
