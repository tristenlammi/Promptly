/**
 * Whether a finger is what this screen is worked with: no pointer that hovers. The styles have
 * the same question in `styles/touch.css`; this is for what styles cannot decide. Asked once:
 * it does not change while a page is open.
 */
export const isTouch: boolean =
  typeof window !== "undefined" && !!window.matchMedia?.("(hover: none) and (pointer: coarse)").matches;
