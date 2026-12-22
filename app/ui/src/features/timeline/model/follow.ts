/**
 * Stick to the bottom: while the person is at the bottom the timeline follows new content;
 * the moment they scroll up it stops, and a pill counts what arrived since. Pure, so the
 * rules can be tested without a browser.
 */

/** How close to the end still counts as "at the bottom", in pixels. */
export const BOTTOM_SLACK = 24;

export interface ScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

export function distanceFromBottom(m: ScrollMetrics): number {
  return Math.max(0, m.scrollHeight - m.clientHeight - m.scrollTop);
}

export function isAtBottom(m: ScrollMetrics, slack = BOTTOM_SLACK): boolean {
  return distanceFromBottom(m) <= slack;
}

export interface FollowState {
  following: boolean;
  /** How many top-level items there were when following stopped (for "N new"). */
  seenCount: number;
}

export type FollowEvent =
  /** The scroll position changed. `byPerson` is true when a wheel, touch, key or scrollbar
   *  drag caused it, false when the code (or the browser clamping) did. */
  | { type: "scroll"; atBottom: boolean; byPerson: boolean; itemCount: number }
  /** The person scrolled up with the wheel or a key: stop at once, before the scroll lands. */
  | { type: "person-up"; itemCount: number }
  /** "Jump to latest", or a new thread was opened. */
  | { type: "jump"; itemCount: number };

export function initialFollow(itemCount: number): FollowState {
  return { following: true, seenCount: itemCount };
}

export function follow(state: FollowState, ev: FollowEvent): FollowState {
  switch (ev.type) {
    case "jump":
      return { following: true, seenCount: ev.itemCount };
    case "person-up":
      return state.following ? { following: false, seenCount: ev.itemCount } : state;
    case "scroll":
      if (ev.atBottom) return state.following ? state : { following: true, seenCount: ev.itemCount };
      // Only the person can make it stop following: content that grows, a row measured
      // taller, the browser clamping after a collapse, all leave it following.
      if (ev.byPerson && state.following) return { following: false, seenCount: ev.itemCount };
      return state;
  }
}

/** How many top-level items arrived since following stopped. */
export function unseenCount(state: FollowState, itemCount: number): number {
  return state.following ? 0 : Math.max(0, itemCount - state.seenCount);
}

/** Keys that scroll the timeline up when it (or something in it) has focus. */
export const UP_KEYS: ReadonlySet<string> = new Set(["ArrowUp", "PageUp", "Home"]);
