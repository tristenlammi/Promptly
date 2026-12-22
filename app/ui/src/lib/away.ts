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

export function isAway(): boolean {
  return away;
}

export function setAway(on: boolean): void {
  away = on;
  if (on) document.documentElement.dataset.away = "";
  else delete document.documentElement.dataset.away;
}
