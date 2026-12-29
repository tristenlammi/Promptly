import { useEffect, type ReactNode } from "react";
import { AppDialogs, Sidebar } from "@/features/sidebar";
import { ListKeys } from "@/features/sidebar/going";
import { ThereArea } from "@/features/there";
import { isBare } from "@/lib/away";
import { ConnectionBanner } from "./ConnectionBanner";
import { ErrorBoundary } from "./ErrorBoundary";
import { setLayout, useLayout } from "./layout";
import { RightPanel } from "./RightPanel";
import { href, useRoute } from "./router";
import { TopBar } from "./TopBar";

/**
 * The window on a phone: one thing at a time. The conversation fills it; the project list comes
 * in from the left and the side panel covers it, each until it is closed or something is chosen.
 */
export function PhoneFrame({ children }: { children: ReactNode }) {
  const layout = useLayout();
  const route = useRoute();
  const at = href(route);
  useEffect(() => {
    setLayout({ sidebarOpen: false, rightOpen: false });
  }, [at]);

  return (
    <div className="flex h-full flex-col bg-canvas text-fg">
      <ConnectionBanner />
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div className="flex h-full min-w-0 flex-col" inert={(layout.sidebarOpen && !isBare()) || layout.rightOpen ? true : undefined}>
          <TopBar />
          <main className="relative min-h-0 flex-1 bg-canvas">{children}</main>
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
      <AppDialogs />
    </div>
  );
}
