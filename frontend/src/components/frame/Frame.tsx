import { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentType, type CSSProperties, type ReactNode } from "react";
import { Route, Routes, useLocation, useNavigate, useSearchParams, type Location } from "react-router-dom";

import { UploadProgressPanel } from "@/components/files/UploadProgressPanel";
import { VoicePill } from "@/rtc/ui/VoicePill";
import { UploadQueueWatcher } from "@/components/files/UploadQueueWatcher";
import { AdminNoticeBanner } from "@/components/layout/AdminNoticeBanner";
import { NetworkStatusToast } from "@/components/layout/NetworkStatusToast";
import { WelcomeDialog } from "@/components/layout/WelcomeDialog";
import { InstallFromLink } from "@/components/pwa/InstallFromLink";
import { anyLayer } from "@/components/shared/overlayStack";
import { SkeletonRows } from "@/components/shared/Skeleton";
import { useThemeSync } from "@/components/shared/ThemeToggle";
import { prefersReducedMotion } from "@/components/shared/usePresence";
import { RouteBoundary } from "@/components/system/RouteBoundary";
import { useConversationsQuery } from "@/hooks/useConversations";
import { useIsMobile } from "@/hooks/useIsMobile";
import { appKeyFor, isFilesAlone, isOwnAppWindow } from "@/lib/appLaunch";
import { useComposerStore } from "@/store/composerStore";
import { toast } from "@/store/toastStore";
import { useUIStore } from "@/store/uiStore";

import { AppsSheet } from "./AppsSheet";
import { BOARD, openedFromBoard } from "./BoardButton";
import { Dock } from "./Dock";
import { InFrame, placeOf } from "./dockState";
import { FrameDialogs } from "./FrameDialogs";
import { comesFrom, goesTo, growFrom, rememberTile, shrinkInto } from "./grow";
import { LiveFeeds } from "./live/LiveFeeds";
import "./frame.css";

// Comes a moment after the first page, so that it doesn't slow that down.
const loadBox = () => import("./box/Box").then((m) => m.Box);

/** Pages that show the full upload list themselves. */
const DRIVE_ROUTE = /^\/(files|workspaces|photos)(\/|$)/;

/** Only the board; the board and a page coming over it or going; only a page. */
type Phase = "board" | "opening" | "open" | "closing";

/**
 * Promptly's frame, around every page of its own: the board, the open page
 * lying on it, and the dock.
 *
 * The board (``/today``) lies underneath. Any other address is a page on top:
 * it grows out of the tile or the dock icon it was opened from, and shrinks
 * back into it, also with the browser's own Back and Forward. While it goes it
 * keeps showing the address it had. Once it covers the board, the board is
 * taken away, so nothing works while it isn't seen.
 *
 * ``pages`` are the routes of the pages, ``board`` is the board.
 */
