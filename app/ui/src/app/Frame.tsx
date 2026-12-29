import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { PanelGroup, PanelHandle, ResizablePanel } from "@/components/ui";
import type { PanelImperativeHandle } from "@/components/ui/Panels";
import { PluginsPage } from "@/features/plugins";
import { ProjectSetupPage } from "@/features/project-setup";
import { SettingsPage } from "@/features/settings";
import { AppDialogs, Sidebar } from "@/features/sidebar";
import { ListKeys } from "@/features/sidebar/going";
import { TerminalDrawer } from "@/features/terminal";
import { ThereArea } from "@/features/there";
import { isAway, isBare, theComputer } from "@/lib/away";
import { ConnectionBanner } from "./ConnectionBanner";
import { ErrorBoundary } from "./ErrorBoundary";
import { useProjects } from "@/stores";
import { useCurrentProjectId, useCurrentWorkspace } from "./context";
import { Dock } from "./Dock";
import { hasDock, useDockPrefs, useProjectsShowing } from "./dockPrefs";
import { growIn, rememberPress, shrinkAway, type Box } from "./grow";
import { HereOnly } from "./HereOnly";
import { NARROW_WIDTH, PHONE_WIDTH, setLayout, useLayout, useWindowHeight, useWindowWidth } from "./layout";
import { PhoneFrame } from "./PhoneFrame";
import { RightPanel } from "./RightPanel";
import { useRoute, type Route } from "./router";
import { TopBar } from "./TopBar";
import { HomeView, ProjectView, ThreadView } from "./views";

function Center({ route }: { route: Route }) {
  switch (route.name) {
    case "thread":
      return <ThreadView key={route.threadId} threadId={route.threadId} />;
    case "project":
      return <ProjectView projectId={route.projectId} />;
    case "project-setup":
      return isAway() ? <HereOnly what={`A project's orchestrator, helpers and limits are chosen in the Promptly app on ${theComputer()}.`} /> : <ProjectSetupPage projectId={route.projectId} />;
    case "plugins":
      return isAway() ? <HereOnly what={`Plugins are connected in the Promptly app on ${theComputer()}.`} /> : <PluginsPage />;
    case "settings":
      return isAway() ? <HereOnly what={`Settings are changed in the Promptly app on ${theComputer()}.`} /> : <SettingsPage section={route.section} />;
    // Its own page lies over this one (`ThereArea`).
    case "there":
      return null;
    default:
      return <HomeView />;
  }
}

/** Pages that are not work on a project: they lie above the dock, and have a list of their own or none. */
const isPage = (route: Route) => route.name === "settings" || route.name === "plugins";

/** Under this height the dock steps aside for these pages too, or little would be left of them. */
const LOW = 600;

/**
 * The window. At a computer: the start page on the ground, or a page lying on it as a sheet, with
 * the dock at the bottom. While a project is worked on the sheet has all the room and the dock
 * steps aside, unless the person keeps it. On another device the page around this one is the
 * frame, so there it is only the page.
 */
export function Frame() {
  const route = useRoute();
  const width = useWindowWidth();
  if (width < PHONE_WIDTH)
    return (
      <PhoneFrame>
        <ErrorBoundary what="This page" resetKey={JSON.stringify(route)}>
          <Center route={route} />
        </ErrorBoundary>
      </PhoneFrame>
    );
  if (hasDock()) return <Ground route={route} />;
  return (
    <div className="flex h-full flex-col bg-canvas text-fg">
      <ConnectionBanner />
      <div className="min-h-0 flex-1">
        <Work route={route} />
      </div>
      <AppDialogs />
    </div>
  );
}

