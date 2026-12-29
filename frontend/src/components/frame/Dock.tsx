import { ArrowLeft, ArrowRight, ExternalLink, House, LayoutGrid, PanelRight, Pin, PinOff, Sparkles, Tag, Tags } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";

import { authApi } from "@/api/auth";
import { ask as askBeside, useAsk } from "@/components/ask/state";
import { Button } from "@/components/shared/Button";
import { Menu, useContextMenu, type MenuItem } from "@/components/shared/Menu";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useNavBadges } from "@/hooks/useNavBadges";
import { useInbox } from "@/hooks/useInbox";
import type { NavApp } from "@/items/builtInApps";
import { useAllApps, useNavApps } from "@/items/navApps";
import { desktopLook } from "@/lib/desktop";
import { useAuthStore } from "@/store/authStore";
import { useUIStore } from "@/store/uiStore";

import { BOARD, goToBoard } from "./BoardButton";
import { AppFace, dockLabel, PlainFace, shortName, type DockIcons } from "./dockParts";
import { DOCK_ROOM, useDockRoom, useFrame, type DockMode } from "./dockState";
import { rootOf } from "./grow";
import { LivePill, useLiveCards } from "./live/LiveCards";
import { MeMenu, MyFace, useInviteCount } from "./MeMenu";

/** What is at the bottom right now. */
export function useDockMode(): DockMode {
  const phone = useIsMobile();
  const asides = useFrame((s) => s.asides);
  const owns = useFrame((s) => s.owns);
  const typing = useTyping(phone);
  if (phone && (owns > 0 || typing)) return "own";
  return asides > 0 ? "aside" : "dock";
}

/** On a phone: the on-screen keyboard is up. It needs the room, and a bar
 *  between it and what is being typed is in the way. */
function useTyping(phone: boolean): boolean {
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    if (!phone) return setTyping(false);
    const tall: Record<string, number> = {};
    const look = () => {
      const h = window.visualViewport?.height ?? window.innerHeight;
      const turned = String(window.innerWidth);
      tall[turned] = Math.max(tall[turned] ?? 0, h, window.innerHeight);
      const el = document.activeElement as HTMLElement | null;
      const field = !!el && (el.isContentEditable || /^(TEXTAREA|SELECT)$/.test(el.tagName) || (el.tagName === "INPUT" && !/^(button|checkbox|radio|range|file|submit)$/.test((el as HTMLInputElement).type)));
      setTyping(field && tall[turned] - h > 120);
    };
    look();
    const vv = window.visualViewport;
    vv?.addEventListener("resize", look);
    window.addEventListener("resize", look);
    window.addEventListener("focusin", look);
    window.addEventListener("focusout", look);
    return () => {
      vv?.removeEventListener("resize", look);
      window.removeEventListener("resize", look);
      window.removeEventListener("focusin", look);
      window.removeEventListener("focusout", look);
    };
  }, [phone]);
  return typing;
}

/** Names under the icons, until the person knows them (``settings.dock_names``). */
export function useDockNames() {
  const chosen = useAuthStore((s) => s.user?.settings?.dock_names);
  const patch = useAuthStore((s) => s.patchSettings);
  const choose = useCallback(
    (names: boolean) => {
      patch({ dock_names: names });
      void authApi.updatePreferences({ dock_names: names }).catch(() => patch({ dock_names: chosen }));
    },
    [patch, chosen],
  );
  return { names: chosen ?? true, asked: chosen !== undefined && chosen !== null, choose };
}

const USED = "promptly.dock.used";
/** Presses on the dock's icons, on this device, and since when. */
function countUse(): void {
  try {
    const was = JSON.parse(localStorage.getItem(USED) ?? "null") as { n: number; since: number } | null;
    localStorage.setItem(USED, JSON.stringify({ n: (was?.n ?? 0) + 1, since: was?.since ?? Date.now() }));
  } catch {
    /* storage blocked: it just never offers */
  }
}
function knowsIt(): boolean {
  try {
    const was = JSON.parse(localStorage.getItem(USED) ?? "null") as { n: number; since: number } | null;
    return !!was && was.n >= 30 && Date.now() - was.since > 3 * 86_400_000;
  } catch {
    return false;
  }
}