export function Frame({ board, pages }: { board: ReactNode; pages: ReactNode }) {
  const location = useLocation();
  const navigate = useNavigate();
  const phone = useIsMobile();
  const onBoard = location.pathname === BOARD;
  // Files or Projects as an app of its own: only that, without the dock around it.
  const bare = isFilesAlone(location.pathname) || (location.pathname === "/projects" && isOwnAppWindow("projects"));

  const at = useRef<Location | null>(null);
  if (!onBoard) at.current = location;
  const [phase, setPhase] = useState<Phase>(onBoard ? "board" : "open");
  // Decided while rendering, so that no frame shows the wrong one.
  // (Not for the Windows app's vault: that is laid over the page by the app.)
  const full = location.pathname === "/vault" || (onBoard && at.current?.pathname === "/vault");
  const still = prefersReducedMotion() || full;
  if (onBoard && (phase === "open" || phase === "opening")) setPhase(still ? "board" : "closing");
  if (!onBoard && (phase === "board" || phase === "closing")) setPhase(still ? "open" : "opening");

  const paper = useRef<HTMLElement>(null);
  const under = useRef<HTMLDivElement>(null);
  const moving = useRef<Animation | null>(null);
  const before = useRef(phase);

  useLayoutEffect(() => {
    const was = before.current;
    before.current = phase;
    if (was === phase) return;
    if (was === "board") openedFromBoard();
    const path = placeOf(at.current?.pathname ?? "/");
    const page = paper.current;
    if (phase === "opening" || phase === "closing") {
      const wall = under.current;
      // The tiles as they lie, not as they come nearer.
      if (wall) wall.style.animation = "none";
      const box = phase === "opening" ? comesFrom(wall, path) : goesTo(wall, path);
      if (wall) wall.style.animation = "";
      moving.current?.cancel();
      if (!page) return;
      const run = phase === "opening" ? growFrom(page, box) : shrinkInto(page, box);
      moving.current = run;
      const done = phase === "opening" ? "open" : "board";
      run.onfinish = () => {
        moving.current = null;
        setPhase((p) => (p === phase ? done : p));
        // What measured itself on the way (a map, a chart) is now as big as it stays.
        if (done === "open") window.dispatchEvent(new Event("resize"));
      };
    }
    // The keyboard and the screen reader go along.
    const active = document.activeElement;
    const lost = !active || active === document.body || under.current?.contains(active) || (phase === "closing" && page?.contains(active));
    if ((phase === "opening" || (phase === "open" && was !== "opening")) && lost) page?.focus({ preventScroll: true });
    if ((phase === "closing" || (phase === "board" && was !== "closing")) && lost) under.current?.querySelector<HTMLElement>("main")?.focus({ preventScroll: true });
  }, [phase]);
  useEffect(() => () => moving.current?.cancel(), []);

  useKeys(navigate);
  useArrivals();
  useThemeSync();
  const boxOpen = useUIStore((s) => s.boxOpen);
  useTypedAhead(boxOpen);
  const closeBox = useUIStore((s) => s.closeBox);
  const Box = useBox(boxOpen, closeBox);
  const screen = useScreen(phone);

  const showPage = phase !== "board";
  return (
    <InFrame.Provider value={!bare}>
      <div className="fr" style={screen}>
        {phase !== "open" && (
          <div
            ref={under}
            className="fr-board"
            data-go={phase === "opening" ? "out" : phase === "closing" ? "in" : undefined}
            aria-hidden={!onBoard || undefined}
            onClickCapture={(e) => rememberTile(e.target)}
          >
            <AdminNoticeBanner className="pt-[calc(0.5rem+env(safe-area-inset-top,0px))]" />
            {board}
          </div>
        )}
        {showPage && at.current && (
          <main ref={paper} id={onBoard ? undefined : "main"} tabIndex={-1} aria-hidden={onBoard || undefined} data-full={bare || full || undefined} className="fr-sheet">
            <div className="fr-page">
              {/* The address it was opened at, also while it goes. */}
              <Routes location={at.current}>
                <Route path="*" element={<Page pages={pages} />} />
              </Routes>
            </div>
            <div className="fr-room" aria-hidden />
          </main>
        )}
        {!bare && <Dock />}
      </div>

      <AppsSheet />
      <FrameDialogs />
      <NetworkStatusToast />
      <WelcomeDialog />
      {Box && <Box open={boxOpen} onClose={closeBox} />}
      {/* The watcher is always there, so that what an upload adds shows up
          everywhere; the list itself only where files are. Elsewhere the dock
          says it (a phone keeps the pill). */}
      <UploadQueueWatcher />
      {(phone || DRIVE_ROUTE.test(location.pathname)) && <UploadProgressPanel />}
      <LiveFeeds />
      <Chats />
    </InFrame.Provider>
  );
}

/** The box, once it has arrived. If it can't be fetched (no connection), the
 *  page you're on stays, and it is tried again the next time. */
function useBox(open: boolean, close: () => void) {
  const [part, setPart] = useState<{ Box: ComponentType<{ open: boolean; onClose: () => void }> } | null>(null);
  useEffect(() => {
    if (part) return;
    let here = true;
    const load = () =>
      loadBox().then(
        (Box) => here && setPart({ Box }),
        () => {
          if (!here || !open) return;
          close();
          toast.error("This needs a connection. Try again when you're back online.");
        },
      );
    const t = window.setTimeout(load, open ? 0 : 1500);
    return () => {
      here = false;
      window.clearTimeout(t);
    };
  }, [part, open, close]);
  return part?.Box;
}

/** Keeps the list of chats for all that shows it. */
function Chats() {
  useConversationsQuery();
  return null;
}

function Page({ pages }: { pages: ReactNode }) {
  // (Projects lies on this place and shows it itself.)
  const { pathname } = useLocation();
  const phone = useIsMobile();
  return (
    <>
      {pathname !== "/projects" && <AdminNoticeBanner />}
      {/* On a phone, while you're in voice. Rooms shows it itself: not in the room you're talking in. */}
      {phone && !pathname.startsWith("/rooms") && <VoicePill />}
      {/* Pages are loaded when they are first opened. The boundary is here, so
          that the dock stays while one comes, or when one breaks. */}
      <RouteBoundary>
        <Suspense fallback={<Coming />}>
          {pages}
          <LayoutInstallCard />
        </Suspense>
      </RouteBoundary>
    </>
  );
}

/** A page that isn't here yet: after a moment, the shape of one. */
function Coming() {
  return (
    <div className="px-6 pt-16">
      <SkeletonRows count={6} label="Loading" />
    </div>
  );
}

/** On an iPhone the on-screen keyboard lies over the page (Android makes the
 *  page smaller by itself: ``interactive-widget`` in index.html). There the
 *  frame takes the part that can be seen, so what you write in stays on top of
 *  the keyboard. */
