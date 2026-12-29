/**
 * A page grows out of what was pressed, and goes back into the dock: the same movement as on
 * the Promptly side (`frontend/src/components/frame/grow.ts`). Only `transform` and `opacity`,
 * so nothing is laid out or painted on the way.
 */
export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

const still = () => typeof matchMedia !== "function" || matchMedia("(prefers-reduced-motion: reduce)").matches;
const canMove = (e: HTMLElement) => typeof e.animate === "function" && !still();

let pressed: { box: Box; at: number } | null = null;

/** Called for every press on the start page and in the dock. */
export function rememberPress(target: EventTarget | null): void {
  const at = (target as HTMLElement | null)?.closest?.<HTMLElement>("[data-grow], [data-dock]");
  if (at) pressed = { box: (at.querySelector(".dk-face") ?? at).getBoundingClientRect(), at: performance.now() };
}

/** Where a page goes back into: its project's icon, else the middle of the dock. */
function dockBox(id: string | null): Box {
  const icon = id ? document.querySelector(`[data-dock="${CSS.escape(id)}"] .dk-face`)?.getBoundingClientRect() : undefined;
  return icon?.width ? icon : { left: window.innerWidth / 2 - 90, top: window.innerHeight - 80, width: 180, height: 60 };
}

const small = (page: Box, box: Box) => `translate(${box.left - page.left}px, ${box.top - page.top}px) scale(${box.width / page.width}, ${box.height / page.height})`;

/** The page comes out of what was just pressed, or up from the dock. */
export function growIn(page: HTMLElement): void {
  const box = pressed && performance.now() - pressed.at < 1500 ? pressed.box : dockBox(null);
  pressed = null;
  if (!canMove(page)) return;
  const to = page.getBoundingClientRect();
  if (!to.width) return;
  page.style.transformOrigin = "0 0";
  page.animate([{ transform: small(to, box), opacity: 0.25 }, { opacity: 1, offset: 0.45 }, { transform: "none", opacity: 1 }], { duration: 380, easing: "cubic-bezier(.2,.85,.2,1)" });
}

/** What is left of a page goes back to its place in the dock. Calls `done` when it is there. */
export function shrinkAway(ghost: HTMLElement, id: string | null, done: () => void): void {
  if (!canMove(ghost)) return done();
  const at = ghost.getBoundingClientRect();
  ghost.style.transformOrigin = "0 0";
  const a = ghost.animate([{ transform: "none", opacity: 0.8 }, { opacity: 0.6, offset: 0.5 }, { transform: small(at, dockBox(id)), opacity: 0 }], { duration: 280, easing: "cubic-bezier(.3,.7,.2,1)", fill: "forwards" });
  a.onfinish = done;
  a.oncancel = done;
}