function useWidth(): number {
  const [w, set] = useState(() => window.innerWidth);
  useEffect(() => {
    const on = () => set(window.innerWidth);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return w;
}

/** The address's app is open: also from inside it (a chat, a file). */
function openIn(pathname: string, app: NavApp): boolean {
  if (app.id === "photos") return rootOf(pathname) === "/photos";
  if (app.id === "files") return rootOf(pathname) === "/files";
  return pathname === app.to || pathname.startsWith(`${app.to}/`);
}

/**
 * The dock: the board, your apps, the box to find and ask in, all apps, and
 * you. A phone has the same as a bar: your first two apps, the box, all apps.
 *
 * WHEN IT IS THERE. Always, and the page ends above it, so it never covers
 * anything. A page that needs the whole screen says so (``useDockAside``): the
 * dock slides away, and the small grey line at the bottom brings it back for
 * as long as the pointer or the keyboard is in it. On a phone those pages have
 * the arrow back to the board at the top, and where there is a box to write in
 * (``useOwnBar``), or the keyboard is up, that has the bar's place.
 */
export function Dock() {
  const phone = useIsMobile();
  const mode = useDockMode();
  const peek = useFrame((s) => s.peek);
  const setPeek = useFrame((s) => s.setPeek);
  const panel = useFrame((s) => s.panel);
  const setPanel = useFrame((s) => s.open);
  const ownAsk = useFrame((s) => s.asks > 0);
  const openBox = useUIStore((s) => s.openBox);
  const beside = useAsk((s) => s.open);
  const closeAsk = useAsk((s) => s.setOpen);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { apps, toggle, reorder, iconStyle } = useNavApps();
  const { all } = useAllApps();
  const names = useDockNames();
  // The desktop app's own dock, beside this one, does the same.
  useEffect(() => void desktopLook({ names: names.names }), [names.names]);
  const cards = useLiveCards();
  const news = useInbox().data?.unread_count ?? 0;
  const invites = useInviteCount();
  const ids = useMemo(() => apps.map((a) => a.id), [apps]);
  const badges = useNavBadges(ids);
  const width = useWidth();
  const [me, setMe] = useState(false);
  const [face, setFace] = useState<HTMLButtonElement | null>(null);
  const bar = useRef<HTMLElement>(null);

  const named = names.names && !phone;
  const away = mode === "aside" && !peek && !panel && !me;
  useDockRoom(mode !== "dock" ? 0 : phone ? DOCK_ROOM.phone : named ? DOCK_ROOM.names : DOCK_ROOM.icons);

  // Another page: back out of the way.
  useEffect(() => {
    setPeek(false);
    setPanel(null);
  }, [pathname, setPeek, setPanel]);

  // How many apps there is room for; the others are under All apps.
  const ask = !ownAsk;
  const live = cards.length > 0;
  const slot = named ? 68 : 52;
  const rest = 28 + 20 + slot * 3 + 26 + (ask ? 256 : 0) + (live ? 200 : 0);
  const fits = phone ? (live ? 1 : 2) : Math.max(2, Math.floor((width - rest) / slot));
  const pinned = apps.slice(0, fits);
  // The app that is open but not in the dock stands at the end, while it's open.
  const extra = phone ? undefined : all.find((a) => openIn(pathname, a) && !pinned.some((p) => p.id === a.id));
  const shown = extra ? [...pinned.slice(0, Math.max(1, Math.min(pinned.length, fits - 1))), extra] : pinned;

  const order = useDragOrder(pinned.map((a) => a.id), named ? 68 : 52, (next) => void reorder([...next, ...apps.slice(fits).map((a) => a.id)]), !phone);
  const menu = useContextMenu<NavApp>();
  const target = menu.target;
  const at = target ? ids.indexOf(target.id) : -1;
  const move = (by: number) => {
    const next = [...ids];
    next.splice(at + by, 0, ...next.splice(at, 1));
    void reorder(next);
  };
  const items: MenuItem[] = target
    ? [
        { label: "Open in a new tab", icon: ExternalLink, onSelect: () => window.open(target.to, "_blank", "noopener") },
        { type: "divider" },
        at > 0 && { label: "Move left", icon: ArrowLeft, onSelect: () => move(-1) },
        at >= 0 && at < ids.length - 1 && { label: "Move right", icon: ArrowRight, onSelect: () => move(1) },
        at >= 0 ? { label: "Take off the dock", icon: PinOff, onSelect: () => void toggle(target.id) } : { label: "Keep in the dock", icon: Pin, onSelect: () => void toggle(target.id) },
        { type: "divider" },
        !phone && { label: named ? "Hide the names" : "Show the names", icon: named ? Tag : Tags, onSelect: () => names.choose(!named) },
      ]
    : [];

  /** Left with the pointer or the keyboard: slide away again. */
  const handle = useRef<HTMLButtonElement>(null);
  const leaving = useRef(0);
  const leave = () => {
    window.clearTimeout(leaving.current);
    leaving.current = window.setTimeout(() => {
      const el = bar.current;
      if (el && !el.matches(":hover") && !el.contains(document.activeElement) && !handle.current?.matches(":hover, :focus-visible")) setPeek(false);
    }, 500);
  };
  useEffect(() => () => window.clearTimeout(leaving.current), []);

  // Arrows go from icon to icon.
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Escape" && mode === "aside") {
      setPeek(false);
      (document.activeElement as HTMLElement | null)?.blur();
      return;
    }
    if (e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    const stops = [...(bar.current?.querySelectorAll<HTMLElement>("a, button") ?? [])];
    const i = stops.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    e.preventDefault();
    stops[(i + (e.key === "ArrowRight" ? 1 : -1) + stops.length) % stops.length]?.focus();
  };

  const onBoard = pathname === BOARD;
  const home = (e: MouseEvent) => {
    e.preventDefault();
    if (onBoard) document.getElementById("board")?.scrollTo({ top: 0, behavior: "smooth" });
    else goToBoard(navigate);
  };

  if (mode === "own" && phone) return null;

  const icon = (app: NavApp) => {
    const here = openIn(pathname, app);
    const n = badges[app.id] ?? 0;
    const held = order.held === app.id;
    return (
      <Link
        key={app.id}
        to={app.to}
        draggable={false}
        aria-label={dockLabel(app, n)}
        title={named || held ? undefined : app.name}
        aria-current={here ? "page" : undefined}
        data-dock={rootOf(app.to)}
        data-held={held || undefined}
        data-slides={(order.held && !held) || undefined}
        style={order.styleOf(app.id)}
        onPointerDown={(e) => app !== extra && order.take(e, app.id)}
        onClick={(e) => {
          if (order.justMoved()) e.preventDefault();
          else countUse();
        }}
        onContextMenu={(e) => menu.open(e, app)}
        className="dk"
      >
        <AppFace app={app} icons={iconStyle as DockIcons} size={phone ? 48 : 44} n={n} />
        {named && <span className="dk-name">{shortName(app)}</span>}
      </Link>
    );
  };

  return (
    <>
      {mode === "aside" && !phone && (
        <button
          type="button"
          className="dock-handle"
          ref={handle}
          aria-label="Show the dock"
          onPointerEnter={() => setPeek(true)}
          onPointerLeave={(e) => e.pointerType !== "touch" && leave()}
          onBlur={leave}
          onClick={() => setPeek(true)}
          onFocus={(e) => e.currentTarget.matches(":focus-visible") && setPeek(true)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" && e.key !== " ") return;
            e.preventDefault();
            setPeek(true);
            requestAnimationFrame(() => bar.current?.querySelector<HTMLElement>("a, button")?.focus());
          }}
        />
      )}
      <nav
        ref={bar}
        aria-label="Dock"
        className="dock"
        data-names={named || undefined}
        data-off={away || undefined}
        onPointerLeave={mode === "aside" ? leave : undefined}
        onBlur={mode === "aside" ? leave : undefined}
        onKeyDown={keys}
      >
        {!phone && (
          <a href={BOARD} onClick={home} aria-label="Board" title={named ? undefined : "Board"} aria-current={onBoard ? "page" : undefined} className="dk">
            <PlainFace>
              <House className="h-[21px] w-[21px]" aria-hidden />
            </PlainFace>
            {named && <span className="dk-name">Board</span>}
          </a>
        )}
        {shown.map(icon)}
        {phone && live && <LivePill cards={cards} small />}
        {!phone && <span className="dock-line" aria-hidden />}
        {!phone && live && <LivePill cards={cards} />}
        {ask && (
          <span className="dock-asks">
            <button type="button" onClick={() => openBox()} aria-keyshortcuts="Control+K Meta+K" aria-haspopup="dialog" className="dock-ask">
              <Sparkles className="h-[17px] w-[17px]" aria-hidden />
              <span>{phone ? "Ask or find" : "Ask or find anything"}</span>
            </button>
            {!phone && (
              <button type="button" onClick={() => (beside ? closeAsk(false) : askBeside())} aria-label="Ask beside this page" aria-pressed={beside} aria-keyshortcuts="Control+J Meta+J" title="Ask beside this page (Ctrl+J)" className="dock-beside">
                <PanelRight className="h-[17px] w-[17px]" aria-hidden />
              </button>
            )}
          </span>
        )}
        <button
          type="button"
          onClick={() => setPanel(panel === "apps" ? null : "apps")}
          aria-label={news > 0 ? `All apps, ${news} new` : "All apps"}
          title={named ? undefined : "All apps"}
          aria-haspopup="dialog"
          aria-expanded={panel === "apps"}
          className="dk"
        >
          <PlainFace n={news}>
            <LayoutGrid className="h-[21px] w-[21px]" aria-hidden />
          </PlainFace>
          {named && <span className="dk-name">All apps</span>}
        </button>
        {!phone && (
          <button ref={setFace} type="button" onClick={() => setMe((o) => !o)} aria-label={invites ? `You, ${invites} ${invites === 1 ? "invite" : "invites"}` : "You"} title={named ? undefined : "You"} aria-haspopup="menu" aria-expanded={me} className="dk">
            <PlainFace n={invites}>
              <MyFace size={30} />
            </PlainFace>
            {named && <span className="dk-name">You</span>}
          </button>
        )}
      </nav>
      {!phone && <MeMenu open={me} onClose={() => setMe(false)} anchor={face} />}
      <Menu {...menu.menuProps} items={items} label={target?.name} />
      {mode === "dock" && named && !names.asked && <NamesOffer onChoose={names.choose} />}
    </>
  );
}

