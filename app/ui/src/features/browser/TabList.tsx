import { ChevronDown, Columns2, Columns3, Copy, FolderPlus, House, KeyRound, Laptop, Moon, PanelLeft, PanelRight, Pin, PinOff, Plug, Plus, Rows2, Search, Sparkles, Undo2, Ungroup, Unplug, Volume2, VolumeX, WandSparkles, X } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ContextMenu, Spinner, type MenuEntry } from "@/components/ui";
import { cn } from "@/lib/cn";
import type { PpWebGroup, PpWebState, PpWebTab } from "@/lib/shell";
import { ProjectTile } from "@/features/sidebar/ProjectTile";
import { useProject, useProjects, useThreadSummary } from "@/stores";
import { useProjectsOn } from "@/features/promptly/store";
import { keyText } from "@/lib/keys/chords";
import { tie } from "./chat/chats";
import { inStepHere, sendEntry, useSync } from "./devices";
import { grab, grabGroup, lineInHand, useDrag, useNaming } from "./drag";
import { Fav } from "./Fav";
import { askAddress } from "./keys";
import { Playing } from "./Playing";
import { ProfileButton } from "./Profiles";
import { setLook, shown, tidyUp, untidy, useWebStore, web } from "./store";
import { handle } from "./TopBar";

const COLOURS = ["Clay", "Ochre", "Moss", "Teal", "Blue", "Plum"];