function Ground({ route }: { route: Route }) {
  const { stay } = useDockPrefs();
  const { projects, status } = useProjects();
  const low = useWindowHeight() < LOW;
  const showing = useProjectsShowing();
  const home = route.name === "home";
  // The first visit is one thing at a time: the agents and a folder.
  const first = status === "ready" && projects.length === 0 && home;
  const page = isPage(route);
  const aside = !home && (page ? low : !stay);

  // As a page opens the board goes on moving away under it, and then it is gone.
  const [leaving, setLeaving] = useState(false);
  const [ghost, setGhost] = useState<{ box: Box; id: string | null } | null>(null);
  const [cameBack, setCameBack] = useState(false);
  const sheet = useRef<HTMLElement>(null);
  const project = useCurrentProjectId();
  const was = useRef({ home, project });
  useLayoutEffect(() => {
    const before = was.current;
    if (!home) {
      const s = sheet.current;
      if (before.home && s) {
        growIn(s);
        setLeaving(true);
      }
      if (project) before.project = project;
      else if (page) before.project = route.name === "plugins" ? "plugins" : "you";
    } else if (!before.home) {
      setLeaving(false);
      setCameBack(true);
      const s = sheet.current;
      if (s?.offsetWidth) setGhost({ box: { left: s.offsetLeft, top: s.offsetTop, width: s.offsetWidth, height: s.offsetHeight }, id: before.project });
    }
    before.home = home;
  }, [home, project, page, route.name]);
  useEffect(() => {
    if (!leaving) return;
    const t = setTimeout(() => setLeaving(false), 340);
    return () => clearTimeout(t);
  }, [leaving]);
  const gone = useCallback(() => setGhost(null), []);

  return (
    <div className="fr" data-under={showing ? undefined : ""} onPointerDownCapture={(e) => rememberPress(e.target)} onClickCapture={(e) => e.detail === 0 && rememberPress(e.target)}>
      <ConnectionBanner />
      <div className="fr-stage">
        {home || leaving ? (
          <div className="fr-board" data-go={!home ? "out" : cameBack ? "in" : undefined} inert={!home}>
            <ErrorBoundary what="The start page">
              <HomeView />
            </ErrorBoundary>
          </div>
        ) : null}
        <section ref={sheet} className="fr-sheet" data-work={page ? undefined : ""} data-rest={home || undefined} inert={home}>
          {page ? (
            <main className="h-full">
              <ErrorBoundary what="This page" resetKey={JSON.stringify(route)}>
                <Center route={route} />
              </ErrorBoundary>
            </main>
          ) : null}
          {/* Never taken away: another computer's page goes on in it, and costs nothing to come back to. */}
          <div className={page ? "invisible absolute inset-0" : "h-full"}>
            <Work route={route} framed resting={home || page} />
          </div>
        </section>
        {ghost ? <Ghost {...ghost} done={gone} /> : null}
      </div>
      {first ? null : <Dock aside={aside} />}
      <AppDialogs />
    </div>
  );
}

function Ghost({ box, id, done }: { box: Box; id: string | null; done: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ref.current) shrinkAway(ref.current, id, done);
  }, [id, done]);
  return <div ref={ref} aria-hidden className="fr-ghost" style={box} />;
}

/**
 * Work on a project: its list | the top bar over (thread | right panel) over the terminal drawer.
 * Every split is resizable; sizes and what is open are remembered in `Settings.ui.layout`. Below
 * {@link NARROW_WIDTH} the right panel floats over the thread; below {@link PHONE_WIDTH} it is
 * another window altogether ({@link PhoneFrame}).
 */
