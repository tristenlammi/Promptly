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

/** Register what the page shows, while it is shown. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function useAskPage(_page: AskPage | null): void {}
