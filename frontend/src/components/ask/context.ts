import { useEffect, useState } from "react";

import { forgetPage, showPage, takeTurn } from "./page";

/** What the open page tells the Ask panel. A small reference, never the page's text. */
export interface AskPage {
  /** The app's id in the dock ("notes", "contacts"), or an open thing's kind. */
  app: string;
  /** What is open: its name to show, and what the server needs to find it. */
  open?: { name: string; ref: { kind: string; id: string } };
  /** Up to three things worth asking here, short, as the person would say them. */
  ideas?: string[];
  /** Rooms, the Porch and Passwords: the panel says it can't see this. */
  closed?: boolean;
}

/** Register what the page shows, while it is shown. A part of a page (one
 *  opened note) may call it too: the innermost one counts. The name is only
 *  for the person's own screen; the server gets `app` and `open.ref`, and each
 *  kind needs its small function there (backend/app/looking). */
export function useAskPage(page: AskPage | null): void {
  // Taken while drawing, so a part of a page always comes after the page.
  const [turn] = useState(takeTurn);
  const says = page ? JSON.stringify(page) : "";
  useEffect(() => {
    if (!says) return;
    showPage(turn, JSON.parse(says) as AskPage);
    return () => forgetPage(turn);
  }, [turn, says]);
}
