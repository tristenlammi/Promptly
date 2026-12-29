import { create } from "zustand";

import type { AskPage } from "./context";

/** What the panel may know about the page that's open.
 *
 *  Two sources: what a page says itself (`useAskPage`), and, for a page that
 *  says nothing, which app its address belongs to. Rooms, the Porch and
 *  Passwords are closed by their address, whatever a page there says. */

interface Shown {
  pages: Record<number, AskPage>;
}

export const useShownPages = create<Shown>(() => ({ pages: {} }));

let turns = 0;
export const takeTurn = (): number => ++turns;

export function showPage(turn: number, page: AskPage): void {
  useShownPages.setState((s) => ({ pages: { ...s.pages, [turn]: page } }));
}

export function forgetPage(turn: number): void {
  useShownPages.setState((s) => {
    const { [turn]: _gone, ...pages } = s.pages;
    return { pages };
  });
}

const under = (path: string, base: string) => path === base || path.startsWith(`${base}/`);

const CLOSED: [string, string][] = [
  ["/rooms", "rooms"],
  ["/porch", "porch"],
  ["/passwords", "passwords"],
  ["/vault", "passwords"],
  // Projects has an Ask of its own, about that project.
  ["/projects", "projects"],
];

const APPS: [string, string][] = [
  ["/today", "today"], ["/chat", "chat"], ["/calendar", "calendar"], ["/notes", "notes"], ["/mail", "mail"], ["/photos", "photos"],
  ["/files/photos", "photos"], ["/files/trash", "trash"], ["/files/form", "forms"], ["/files", "files"], ["/forms", "forms"], ["/maps", "maps"],
  ["/places", "places"], ["/home", "home"], ["/clock", "clock"], ["/study", "study"], ["/workspaces", "workspaces"], ["/automations", "automations"],
  ["/people", "people"], ["/apps", "apps"], ["/account", "settings"], ["/admin", "settings"], ["/trash", "trash"], ["/archive", "chat"],
];

/** The page at this address, as far as the address itself says. */
export function pageOf(path: string): AskPage | null {
  const closed = CLOSED.find(([base]) => under(path, base));
  if (closed) return { app: closed[1], closed: true };
  const app = APPS.find(([base]) => under(path, base));
  return app ? { app: app[1] } : null;
}

/** What the panel is beside: the innermost page that says something, unless
 *  the address is one of the closed ones. */
export function pageNow(path: string, pages: Record<number, AskPage>): AskPage | null {
  const here = pageOf(path);
  const said = Object.keys(pages).map(Number).sort((a, b) => b - a).map((k) => pages[k]);
  if (here?.closed) return here;
  const closed = said.find((p) => p.closed);
  if (closed) return { app: closed.app, closed: true };
  return said[0] ?? here;
}

export interface AskRef {
  app: string;
  kind?: string;
  id?: string;
}

/** Which page it is: the same again after a while says the same. */
export const keyOf = (page: AskPage | null): string => (page ? [page.app, page.open?.ref.kind, page.open?.ref.id].filter(Boolean).join(":") : "");

/** What goes to the server with a question: never a name, never any text, and
 *  from a closed page nothing at all. */
export function refOf(page: AskPage | null, taken: boolean): AskRef | null {
  if (!page || page.closed || taken) return null;
  return page.open ? { app: page.app, kind: page.open.ref.kind, id: page.open.ref.id } : { app: page.app };
}