function Work({ route, framed = false, resting = false }: { route: Route; framed?: boolean; /** Out of sight: nothing of it runs. */ resting?: boolean }) {
  const layout = useLayout();
  const narrow = useWindowWidth() < NARROW_WIDTH;
  const workspace = useCurrentWorkspace();

  const sidebarRef = useRef<PanelImperativeHandle | null>(null);
  const rightRef = useRef<PanelImperativeHandle | null>(null);
  const terminalRef = useRef<PanelImperativeHandle | null>(null);

  const save = (key: "sidebarWidth" | "rightWidth" | "terminalHeight", ref: { current: PanelImperativeHandle | null }) =>
    (_l: unknown, meta?: { isUserInteraction: boolean }) => {
      if (!meta?.isUserInteraction || !ref.current) return;
      const px = Math.round(ref.current.getSize().inPixels);
      if (px > 0) setLayout({ [key]: px });
    };

  const list = layout.sidebarOpen && !isBare() && !resting;
  const center = (
    <main className="relative h-full min-w-0 bg-canvas">
      <ErrorBoundary what="This page" resetKey={JSON.stringify(route)}>
        <Center route={route} />
      </ErrorBoundary>
      {narrow && layout.rightOpen ? (
        <Overlay onClose={() => setLayout({ rightOpen: false })}>
          <ErrorBoundary what="This panel" resetKey={JSON.stringify(route)}>
            <RightPanel />
          </ErrorBoundary>
        </Overlay>
      ) : null}
    </main>
  );

  return (
    <>
      {list || isBare() ? null : <ListKeys />}
      <PanelGroup orientation="horizontal" onLayoutChanged={save("sidebarWidth", sidebarRef)}>
        {list ? (
          <>
            <ResizablePanel
              id="sidebar"
              panelRef={sidebarRef}
              defaultSize={layout.sidebarWidth}
              minSize={180}
              maxSize={480}
              groupResizeBehavior="preserve-pixel-size"
            >
              <ErrorBoundary what="The project list">
                <Sidebar framed={framed} />
              </ErrorBoundary>
            </ResizablePanel>
            <PanelHandle />
          </>
        ) : null}
        <ResizablePanel id="main" minSize={360}>
          <div className="relative h-full min-w-0">
            {resting ? null : (
              <div className="flex h-full min-w-0 flex-col" inert={route.name === "there"}>
                <TopBar framed={framed} />
                <div className="min-h-0 flex-1">
                  <PanelGroup orientation="vertical" onLayoutChanged={save("terminalHeight", terminalRef)}>
                    <ResizablePanel id="work" minSize={160}>
                      <PanelGroup orientation="horizontal" onLayoutChanged={save("rightWidth", rightRef)}>
                        <ResizablePanel id="center" minSize={340}>
                          {center}
                        </ResizablePanel>
                        {layout.rightOpen && !narrow ? (
                          <>
                            <PanelHandle />
                            <ResizablePanel
                              id="right"
                              panelRef={rightRef}
                              defaultSize={layout.rightWidth}
                              minSize={280}
                              maxSize="70%"
                              groupResizeBehavior="preserve-pixel-size"
                            >
                              <ErrorBoundary what="This panel" resetKey={JSON.stringify(route)}>
                                <RightPanel />
                              </ErrorBoundary>
                            </ResizablePanel>
                          </>
                        ) : null}
                      </PanelGroup>
                    </ResizablePanel>
                    {layout.terminalOpen && !isAway() ? (
                      <>
                        <PanelHandle orientation="horizontal" />
                        <ResizablePanel
                          id="terminal"
                          panelRef={terminalRef}
                          defaultSize={layout.terminalHeight}
                          minSize={100}
                          maxSize="80%"
                          groupResizeBehavior="preserve-pixel-size"
                        >
                          <section aria-label="Terminal" className="h-full">
                            <ErrorBoundary what="The terminal">
                              <TerminalDrawer workspace={workspace} />
                            </ErrorBoundary>
                          </section>
                        </ResizablePanel>
                      </>
                    ) : null}
                  </PanelGroup>
                </div>
              </div>
            )}
            <ErrorBoundary what="The other computer">
              <ThereArea />
            </ErrorBoundary>
          </div>
        </ResizablePanel>
      </PanelGroup>
    </>
  );
}

function Overlay({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  return (
    <>
      <div className="absolute inset-0 z-20 bg-backdrop/40 animate-fade-in" onClick={onClose} aria-hidden />
      <div
        className="absolute inset-y-0 right-0 z-30 w-[min(440px,92%)] border-l border-border shadow-lg animate-fade-in"
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
        }}
      >
        {children}
      </div>
    </>
  );
}
