import { flushSync } from "react-dom";

import { prefersReducedMotion } from "@/components/shared/usePresence";

/*
 * The face that glides from the list onto the page, and back. The browser
 * does the moving (a view transition): the old picture's face and the new
 * one's get the same name, ``contacts.css`` says how. Without that in the
 * browser, or with reduced motion, the page is simply there.
 */

type Start = (change: () => void) => { finished: Promise<void> };

const NAME = "ct-face";
let running = 0;

/** Is some of it on screen? A face that would fly in from far off is worse than none. */
function onScreen(el: HTMLElement | null | undefined): el is HTMLElement {
  if (!el?.isConnected || (typeof el.checkVisibility === "function" && !el.checkVisibility({ visibilityProperty: true }))) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
}

export function glide(change: () => void, from: () => HTMLElement | null | undefined, to: () => HTMLElement | null | undefined): void {
  const start = (document as Document & { startViewTransition?: Start }).startViewTransition;
  if (!start || prefersReducedMotion()) return change();
  const root = document.documentElement;
  const name = (el: HTMLElement | null | undefined, on: boolean) => el?.style.setProperty("view-transition-name", on ? NAME : "none");
  const old = from();
  const moves = onScreen(old);
  if (moves) name(old, true);
  running += 1;
  root.dataset.ctGlide = "";
  let next: HTMLElement | null | undefined;
  void start
    .call(document, () => {
      name(old, false);
      flushSync(change);
      next = to();
      if (moves && onScreen(next)) name(next, true);
    })
    .finished.catch(() => undefined)
    .finally(() => {
      name(next, false);
      running -= 1;
      if (!running) delete root.dataset.ctGlide;
    });
}