function useScreen(phone: boolean): CSSProperties | undefined {
  const [part, setPart] = useState<{ h: number; top: number } | null>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!phone || !vv) return setPart(null);
    const look = () => {
      const covered = window.innerHeight - vv.height > 120 && vv.scale === 1;
      setPart((was) => {
        if (!covered) return null;
        const next = { h: Math.round(vv.height), top: Math.round(vv.offsetTop) };
        return was && was.h === next.h && was.top === next.top ? was : next;
      });
    };
    look();
    vv.addEventListener("resize", look);
    vv.addEventListener("scroll", look);
    return () => {
      vv.removeEventListener("resize", look);
      vv.removeEventListener("scroll", look);
    };
  }, [phone]);
  return part ? { top: part.top, bottom: "auto", height: part.h } : undefined;
}

/** ``?search=1`` opens the box on arrival (the Passwords page's dock links to
 *  it), and Ctrl+K anywhere. */
function useArrivals() {
  const [params, setParams] = useSearchParams();
  const open = useUIStore((s) => s.openBox);
  useEffect(() => {
    if (params.get("search") !== "1") return;
    open();
    const next = new URLSearchParams(params);
    next.delete("search");
    setParams(next, { replace: true });
  }, [params, setParams, open]);
}

/** Whoever types right after Ctrl+K loses nothing: until the box has the
 *  keyboard, what is typed is kept for it. */
function useTypedAhead(boxOpen: boolean) {
  useLayoutEffect(() => {
    if (!boxOpen) return;
    const stop = () => window.removeEventListener("keydown", on, true);
    const on = (e: KeyboardEvent) => {
      const field = document.querySelector<HTMLInputElement>(".bx-in input");
      if (field) {
        // It is there: the letter goes on into it.
        if (!field.closest('[role="dialog"]')?.contains(document.activeElement)) field.focus({ preventScroll: true });
        return stop();
      }
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      const { boxText, openBox } = useUIStore.getState();
      if (e.key === "Backspace") openBox(boxText.slice(0, -1));
      else if (e.key.length === 1) openBox(boxText + e.key);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", on, true);
    return stop;
  }, [boxOpen]);
}

const isField = (el: EventTarget | null) => {
  const node = el as HTMLElement | null;
  return !!node && (/^(INPUT|TEXTAREA|SELECT)$/.test(node.tagName) || node.isContentEditable);
};

/** The keys that work everywhere. */
function useKeys(navigate: ReturnType<typeof useNavigate>) {
  const open = useUIStore((s) => s.openBox);
  const on = useCallback(
    (e: KeyboardEvent) => {
      // Something nearer (a workspace's own box) may have taken it already.
      if (e.defaultPrevented) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && !e.shiftKey && !e.altKey && key === "k") {
        // Also while typing.
        e.preventDefault();
        open();
      } else if (mod && e.shiftKey && !e.altKey && e.code === "Space") {
        // Talk: in the chat that is open, else in a new one.
        e.preventDefault();
        const inChat = /^\/chat(\/|$)/.test(window.location.pathname);
        navigate(inChat ? `${window.location.pathname}?talk=1` : "/chat?talk=1");
      } else if (mod && e.shiftKey && !e.altKey && key === "o") {
        e.preventDefault();
        navigate("/chat?new=1");
        window.setTimeout(() => useComposerStore.getState().requestComposerFocus(), 0);
      } else if (!mod && !e.altKey && e.key === "/" && !isField(e.target) && !anyLayer()) {
        e.preventDefault();
        // Where there is something to write or search in, there; else the box.
        const own = document.querySelector<HTMLElement>("[data-own-find]");
        if (own) own.focus();
        else if (/^\/chat(\/|$)/.test(window.location.pathname)) useComposerStore.getState().requestComposerFocus();
        else open();
      }
    },
    [open, navigate],
  );
  useEffect(() => {
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [on]);
}

/** The install card for ``?install=1``, named for whichever app this
 *  address installs as (the page links that app's manifest, and the browser
 *  installs whatever it links). An Item Store app's page shows its own. */
const INSTALL_CARDS: Record<string, { appName: string; iconSrc: string; description: string }> = {
  promptly: { appName: "Promptly", iconSrc: "/pwa-192.png", description: "Promptly as its own app, with its own icon and window." },
  rooms: {
    appName: "Promptly Rooms",
    iconSrc: "/item-icons/rooms-192.png",
    description: "Chat with your family and friends — spaces, rooms and messages as their own app.",
  },
  calendar: {
    appName: "Promptly Calendar",
    iconSrc: "/item-icons/calendar-192.png",
    description: "Your calendar, shared with family and friends, as its own app.",
  },
  mail: { appName: "Mail", iconSrc: "/item-icons/mail-192.png", description: "All your mailboxes in one calm place, as its own app." },
  maps: { appName: "P Maps", iconSrc: "/item-icons/maps-192.png", description: "Maps and directions on your own Promptly, as its own app." },
  photos: {
    appName: "Promptly Photos",
    iconSrc: "/pwa-photos-192.png",
    description: "Your photo library as its own app — its own icon and window, no Promptly menus.",
  },
};

function LayoutInstallCard() {
  const { pathname } = useLocation();
  const card = INSTALL_CARDS[appKeyFor(pathname)];
  return card ? <InstallFromLink {...card} /> : null;
}
