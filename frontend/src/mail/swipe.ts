/** What a swipe on a row would do, for how far the finger is. */
export type SwipeAct = "done" | "later" | "delete";

/** From here letting go does it. */
export const ACTS_AT = 0.26;
/** From here a swipe to the left deletes. */
export const FAR_AT = 0.6;
/** Before this it could still be a scroll or a tap. */
export const STARTS_AT = 14;

export function swipeAct(dx: number, width: number, left: "later" | "delete"): { act: SwipeAct; hot: boolean } {
  const share = width > 0 ? Math.abs(dx) / width : 0;
  const act: SwipeAct = dx > 0 ? "done" : share > FAR_AT ? "delete" : left;
  return { act, hot: share > ACTS_AT };
}

/** Sideways, up and down, or not sure yet. */
export function swipeWay(dx: number, dy: number): "side" | "scroll" | null {
  if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) return "scroll";
  return Math.abs(dx) >= STARTS_AT ? "side" : null;
}