/** The tabs: pinned ones as tiles, then the others from top to bottom, some of them in groups. */
export function TabList({ state, head }: { state: PpWebState; head?: ReactNode }) {
  const { rail, side, layout } = useWebStore((s) => s.look);
  // With the tabs over the whole height the button stands at their top, where there is room for it.
  const topped = layout === "tall" && !(rail && side === "right") && !state.private;
  const inStep = useSync((s) => s.now?.tabs) && inStepHere(state);
  const drag = useDrag();
  const list = useRef<HTMLDivElement>(null);
  const tiles = useRef<HTMLDivElement>(null);
  const pins = state.tabs.filter((t) => t.pinned);
  const inHand = lineInHand(drag);
  const held = inHand !== null || drag.id !== null;
  const target = held ? drag.target : null;
  // Where the tile that is in hand would lie. Over nothing in particular, where it was.
  const others = pins.filter((t) => t.id !== drag.id);
  const before = target?.kind === "pin" ? others.findIndex((t) => t.id === target.before) : -1;
  const hole = target?.kind === "pin" ? (before < 0 ? others.length : before) : pins.findIndex((t) => t.id === drag.id);
  const order = state.tabs.map((t) => `${t.id}.${t.group ?? ""}${t.pinned ? "p" : ""}`).join() + state.groups.map((g) => g.open).join();
  // The gaps have made their way already; only a group folds up to be moved, and opens again.
  useGlide(list, "[data-line], .new", `${order} ${drag.group}`, held && drag.group === null);
  useGlide(tiles, ".pin", `${others.map((t) => t.id).join()} ${hole}`, false);
  const rest = state.tabs.filter((t) => !t.pinned);

  // A group's tabs lie together; a split's are one line, where its first tab is.
  const lines: Line[] = [];
  const done = new Set<number>();
  const line = (t: PpWebTab): Line[] => {
    if (done.has(t.id)) return [];
    // A pinned page keeps its tile, and stands in the line of its split as well.
    const split = state.splits.find((s) => s.tabs.includes(t.id));
    const cells = split?.tabs.map((id) => state.tabs.find((x) => x.id === id)).filter((x) => x !== undefined) ?? [t];
    cells.forEach((c) => done.add(c.id));
    if (cells.length < 2) return [{ key: `t${t.id}`, node: <Row tab={t} state={state} /> }];
    return [{ key: `s${cells[0]!.id}`, node: <SplitRow tabs={cells} state={state} /> }];
  };
  for (const t of rest) {
    if (done.has(t.id)) continue;
    const group = state.groups.find((g) => g.id === t.group);
    if (!group) {
      lines.push(...line(t));
      continue;
    }
    const own = rest.filter((x) => x.group === group.id);
    lines.push({
      key: `g${group.id}`,
      node: (
        <div data-line={`g${group.id}`} data-first={own[0]?.id} style={{ "--group": `var(--tile-${group.colour})` } as React.CSSProperties}>
          <GroupHead group={group} tabs={own} />
          {group.open && drag.group !== group.id ? (
            <div className="in">
              <Lane of={group.id} lines={own.flatMap(line)} />
            </div>
          ) : null}
        </div>
      ),
    });
    own.forEach((x) => done.add(x.id));
  }

  // One that is made of pinned tabs only has no line yet.
  for (const s of state.splits) {
    const first = s.tabs.every((id) => !done.has(id)) && pins.find((t) => t.id === s.tabs[0]);
    if (first) lines.unshift(...line(first));
  }

  return (
    <aside aria-label="Tabs" data-handle {...handle} className={cn("tabs", rail && "rail", held && "dragging")}>
      {rail && head ? <Narrow /> : head}
      {pins.length || target?.kind === "pin" ? (
        <div className={cn("pins", target?.kind === "pin" && "aim", !pins.length && "empty")} ref={tiles} data-pins data-handle>
          {others.slice(0, hole < 0 ? undefined : hole).map((t) => (
            <PinTile key={t.id} tab={t} state={state} />
          ))}
          {hole >= 0 && pins.length ? <i key="hole" className="hole" aria-hidden /> : null}
          {(hole < 0 ? [] : others.slice(hole)).map((t) => (
            <PinTile key={t.id} tab={t} state={state} />
          ))}
          {!pins.length && !rail ? <span>Drop here to pin</span> : null}
        </div>
      ) : null}
      <div className="tl" ref={list} data-handle>
        <Lane lines={lines}>
          <button type="button" className="new" title={`New tab (${keyText("mod+t")})`} onClick={() => void web("new")}>
            <Plus className="i" />
            <span>New tab</span>
          </button>
        </Lane>
      </div>
      <Playing state={state} rail={rail} />
      <div className="foot" data-handle>
        <ProfileButton state={state} rail={rail} />
        {state.private ? null : (
          <button type="button" className={cn("ib", state.panel === "vault" && "on")} disabled={!state.extension} aria-pressed={state.panel === "vault"} title={state.extension ? "Passwords and bookmarks" : "Passwords did not load"} aria-label="Passwords and bookmarks" onClick={() => void web("panel", { text: "vault" })}>
            <KeyRound className="i" />
          </button>
        )}
        {inStep ? (
          <button type="button" className="ib" title="Open on your other computers" aria-label="Open on your other computers" onClick={() => useSync.setState({ elsewhere: true })}>
            <Laptop className="i" />
          </button>
        ) : null}
        <span className="sp" data-handle />
        {untidy(state) && !rail ? (
          <button type="button" className="ib" title="Tidy up: close what is open twice and group the rest by site" aria-label="Tidy up the tabs" onClick={() => void tidyUp()}>
            <WandSparkles className="i" />
          </button>
        ) : null}
        {state.closed && !rail ? (
          <button type="button" className="ib" title={`Open the last closed tab again (${keyText("mod+shift+t")})`} aria-label="Open the last closed tab again" onClick={() => void web("reopen")}>
            <Undo2 className="i" />
          </button>
        ) : null}
        {topped ? null : <RailButton />}
      </div>
    </aside>
  );
}

/** Makes the tabs icons only, and back. */
export function RailButton() {
  const { rail, side } = useWebStore((s) => s.look);
  return (
    <button type="button" className="ib" title={rail ? "Show the names" : "Icons only"} aria-label={rail ? "Show the names" : "Icons only"} onClick={() => setLook({ rail: !rail })}>
      {side === "left" ? <PanelLeft className="i" /> : <PanelRight className="i" />}
    </button>
  );
}

interface Line {
  /** As in `tabaim.ts`. */
  key: string;
  node: ReactNode;
}

/** The lines of the list, or of one group, which make room for what is held between them. */
function Lane({ of = null, lines, children }: { of?: number | null; lines: Line[]; children?: ReactNode }) {
  const drag = useDrag();
  const held = lineInHand(drag);
  const { target } = drag;
  const gap = target.kind === "list" && target.group === of ? target.at : -1;
  let at = 0;
  const room = (yes: boolean) => (yes ? { paddingTop: drag.size } : undefined);
  return (
    <div data-lane={of ?? ""}>
      {lines.map(({ key, node }) => {
        const gone = key === held;
        const here = !gone && at++ === gap;
        return (
          <div key={key} className={cn("ln", gone && "gone")} style={room(here)}>
            {node}
          </div>
        );
      })}
      <div className="ln" style={room(gap >= at)}>
        {children}
      </div>
    </div>
  );
}

