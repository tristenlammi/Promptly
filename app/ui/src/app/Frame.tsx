import { useRef, type ReactNode } from "react";
import { PanelGroup, PanelHandle, ResizablePanel } from "@/components/ui";
import type { PanelImperativeHandle } from "@/components/ui/Panels";
import { PluginsPage } from "@/features/plugins";
import { ProjectSetupPage } from "@/features/project-setup";
import { SettingsPage } from "@/features/settings";
import { AppDialogs, Sidebar } from "@/features/sidebar";
import { TerminalDrawer } from "@/features/terminal";
import { ThereArea } from "@/features/there";
import { isAway, isBare, theComputer } from "@/lib/away";
import { ConnectionBanner } from "./ConnectionBanner";
import { ErrorBoundary } from "./ErrorBoundary";
import { useCurrentWorkspace } from "./context";
import { HereOnly } from "./HereOnly";
import { NARROW_WIDTH, PHONE_WIDTH, setLayout, useLayout, useWindowWidth } from "./layout";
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

/**
 * The window: sidebar | top bar over (thread | right panel) over the terminal drawer. Every split
 * is resizable; sizes and what is open are remembered in `Settings.ui.layout`. Below
 * {@link NARROW_WIDTH} the right panel floats over the thread; below {@link PHONE_WIDTH} it is
 * another window altogether ({@link PhoneFrame}).
 */
export function Frame() {
  const route = useRoute();
  const layout = useLayout();
  const width = useWindowWidth();
  const narrow = width < NARROW_WIDTH;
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

  if (width < PHONE_WIDTH)
    return (
      <PhoneFrame>
        <ErrorBoundary what="This page" resetKey={JSON.stringify(route)}>
          <Center route={route} />
        </ErrorBoundary>
      </PhoneFrame>
    );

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
    <div className="flex h-full flex-col bg-canvas text-fg">
      <ConnectionBanner />
      <div className="min-h-0 flex-1">
        <PanelGroup orientation="horizontal" onLayoutChanged={save("sidebarWidth", sidebarRef)}>
          {layout.sidebarOpen && !isBare() ? (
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
                  <Sidebar />
                </ErrorBoundary>
              </ResizablePanel>
              <PanelHandle />
            </>
          ) : null}
          <ResizablePanel id="main" minSize={360}>
            <div className="relative h-full min-w-0">
            <div className="flex h-full min-w-0 flex-col" inert={route.name === "there"}>
              <TopBar />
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
            <ErrorBoundary what="The other computer">
              <ThereArea />
            </ErrorBoundary>
            </div>
          </ResizablePanel>
        </PanelGroup>
      </div>
      <AppDialogs />
    </div>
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
