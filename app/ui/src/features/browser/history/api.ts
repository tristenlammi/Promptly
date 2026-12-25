import { getShell, type PpHistoryCall } from "@/lib/shell";

/*
 * The history, which the shell keeps on this computer (`web/history.rs`). It is for the person's
 * own eyes: nothing here may be handed to a chat.
 */

/** A page of the history that fits what is typed. */
export interface HistoryPage {
  page: number;
  url: string;
  title: string;
  score: number;
}

/** An address that begins with what is typed, without `https://www.`. */
export interface Start {
  text: string;
  url: string;
  score: number;
  visits: number;
  typed: number;
}

export interface Answer {
  /** Where the text goes by itself, when it is an address. */
  typed: string | null;
  pages: HistoryPage[];
  starts: Start[];
}

/** One visit in the list, and when, in milliseconds. */
export interface Line {
  page: number;
  at: number;
  url: string;
  title: string;
}

/** A page's visits from a moment on, up to another. */
export interface Span {
  page: number;
  from: number;
  to: number;
}

export type Keep = "never" | "7" | "90" | "365" | "forever";

/** Asks the shell. What goes wrong is the caller's to show. */
export const history = (call: PpHistoryCall): Promise<unknown> => getShell()?.web?.("history", { call }) ?? Promise.resolve(null);