/** Is what is in hand held on top of this line? */
const useJoin = (line: string) => useDrag((s) => s.target.kind === "list" && s.target.into === line);

/** What can be done with a tab. The same from its line and its tile. */
function useTabMenu(tab: PpWebTab, state: PpWebState): MenuEntry[] {
  const now = shown(state).tabs;
  const sync = useSync((s) => s.now);
  const split = state.splits.some((s) => s.tabs.includes(tab.id));
  const seen = now.some((t) => t.id === tab.id);
  // A private window keeps nothing, and a pinned tab is one that is kept.
  const pin: MenuEntry[] = state.private ? [] : [{ label: tab.pinned ? "Unpin" : "Pin", icon: tab.pinned ? <PinOff /> : <Pin />, disabled: !tab.url, onSelect: () => void web("pin", { id: tab.id, on: !tab.pinned }) }];
  const name = (g: PpWebGroup) => g.name || state.tabs.find((t) => t.group === g.id)?.title || "Group";
  return [
    ...(split
      ? [
          { label: "Unsplit", icon: <Rows2 />, onSelect: () => void web("unsplit", { id: tab.id, on: true }) },
          { label: `Take out ${tab.title ? `"${tab.title.length > 22 ? `${tab.title.slice(0, 21)}…` : tab.title}"` : "this page"}`, icon: <Columns2 />, onSelect: () => void web("unsplit", { id: tab.id }) },
          {},
        ]
      : []),
    ...pin,
    ...(tab.pinned ? [{ label: "Back to where it was pinned", icon: <House />, onSelect: () => void web("home", { id: tab.id }) }] : []),
    ...(split ? [] : [{ label: "Show beside this page", icon: <Columns2 />, disabled: seen || now.length > 2 || tab.group !== state.tabs.find((t) => t.id === state.active)?.group, onSelect: () => void web("split", { id: tab.id, at: now.length }) }]),
    {
      label: "Group",
      icon: <FolderPlus />,
      items: [
        { label: "New group", icon: <Plus />, onSelect: () => void web("group", { id: tab.id }) },
        ...state.groups.filter((g) => g.id !== tab.group).map((g) => ({ label: name(g), icon: <i className="swatch" style={{ background: `var(--tile-${g.colour})` }} />, onSelect: () => void web("group", { id: tab.id, group: g.id }) })),
        ...(tab.group !== null ? [{ label: "Take out of the group", icon: <Ungroup />, onSelect: () => void web("place", { id: tab.id, group: null, on: split }) }] : []),
      ],
    },
    ...sendEntry(sync, { tabs: [tab] }),
    {},
    { label: tab.muted ? "Turn the sound on" : "Turn the sound off", icon: tab.muted ? <Volume2 /> : <VolumeX />, onSelect: () => void web("mute", { id: tab.id, on: !tab.muted }) },
    { label: "Open again beside it", icon: <Copy />, disabled: !tab.url, onSelect: () => void web("new", { text: tab.url }) },
    ...(tab.pinned ? [] : [{ label: "Put to sleep", icon: <Moon />, disabled: seen || tab.asleep || !tab.url, onSelect: () => void web("sleep", { id: tab.id }) }]),
    {},
    { label: tab.pinned ? "Unpin and close" : "Close", icon: <X />, chord: tab.id === state.active ? "mod+w" : undefined, onSelect: () => void web("close", { id: tab.id, on: true }) },
    { label: "Close the others", onSelect: () => void web("close-others", { id: tab.id }) },
  ];
}

/** What is left of the address when there are only icons at the side. */
function Narrow() {
  return (
    <button type="button" className="ib seek" title={`Search or type an address (${keyText("mod+l")})`} aria-label="Search or type an address" onClick={askAddress}>
      <Search className="i" />
    </button>
  );
}

