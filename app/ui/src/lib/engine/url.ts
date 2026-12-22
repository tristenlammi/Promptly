import "@/lib/shell";

/**
 * Where the engine's socket is, in order: what the desktop shell injected
 * (`window.__PP_ENGINE__`), the `?engine=` query parameter, `VITE_ENGINE_URL`.
 * `null` when none says.
 */
export function resolveEngineUrl(win: Pick<Window, "__PP_ENGINE__" | "location"> = window): string | null {
  const injected = win.__PP_ENGINE__?.url;
  if (injected) return injected;
  const fromQuery = new URLSearchParams(win.location.search).get("engine");
  if (fromQuery) return fromQuery;
  const fromEnv = import.meta.env.VITE_ENGINE_URL as string | undefined;
  return fromEnv || null;
}

/** True inside the desktop shell (it injects the engine's address). */
export function inDesktopShell(): boolean {
  return typeof window !== "undefined" && window.__PP_ENGINE__ !== undefined;
}

/** True when the app should run against the in-browser mock engine. */
export function wantsMock(): boolean {
  if (import.meta.env.MODE === "mock") return true;
  return new URLSearchParams(window.location.search).has("mock");
}