/** Once the person knows their way: only the icons? Asked once. */
function NamesOffer({ onChoose }: { onChoose: (names: boolean) => void }) {
  const [due] = useState(knowsIt);
  if (!due) return null;
  return (
    <div className="dock-offer" role="group" aria-label="The dock">
      <span>You know your way. Hide the names?</span>
      <Button size="sm" onClick={() => onChoose(false)}>
        Only icons
      </Button>
      <Button size="sm" variant="ghost" onClick={() => onChoose(true)}>
        Keep them
      </Button>
    </div>
  );
}

/** Drag an icon along the dock; the others make way. All places are as wide. */
function useDragOrder(ids: string[], slot: number, onOrder: (ids: string[]) => void, on: boolean) {
  const [drag, setDrag] = useState<{ id: string; from: number; to: number; dx: number } | null>(null);
  const ended = useRef(0);
  const now = useRef({ ids, onOrder });
  now.current = { ids, onOrder };

  const take = (e: ReactPointerEvent, id: string) => {
    if (!on || e.button !== 0 || e.pointerType === "touch") return;
    const from = now.current.ids.indexOf(id);
    const x0 = e.clientX;
    let last: { id: string; from: number; to: number; dx: number } | null = null;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - x0;
      if (!last && Math.abs(dx) < 6) return;
      const to = Math.max(0, Math.min(now.current.ids.length - 1, from + Math.round(dx / slot)));
      last = { id, from, to, dx };
      setDrag(last);
    };
    const end = (keep: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", drop);
      window.removeEventListener("keydown", esc, true);
      if (last) {
        ended.current = performance.now();
        if (keep && last.to !== last.from) {
          const next = [...now.current.ids];
          next.splice(last.to, 0, ...next.splice(last.from, 1));
          now.current.onOrder(next);
        }
      }
      setDrag(null);
    };
    const up = () => end(true);
    const drop = () => end(false);
    const esc = (ev: globalThis.KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.stopPropagation();
      drop();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", drop);
    window.addEventListener("keydown", esc, true);
  };

  const styleOf = (id: string) => {
    if (!drag) return undefined;
    if (id === drag.id) return { transform: `translateX(${drag.dx}px)` };
    const i = ids.indexOf(id);
    if (i < 0) return undefined;
    const by = i > drag.from && i <= drag.to ? -slot : i < drag.from && i >= drag.to ? slot : 0;
    return { transform: `translateX(${by}px)` };
  };

  return { held: drag?.id ?? null, take, styleOf, justMoved: () => performance.now() - ended.current < 250 };
}