/** Pages side by side are one line of the list. Its handle moves all of them, each name only that page. */
function SplitRow({ tabs, state }: { tabs: PpWebTab[]; state: PpWebState }) {
  const first = tabs[0]!;
  const join = useJoin(`s${first.id}`);
  const free = tabs.find((t) => !t.pinned);
  const sync = useSync((s) => s.now);
  const menu: MenuEntry[] = [
    { label: "Unsplit", icon: <Rows2 />, onSelect: () => void web("unsplit", { id: first.id, on: true }) },
    { label: "Same width for all", icon: <Columns2 />, disabled: !tabs.some((t) => t.id === state.active), onSelect: () => void web("sizes", { sizes: tabs.map(() => 1) }) },
    ...sendEntry(sync, { tabs }, `Send all ${tabs.length} to`),
    {},
    { label: `Close all ${tabs.length}`, icon: <X />, onSelect: () => void tabs.filter((t) => !t.pinned).reduce((p, t) => p.then(() => web("close", { id: t.id })), Promise.resolve<unknown>(null)) },
  ];
  return (
    <div className={cn("pair", tabs.some((t) => t.id === state.active) && "on", join && "join")} data-line={`s${first.id}`} data-first={free?.id} data-joins={tabs.some((t) => t.pinned) ? undefined : ""} role="group" aria-label={`${tabs.length} pages side by side`}>
      <ContextMenu items={menu}>
        <button type="button" className="hold-all" title="Side by side. Drag to move them together, right-click to unsplit" aria-label="Pages side by side" onPointerDown={(e) => grab(e, first.id, true)} onClick={() => void web("select", { id: tabs.find((t) => t.id === state.active)?.id ?? first.id })}>
          {tabs.length > 2 ? <Columns3 className="i" /> : <Columns2 className="i" />}
        </button>
      </ContextMenu>
      {tabs.map((t) => (
        <Row key={t.id} tab={t} state={state} cell />
      ))}
    </div>
  );
}

