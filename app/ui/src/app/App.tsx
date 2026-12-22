import { lazy, Suspense, useEffect, type ReactNode } from "react";
import { Spinner, Toaster, TooltipProvider } from "@/components/ui";
import { CommandPalette } from "@/features/palette";
import { Sides } from "@/features/promptly";
import { installKeyListener } from "@/lib/keys";
import { useConnectionStore } from "@/stores/connection";
import { useSettingsStore } from "@/stores/settings";
import { AppCommands } from "./AppCommands";
import { ConnectionBanner } from "./ConnectionBanner";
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
            <Frame />
            <CommandPalette />
          </Ready>
        </Sides>
      )}
      <Toaster />
    </TooltipProvider>
  );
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
