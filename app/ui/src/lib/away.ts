/**
 * Whether this page is Projects opened from another device (a phone, through the person's
 * Promptly), and not at the computer the work is on. Set once, before anything is drawn.
 *
 * What only makes sense at the computer is left out then: terminals, the preview, the
 * settings, adding a project. The engine refuses those from away in any case
 * (`crates/engine/src/away.rs`); here they are just not offered.
 */

export type AwayTheme = "light" | "dark";

let away = false;
/** Only the open project: the list, and the way back to it, are the page's around this one. */
let bare = false;
/** What the computer the work is on is called, where that is worth saying. */
let on: string | null = null;

export const isBare = (): boolean => bare;
export const computerName = (): string | null => on;
/** The computer the work is on, in a sentence ("at …", "on …"). */
export const theComputer = (): string => on ?? "your computer";
export function setPlace(isBare: boolean, name: string | null): void {
  bare = isBare;
  on = name;
}

export function isAway(): boolean {
  return away;
}

export function setAway(on: boolean): void {
  away = on;
  if (on) document.documentElement.dataset.away = "";
  else delete document.documentElement.dataset.away;
}
