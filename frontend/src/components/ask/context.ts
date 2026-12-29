import { useEffect } from "react";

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

let shown: AskPage | null = null;

/** Register what the page shows, while it is shown. */
export function useAskPage(page: AskPage | null): void {
  const key = JSON.stringify(page);
  useEffect(() => {
    const mine = JSON.parse(key) as AskPage | null;
    shown = mine;
    return () => {
      if (shown === mine) shown = null;
    };
  }, [key]);
}
