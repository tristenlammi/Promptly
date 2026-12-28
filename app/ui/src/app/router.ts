import { useSyncExternalStore } from "react";

/**
 * Routes live in the URL hash so the app works from a file or any server path:
 *   #/                    home
 *   #/p/<project id>      a project
 *   #/p/<project id>/setup  its orchestrator, team and limits
 *   #/t/<thread id>       a thread
 *   #/plugins             the connectors every agent gets
 *   #/c/<computer>/p/<project id>, .../t/<thread id>  one on another of the person's computers
 *   #/settings/<section>  settings ("general" when left out)
 *   #/dev/components      the component gallery
 */
export type Route =
  | { name: "home" }
  | { name: "project"; projectId: string }
  | { name: "project-setup"; projectId: string }
  | { name: "thread"; threadId: string }
  | { name: "plugins" }
  | { name: "there"; computer: string; at?: { project: string } | { thread: string } }
  | { name: "settings"; section: string }
  | { name: "dev-components" };

export function parseHash(hash: string): Route {
  const path = hash.replace(/^#/, "").replace(/^\/+/, "");
  const [a, b, c, d] = path.split("/").map((s) => decodeURIComponent(s));
  if (a === "p" && b && c === "setup") return { name: "project-setup", projectId: b };
  if (a === "p" && b) return { name: "project", projectId: b };
  if (a === "t" && b) return { name: "thread", threadId: b };
  if (a === "plugins") return { name: "plugins" };
  if (a === "c" && b) return { name: "there", computer: b, ...(d && c === "p" ? { at: { project: d } } : d && c === "t" ? { at: { thread: d } } : {}) };
  if (a === "settings") return { name: "settings", section: b || "general" };
  if (a === "dev" && b === "components") return { name: "dev-components" };
  return { name: "home" };
}

/** The hash for a route, with the leading "#". Use as an `href`. */
export function href(route: Route): string {
  switch (route.name) {
    case "home":
      return "#/";
    case "project":
      return `#/p/${encodeURIComponent(route.projectId)}`;
    case "project-setup":
      return `#/p/${encodeURIComponent(route.projectId)}/setup`;
    case "thread":
      return `#/t/${encodeURIComponent(route.threadId)}`;
    case "plugins":
      return "#/plugins";
    case "there": {
      const at = !route.at ? "" : "project" in route.at ? `/p/${encodeURIComponent(route.at.project)}` : `/t/${encodeURIComponent(route.at.thread)}`;
      return `#/c/${encodeURIComponent(route.computer)}${at}`;
    }
    case "settings":
      return `#/settings/${encodeURIComponent(route.section)}`;
    case "dev-components":
      return "#/dev/components";
  }
}

/** Goes to a route. `replace` keeps it out of the back history. */
export function navigate(route: Route, { replace = false }: { replace?: boolean } = {}): void {
  const target = href(route);
  if (window.location.hash === target) return;
  if (replace) {
    const url = new URL(window.location.href);
    url.hash = target;
    window.history.replaceState(null, "", url);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  } else {
    window.location.hash = target;
  }
}

let cachedHash: string | null = null;
let cachedRoute: Route = { name: "home" };

function current(): Route {
  const h = window.location.hash;
  if (h !== cachedHash) {
    cachedHash = h;
    cachedRoute = parseHash(h);
  }
  return cachedRoute;
}

function subscribe(cb: () => void) {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
}

/** The current route. */
export function useRoute(): Route {
  return useSyncExternalStore(subscribe, current, current);
}
