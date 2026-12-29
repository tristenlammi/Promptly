import { Blocks, Bot, Check, FolderPlus, House, MessageSquarePlus, Pin, PinOff, Plus, Search, Settings, SquarePen, Tag, Tags, UserRound } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { Button, ContextMenu, DropdownMenu, type MenuEntry } from "@/components/ui";
import { openPalette } from "@/features/palette/openState";
import { usePromptlyStore } from "@/features/promptly/store";
import { startAddProject } from "@/features/sidebar/adding";
import { useWaiting } from "@/features/sidebar/going";
import { openNewThread } from "@/features/sidebar/NewThreadDialog";
import { ProjectTile } from "@/features/sidebar/ProjectTile";
import { APP_ACTIONS, useChord } from "@/lib/keys";
import { cn } from "@/lib/cn";
import type { Project } from "@/protocol";
import { pinProject, useOrganising, useProjects, useProviders } from "@/stores";
import { useCurrentProjectId } from "./context";
import { dockRoom, dockUsed, setDock, useDockPrefs, useDockProjects, useProjectsShowing } from "./dockPrefs";
import { useWindowWidth } from "./layout";
import { href, navigate, useRoute } from "./router";

/** Under this width the box is an icon, and the projects have its room. */
const SLIM = 900;
/** Not more than this many projects, however wide the window: the rest are on the start page. */
const MOST = 7;

/** How many projects there is room for beside the dock's own places. */
export function roomFor(width: number, names: boolean): number {
  const one = names ? 68 : 52;
  const box = width < SLIM ? one : names ? 256 : 248;
  // Start, New, Plugins, You, the two lines and the edges.
  return Math.max(1, Math.min(MOST, Math.floor((width - 28 - box - 4 * one - 48) / one)));
}

/**
 * The way about in Projects, at the bottom: the start page, the projects, something new, the
 * box to find or ask in, plugins, and the person's own things. The same dock as on the Promptly
 * side. `aside`: the page has all the room, and the dock comes up from its line while the pointer
 * or the keyboard is there.
 */