function Row({ tab, state, cell = false }: { tab: PpWebTab; state: PpWebState; cell?: boolean }) {
  const chat = useThreadSummary(tab.place);
  const working = tab.at_work && (chat?.status === "running" || chat?.status === "needs_you");
  const menu = useTabMenu(tab, state);
  const held = useDrag((s) => cell && s.id === tab.id && !s.whole);
  const join = useJoin(`t${tab.id}`);
  const on = tab.id === state.active;
  const name = tab.title || tab.url || "New tab";
  return (
    <ContextMenu items={menu}>
      <div data-tab={tab.id} {...(cell ? {} : { "data-line": `t${tab.id}`, "data-first": tab.id, "data-joins": "" })} className={cn("t", on && "on", cell && "cell", held && "held", !cell && join && "join", tab.asleep && "asleep")} onAuxClick={(e) => e.button === 1 && void web("close", { id: tab.id })} onPointerDown={(e) => grab(e, tab.id)}>
        <button type="button" title={tab.asleep ? `${name}\nAsleep, to save memory` : name} aria-current={on ? "page" : undefined} onClick={() => void web("select", { id: tab.id })}>
          {tab.loading ? <Spinner size="sm" label="Loading" /> : <Fav url={tab.url} app={tab.app} />}
          <span className="n">{name}</span>
        </button>
        {working ? <Sparkles className="i work" aria-label="Ask is using this tab" /> : null}
        <Sound tab={tab} />
        <button type="button" className="x" aria-label={cell && tab.pinned ? `Take ${name} out of the split` : `Close ${name}`} title={cell && tab.pinned ? "Take out of the split. It stays pinned" : "Close"} onPointerDown={(e) => e.stopPropagation()} onClick={() => void web("close", { id: tab.id })}>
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
  const near = shown(state).tabs.some((t) => t.id === tab.id);
  return (
    <ContextMenu items={menu}>
      <button
        type="button"
        data-pin={tab.id}
        className={cn("pin", tab.id === state.active && "on", near && "near")}
        title={`${tab.title}\nPinned: stays on this site`}
        aria-label={tab.title}
        aria-current={tab.id === state.active ? "page" : undefined}
        onPointerDown={(e) => grab(e, tab.id)}
        onClick={() => void web("select", { id: tab.id })}
        onDoubleClick={() => void web("home", { id: tab.id })}
      >
        {tab.loading ? <Spinner size="sm" label="Loading" /> : <Fav url={tab.url} app={tab.app} size={18} />}
        {tab.sound && !tab.muted ? <Volume2 className="i mini" /> : null}
      </button>
    </ContextMenu>
  );
}

function GroupHead({ group, tabs }: { group: PpWebGroup; tabs: PpWebTab[] }) {
  // A new group has no name yet, and asks for one.
  const [naming, setNaming] = useState(group.name === "" && tabs.length === 1 && !group.chat);
  const asked = useNaming((s) => s.group === group.id);
  const join = useJoin(`g${group.id}`);
  const project = useProject(group.project);
  const chat = useThreadSummary(group.project ? null : group.chat);
  const { projects } = useProjects();
  const on = useProjectsOn() && !window.__PP_PRIVATE__;
  const sync = useSync((s) => s.now);
  const set = (args: Parameters<typeof web>[1]) => void web("group-set", { group: group.id, ...args });
  const called = chat && chat.title !== "New chat" ? chat.title : undefined;
  const name = group.name || called || tabs[0]?.title || "Group";
  const named = () => {
    setNaming(false);
    if (asked) useNaming.setState({ group: null });
  };
  const items: MenuEntry[] = [
    { label: "Rename", onSelect: () => setTimeout(() => setNaming(true), 60) },
    { label: "Colour", items: COLOURS.map((c, i) => ({ label: c, icon: <i className="swatch" style={{ background: `var(--tile-${i + 1})` }} />, onSelect: () => set({ colour: i + 1 }) })) },
    {},
    ...(!on ? [] : [project
      ? { label: `Untie from ${project.name}`, icon: <Unplug />, onSelect: () => void web("tie", { group: group.id }) }
      : { label: "Tie to a project", icon: <Plug />, disabled: !projects.length, items: projects.length ? projects.filter((p) => p.exists).map((p) => ({ label: p.name, icon: <ProjectTile project={p} size="sm" />, onSelect: () => void tie(p, group.id) })) : undefined }]),
    ...sendEntry(sync, { group: group.id }, "Send the group to"),
    { label: "Take the group apart", icon: <Ungroup />, onSelect: () => void web("ungroup", { group: group.id }) },
    { label: "Close all its tabs", icon: <X />, onSelect: () => void web("group-close", { group: group.id }) },
  ];
  if (naming || asked)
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
            named();
          }}
          onKeyDown={(e) => e.key === "Escape" && named()}
        />
      </form>
    );
  return (
    <ContextMenu items={items}>
      <button type="button" data-group={group.id} className={cn("grp", !group.open && "shut", join && "take")} title={name} aria-expanded={group.open} onPointerDown={(e) => grabGroup(e, group.id)} onClick={() => set({ on: !group.open })} onDoubleClick={() => setNaming(true)}>
        {project ? <ProjectTile project={project} size="sm" /> : <i />}
        <span>{name}</span>
        {group.open ? null : <em>{tabs.length}</em>}
        <ChevronDown className="i" />
      </button>
    </ContextMenu>
  );
}

/** What is in `box` glides to where it goes when `order` changes. `quiet`: it is there already. */
function useGlide(box: React.RefObject<HTMLElement | null>, what: string, order: string, quiet: boolean) {
  const had = useRef(new Map<string, [number, number]>());
  useLayoutEffect(() => {
    const now = new Map<string, [number, number]>();
    const by = new Map<string, [number, number]>();
    const still = quiet || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    for (const e of box.current?.querySelectorAll<HTMLElement>(what) ?? []) {
      const id = e.dataset.line ?? e.dataset.pin ?? "new";
      const [x, y] = [e.offsetLeft, e.offsetTop];
      now.set(id, [x, y]);
      const was = had.current.get(id);
      if (!was) continue;
      // What lies in a group goes along with it already.
      const [ox, oy] = by.get(e.parentElement?.closest<HTMLElement>("[data-line]")?.dataset.line ?? "") ?? [0, 0];
      const [dx, dy] = [was[0] - x, was[1] - y];
      by.set(id, [dx, dy]);
      if ((dx !== ox || dy !== oy) && !still) e.animate?.([{ transform: `translate(${dx - ox}px, ${dy - oy}px)` }, { transform: "none" }], { duration: 200, easing: "cubic-bezier(.2,.8,.2,1)" });
    }
    had.current = now;
    // Only a new order counts, not that something was let go.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [box, what, order]);
}
