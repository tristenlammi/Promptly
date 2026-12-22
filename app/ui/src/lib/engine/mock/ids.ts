/** Ids and times for the mock. New ids are unique within one page load. */

let counter = 0;

/** A fresh id with a readable prefix: `turn_lq2x9k3`. */
export function newId(prefix: string): string {
  counter += 1;
  return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}`;
}

/** A short hex string, for commit ids. */
export function shortSha(): string {
  let s = "";
  for (let i = 0; i < 7; i++) s += Math.floor(Math.random() * 16).toString(16);
  return s;
}

export function now(): number {
  return Date.now();
}

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
