import { lazy, Suspense, useEffect, type ReactNode } from "react";
import { Spinner, Toaster, TooltipProvider } from "@/components/ui";
import { CommandPalette } from "@/features/palette";
import { BehindPreviews } from "@/features/preview";
import { promptly, Sides, usePromptlyStore, useProjectsOn } from "@/features/promptly";
import { SettingsPage } from "@/features/settings";
import { useFollowUpdates } from "@/features/updates";
import { followThere } from "@/features/there";
import { isAway, isBare } from "@/lib/away";
import { tell } from "@/lib/engine/frame";
import { installKeyListener } from "@/lib/keys";
import { useHolds } from "@/lib/windows";
import { useConnectionStore } from "@/stores/connection";
import { useSettingsStore } from "@/stores/settings";
import { AppCommands } from "./AppCommands";
import { ConnectionBanner } from "./ConnectionBanner";
import { useCurrentProjectId, useCurrentThreadId } from "./context";
import { ErrorBoundary } from "./ErrorBoundary";
import { Frame } from "./Frame";
import { useRoute } from "./router";
import { ThemeController } from "./ThemeController";

const DevComponents = lazy(() => import("./dev/DevComponents"));

/** The whole UI. Expects the engine client to be set and sync started (see main.tsx). */
export function App() {
  const route = useRoute();
  useEffect(() => installKeyListener(), []);
  return (
    <TooltipProvider>
      <ThemeController />
      <AppCommands />
      {route.name === "dev-components" ? (
        <Suspense fallback={<Splash />}>
          <DevComponents />
        </Suspense>
      ) : (
        <Sides>
          <Ready>
            <Page />
          </Ready>
        </Sides>
      )}
      <Toaster />
    </TooltipProvider>
  );
}

/** Projects, or only the app's settings: while it is turned off or in another window, and when they
 *  were opened from another side. */
function Page() {
  useFollowUpdates();
  const on = useProjectsOn();
  const here = useHolds("projects");
  const route = useRoute();
  const waiting = usePromptlyStore((s) => s.state === null) && !!promptly();
  const alone = usePromptlyStore((s) => s.alone !== null) && route.name === "settings";
  const listing = on && here && !waiting;
  useEffect(() => (listing ? followThere() : undefined), [listing]);
  // Gone somewhere else, by a notification say: the next visit is a new one.
  useEffect(() => {
    if (route.name !== "settings") usePromptlyStore.setState({ alone: null });
  }, [route.name]);
  // Which of the two it is comes a moment after the page.
  if (waiting) return <Splash />;
  if (!on || !here || alone)
    return (
      <div className="fr">
        <ConnectionBanner />
        <div className="fr-stage">
          <section className="fr-sheet">
            <ErrorBoundary what="The settings" resetKey={JSON.stringify(route)}>
              <SettingsPage section={route.name === "settings" ? route.section : "general"} />
            </ErrorBoundary>
          </section>
        </div>
      </div>
    );
  return (
    <>
      <Frame />
      {isAway() ? null : <BehindPreviews />}
      {isBare() ? <TellAt /> : null}
      <CommandPalette />
    </>
  );
}

/** The list around this page marks what is open in it. */
function TellAt() {
  const project = useCurrentProjectId();
  const thread = useCurrentThreadId();
  useEffect(() => {
    if (project || thread) tell({ pp: "at", project, thread });
  }, [project, thread]);
  return null;
}

/** Waits for the settings (they hold the layout) before drawing the frame. */
function Ready({ children }: { children: ReactNode }) {
  const settingsStatus = useSettingsStore((s) => s.status);
  const conn = useConnectionStore((s) => s.state);
  const everOpened = useConnectionStore((s) => s.everOpened);
  if (settingsStatus === "ready" || settingsStatus === "error") return <>{children}</>;
  if (!everOpened && conn.status === "closed")
    return (
      <div className="flex h-full flex-col">
        <ConnectionBanner />
        <Splash text="Waiting for the engine…" />
      </div>
    );
  return <Splash />;
}

function Splash({ text = "Starting…" }: { text?: string }) {
  return (
    <div className="flex h-full flex-1 items-center justify-center gap-2 text-sm text-fg-subtle">
      <Spinner size="sm" label={text} />
      {text}
    </div>
  );
}
