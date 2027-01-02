import { EyeOff } from "lucide-react";
import { useEffect } from "react";
import { Spinner, Toaster, TooltipProvider } from "@/components/ui";
import { ErrorBoundary } from "@/app/ErrorBoundary";
import { cn } from "@/lib/cn";
import { isMac } from "@/lib/keys/chords";
import { InHand } from "../InHand";
import { useBrowserKeys } from "../keys";
import { Stage } from "../Stage";
import { useFollowWeb, useWebStore, web } from "../store";
import { TabList } from "../TabList";
import { Address, Downloads, handle, Nav, WindowButtons } from "../TopBar";
import "../browser.css";
import "./private.css";

/** A private window: the browser alone, in one layout, always dark and with its mark in the corner. */
export function PrivateWindow() {
  const state = useFollowWeb();
  const side = useWebStore((s) => s.look.side);
  useBrowserKeys();
  useEffect(() => {
    document.documentElement.dataset.browsing = "";
    void web("theme", { on: true });
  }, []);
  const tab = state?.tabs.find((t) => t.id === state.active) ?? null;
  return (
    <TooltipProvider>
      <ErrorBoundary what="The private window">
        <div className="private flex h-full flex-col">
          <header className={cn("strip row", isMac && "mac")} style={{ height: 46 }} data-handle {...handle}>
            <span className="badge" data-handle title="Nothing you do here is kept when you close this window">
              <EyeOff className="i" />
              Private
            </span>
            <span className="gap" data-handle />
            {state ? (
              <>
                <Nav tab={tab} />
                <div className="mid" data-handle>
                  <Address tab={tab} state={state} />
                </div>
                <Downloads state={state} />
              </>
            ) : (
              <span className="sp" data-handle />
            )}
            <WindowButtons maximised={state?.maximised ?? false} />
          </header>
          {state ? (
            <main className={cn("br", "row", side, state.maximised && "large")}>
              <div className="body">
                <TabList state={state} />
                <div className="main">
                  <Stage state={state} round={10} />
                </div>
              </div>
              <InHand state={state} />
            </main>
          ) : (
            <div className="grid flex-1 place-items-center bg-canvas">
              <Spinner size="sm" label="Starting" />
            </div>
          )}
        </div>
      </ErrorBoundary>
      <Toaster />
    </TooltipProvider>
  );
}
