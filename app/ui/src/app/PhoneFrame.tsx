import { useEffect, type ReactNode } from "react";
import { AppDialogs, Sidebar } from "@/features/sidebar";
import { ListKeys } from "@/features/sidebar/going";
import { ThereArea } from "@/features/there";
import { isBare } from "@/lib/away";
import { useProjects } from "@/stores";
import { ConnectionBanner } from "./ConnectionBanner";
import { hasDock } from "./dockPrefs";
import { ErrorBoundary } from "./ErrorBoundary";
import { setLayout, useLayout } from "./layout";
import { PhoneBar } from "./PhoneBar";
import { RightPanel } from "./RightPanel";
import { href, useRoute, type Route } from "./router";
import { TopBar } from "./TopBar";

/** Where a message box lies in the bar's place, or is about to. */
const TALKS: Route["name"][] = ["thread", "project", "there"];

/**
 * The window on a phone: one thing at a time, with Promptly's bar under it. In a chat the message
 * box has the bar's place, and the way back is at the top. The side panel covers the page until it
 * is closed. On another device the page around this one has the bar.
 */
export function PhoneFrame({ children }: { children: ReactNode }) {
  const layout = useLayout();
  const route = useRoute();
  const at = href(route);
  const { projects, status } = useProjects();
  // The first visit is one thing at a time: the agents and a folder.
  const first = status === "ready" && projects.length === 0 && route.name === "home";
  const bar = hasDock() && !TALKS.includes(route.name);
  useEffect(() => {
    setLayout({ sidebarOpen: false, rightOpen: false });
  }, [at]);

  return (
    <div className="relative flex h-full flex-col bg-canvas text-fg">
      <ConnectionBanner />
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div className="flex h-full min-w-0 flex-col" inert={(layout.sidebarOpen && !isBare()) || layout.rightOpen ? true : undefined}>
          {/* The pages of the bar say themselves what they are. */}
          {bar ? null : <TopBar />}
          <main key={bar ? "page" : "chat"} className={bar ? "ph-page" : "relative min-h-0 flex-1 bg-canvas"} data-home={route.name === "home" || undefined}>
            {children}
          </main>
        </div>
        <ErrorBoundary what="The other computer">
          <ThereArea />
        </ErrorBoundary>
        {layout.rightOpen ? (
          <div className="absolute inset-0 z-30 bg-canvas animate-fade-in">
            <ErrorBoundary what="This panel" resetKey={at}>
              <RightPanel />
            </ErrorBoundary>
          </div>
        ) : null}
        {layout.sidebarOpen && !isBare() ? (
          <>
            <div className="absolute inset-0 z-30 bg-backdrop/40 animate-fade-in" onClick={() => setLayout({ sidebarOpen: false })} aria-hidden />
            <div
              className="absolute inset-y-0 left-0 z-40 w-[min(340px,88%)] border-r border-border shadow-lg animate-fade-in"
              onKeyDown={(e) => {
                if (e.key === "Escape") setLayout({ sidebarOpen: false });
              }}
            >
              <ErrorBoundary what="The project list">
                <Sidebar />
              </ErrorBoundary>
            </div>
          </>
        ) : null}
      </div>
      {layout.sidebarOpen || isBare() ? null : <ListKeys />}
      {bar && !first ? <PhoneBar /> : null}
      <AppDialogs />
    </div>
  );
}
