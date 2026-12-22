import { getShell } from "./shell";

/** The same failure over and over (an effect that throws each second) is told once. */
const told = new Set<string>();

/**
 * Writes a failure of the page in the app's log (in the desktop app; elsewhere the browser's
 * console has it). Only what an error says and where: never put content in `where`.
 */
export function report(where: string, error: unknown, components?: string | null): void {
  console.error(where, error);
  const e = error instanceof Error ? error : null;
  const what = [`${where}: ${e ? `${e.name}: ${e.message}` : String(error)}`.slice(0, 600), e?.stack?.slice(0, 1500), components?.slice(0, 800)].filter(Boolean).join("\n");
  if (told.has(what) || told.size >= 200) return;
  told.add(what);
  getShell()?.report?.(what).catch(() => {});
}

/** Reports whatever nothing else catches. Returns the function that stops it. */
export function startReporting(): () => void {
  const onError = (e: ErrorEvent) => {
    // The browser's own note that a size changed while it was being measured; harmless.
    if (e.message?.startsWith("ResizeObserver loop")) return;
    report("uncaught", e.error ?? e.message);
  };
  const onRejection = (e: PromiseRejectionEvent) => report("unhandled promise", e.reason);
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  return () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}
