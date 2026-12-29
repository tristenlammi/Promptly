/** Rooms moves by script in a few places (a row changing places, a message
 *  being lifted): one easing, and nothing at all for who asked for calm. */
export const EASE = "cubic-bezier(.32,.72,0,1)";
export const POP = "cubic-bezier(.2,1.3,.4,1)";

export function calm(): boolean {
  return typeof window === "undefined" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
