import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/app/App";
import { ErrorBoundary } from "@/app/ErrorBoundary";
import { setEngine, type EngineClient } from "@/lib/engine";
import { report } from "@/lib/report";
import { startSync } from "@/stores";
import "@/styles/index.css";

/** Draws the app over an engine, wherever that is. */
export function boot(engine: EngineClient): void {
  setEngine(engine);
  startSync(engine);
  engine.connect();
  const root = document.getElementById("root");
  if (!root) throw new Error("No #root element.");
  createRoot(root, {
    // Told here and not by `window`: React keeps what a boundary caught to itself.
    onCaughtError: (e, info) => report("drawing", e, info.componentStack),
    onUncaughtError: (e, info) => report("drawing, uncaught", e, info.componentStack),
  }).render(
    <StrictMode>
      <ErrorBoundary what="The app">
        <App />
      </ErrorBoundary>
    </StrictMode>,
  );
}