export function Dock({ aside }: { aside: boolean }) {
  const { names, stay, offer } = useDockPrefs();
  const width = useWindowWidth();
  const showing = useProjectsShowing();
  const route = useRoute();
  const { projects } = useProjects();
  const organising = useOrganising();
  const current = useCurrentProjectId();
  const shown = useDockProjects(projects, organising, current, roomFor(width, names));
  const waiting = useWaiting();
  const providers = useProviders();
  const username = usePromptlyStore((s) => s.state?.lend?.username ?? null);
  const slim = width < SLIM;

  const [peek, setPeek] = useState(false);
  // A menu of the dock is open: it stays for as long as that does.
  const [menu, setMenu] = useState(false);
  const dock = useRef<HTMLElement>(null);
  const leaving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(leaving.current), []);
  useEffect(() => {
    if (!aside) setPeek(false);
  }, [aside]);
  const off = aside && !peek && !menu;

  // The page above ends where the dock begins, and so do the notes at the edge of the window.
  const room = aside ? 0 : dockRoom(names);
  useEffect(() => {
    if (!showing) return;
    const root = document.documentElement;
    root.style.setProperty("--dock-room", `${room}px`);
    return () => void root.style.removeProperty("--dock-room");
  }, [room, showing]);

  const come = () => {
    clearTimeout(leaving.current);
    setPeek(true);
  };
  const go = () => {
    clearTimeout(leaving.current);
    if (aside) leaving.current = setTimeout(() => !dock.current?.contains(document.activeElement) && setPeek(false), 500);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === "Escape" && aside) {
      setPeek(false);
      (document.activeElement as HTMLElement | null)?.blur();
      return;
    }
    if (e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    const stops = [...(dock.current?.querySelectorAll<HTMLElement>("a, button") ?? [])];
    const at = stops.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    e.preventDefault();
    stops[(at + (e.key === "ArrowRight" ? 1 : -1) + stops.length) % stops.length]?.focus();
  };

  const waits = useMemo(() => {
    const of: Record<string, number> = {};
    for (const t of waiting) of[t.project_id] = (of[t.project_id] ?? 0) + 1;
    return of;
  }, [waiting]);
  // What waits in a project that has no place here is told on the start page's icon.
  const elsewhere = waiting.length - shown.reduce((n, p) => n + (waits[p.id] ?? 0), 0);

  const look: MenuEntry[] = [
    names ? { label: "Hide the names", icon: <Tag />, onSelect: () => setDock({ names: false }) } : { label: "Show the names", icon: <Tags />, onSelect: () => setDock({ names: true }) },
    { label: "Keep the dock while working", icon: <Check className={stay ? "" : "invisible"} />, onSelect: () => setDock({ stay: !stay }) },
  ];
  const settingsChord = useChord(APP_ACTIONS.settings);
  const usable = providers.filter((p) => p.installed && p.auth.status !== "signed_out" && !p.problem);
  const noAgent = providers.length > 0 && usable.length === 0;
  const you: MenuEntry[] = [
    ...(username ? [{ label: username, heading: true }] : []),
    { label: "Settings", icon: <Settings />, chord: settingsChord ?? undefined, onSelect: () => navigate({ name: "settings", section: "general" }) },
    { label: noAgent ? "No agent is ready" : `Agents, ${usable.length} ready`, icon: <Bot />, onSelect: () => navigate({ name: "settings", section: "providers" }) },
    {},
    ...look,
  ];
  const fresh: MenuEntry[] = [
    { label: "New thread", icon: <SquarePen />, onSelect: () => openNewThread() },
    { label: "Add project", icon: <FolderPlus />, onSelect: () => void startAddProject() },
  ];

  const ofProject = (p: Project): MenuEntry[] => [
    { label: "New thread", icon: <MessageSquarePlus />, onSelect: () => openNewThread(p.id) },
    p.id in organising.pinned
      ? { label: "Unpin", icon: <PinOff />, onSelect: () => void pinProject(p.id, false) }
      : { label: "Keep in the dock", icon: <Pin />, onSelect: () => void pinProject(p.id, true) },
    { label: "Project setup", icon: <Settings />, onSelect: () => navigate({ name: "project-setup", projectId: p.id }) },
    {},
    ...look,
  ];

  return (
    <>
      {aside ? (
        <button type="button" className="dock-handle" aria-label={waiting.length > 0 ? `Show the dock, ${waiting.length} waiting for you` : "Show the dock"} onPointerEnter={come} onPointerLeave={go} onClick={come} onFocus={(e) => e.currentTarget.matches(":focus-visible") && come()} />
      ) : null}
      <nav
        ref={dock}
        aria-label="Dock"
        className="dock"
        data-names={names || undefined}
        data-off={off || undefined}
        onPointerEnter={() => aside && come()}
        onPointerLeave={go}
        onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && go()}
        onKeyDown={onKeyDown}
        onClick={dockUsed}
      >
        <ContextMenu items={look} onOpenChange={setMenu}>
          <Place name="Start" to="#/" dock="start" current={route.name === "home"} names={names} count={elsewhere} title={names ? undefined : "Start"}>
            <span className="dk-face" data-plain="">
              <House />
              <Count n={elsewhere} />
            </span>
          </Place>
        </ContextMenu>
        {shown.map((p) => (
          <ContextMenu key={p.id} items={ofProject(p)} onOpenChange={setMenu}>
            <Place name={p.name} to={href({ name: "project", projectId: p.id })} dock={p.id} current={p.id === current} names={names} count={waits[p.id] ?? 0} title={p.name}>
              <span className="dk-face">
                <ProjectTile project={p} />
                <Count n={waits[p.id] ?? 0} />
              </span>
            </Place>
          </ContextMenu>
        ))}
        <span className="dock-line" aria-hidden />
        <DropdownMenu
          side="top"
          offset={14}
          align="center"
          items={fresh}
          onOpenChange={setMenu}
          trigger={
            <button type="button" className="dk" aria-label="New">
              <span className="dk-face" data-plain="">
                <Plus />
              </span>
              {names ? <span className="dk-name">New</span> : null}
            </button>
          }
        />
        {slim ? (
          <button type="button" className="dk" aria-label="Find or ask" onClick={() => openPalette("", "pill")}>
            <span className="dk-face" data-plain="">
              <Search />
            </span>
            {names ? <span className="dk-name">Find</span> : null}
          </button>
        ) : (
          <button type="button" className="dock-ask" data-action={APP_ACTIONS.palette} onClick={() => openPalette("", "pill")}>
            <Search aria-hidden />
            <span>Find or ask</span>
          </button>
        )}
        <Place name="Plugins" to={href({ name: "plugins" })} dock="plugins" current={route.name === "plugins"} names={names} title={names ? undefined : "Plugins"}>
          <span className="dk-face" data-plain="">
            <Blocks />
          </span>
        </Place>
        <DropdownMenu
          side="top"
          offset={14}
          align="end"
          items={you}
          onOpenChange={setMenu}
          trigger={
            <button type="button" className="dk" data-dock="you" aria-current={route.name === "settings" ? "page" : undefined} aria-label={noAgent ? "You, no agent is ready" : "You"}>
              <span className="dk-face" data-plain="">
                {username ? <span className="dk-you">{username[0]!.toUpperCase()}</span> : <UserRound />}
                {noAgent ? <span aria-hidden className="ui-count">!</span> : null}
              </span>
              {names ? <span className="dk-name">You</span> : null}
            </button>
          }
        />
      </nav>
      {offer && !off ? (
        <div className="dock-offer" role="group" aria-label="The dock">
          You know your way. Hide the names?
          <Button size="sm" onClick={() => setDock({ names: false, offered: true })}>
            Only icons
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setDock({ offered: true })}>
            Keep them
          </Button>
        </div>
      ) : null}
    </>
  );
}

const Count = ({ n }: { n: number }) => (n > 0 ? <span aria-hidden className="ui-count">{n > 9 ? "9+" : n}</span> : null);

/** One place in the dock. What a right click needs of it is passed on. */
function Place({
  name,
  to,
  dock,
  current,
  names,
  count = 0,
  children,
  ref,
  className,
  ...rest
}: { name: string; to: string; dock: string; current: boolean; names: boolean; count?: number; children: ReactNode; ref?: Ref<HTMLAnchorElement> } & Omit<React.ComponentProps<"a">, "children" | "ref">) {
  return (
    <a ref={ref} {...rest} href={to} draggable={false} data-dock={dock} aria-current={current ? "page" : undefined} aria-label={count > 0 ? `${name}, ${count} waiting for you` : name} className={cn("dk", className)}>
      {children}
      {names ? <span className="dk-name">{name}</span> : null}
    </a>
  );
}
