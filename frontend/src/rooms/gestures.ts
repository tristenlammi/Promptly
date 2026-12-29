/**
 * The three gestures on a message, for the whole chat at once: swipe to the
 * right to answer, tap twice for a heart, hold to lift it. One tap shows when
 * it was sent. With a mouse a click and a double click do the same, and the
 * right button lifts. Nothing is drawn again while a finger moves: the message itself
 * is moved, sixty times a second also on a cheap phone.
 */
import { calm, EASE, POP } from "./motion";

export const HOLD_MS = 380;
const TAP_AGAIN_MS = 280;
/** A finger this far has begun something; this far, letting go answers. */
const BEGUN_PX = 9;
const ANSWER_PX = 44;
const MOST_PX = 76;

export interface GestureActions {
  onReply: (id: string) => void;
  onHeart: (id: string, at: { x: number; y: number }) => void;
  onLift: (id: string, el: HTMLElement) => void;
  onTap: (row: HTMLElement) => void;
  /** Answering is possible here. */
  canReply: () => boolean;
}

/** How far the message goes with a finger that moved ``dx``: it holds back. */
export function pull(dx: number): number {
  return Math.max(0, Math.min(MOST_PX, dx * 0.7));
}
/** Is this a swipe to the side, or somebody scrolling? */
export function sideways(dx: number, dy: number): boolean {
  return dx > BEGUN_PX && Math.abs(dx) > Math.abs(dy) * 1.5;
}

const OWN = "[data-no-press],textarea,input,select,.rm-rx";

export function watchGestures(root: HTMLElement, act: GestureActions): () => void {
  let row: HTMLElement | null = null;
  let box: HTMLElement | null = null;
  let id = "";
  let pointer = -1;
  let x = 0;
  let y = 0;
  let moved = 0;
  let state: "idle" | "down" | "swipe" | "held" | "scroll" = "idle";
  let hold = 0;
  let arrow: HTMLElement | null = null;
  let ready = false;
  let lastTap = { id: "", at: 0 };
  let tap = 0;
  let swallow = 0;
  let mouse = false;

  const stop = () => {
    window.clearTimeout(hold);
    hold = 0;
  };
  const back = () => {
    const el = box;
    if (el && moved) {
      const from = el.style.transform;
      el.style.transform = "";
      if (!calm()) el.animate([{ transform: from }, { transform: "none" }], { duration: 260, easing: EASE });
    }
    arrow?.remove();
    arrow = null;
    moved = 0;
    ready = false;
  };
  const reset = () => {
    stop();
    back();
    state = "idle";
    pointer = -1;
  };

  const down = (e: PointerEvent) => {
    mouse = e.pointerType === "mouse";
    if (state !== "idle") return reset();
    if (e.pointerType === "mouse" || !e.isPrimary) return;
    const t = e.target as HTMLElement;
    const el = t.closest<HTMLElement>("[data-w]");
    row = t.closest<HTMLElement>("[data-id]");
    if (!row || !el || t.closest(OWN)) return;
    box = el;
    id = row.dataset.id!;
    pointer = e.pointerId;
    x = e.clientX;
    y = e.clientY;
    state = "down";
    stop();
    hold = window.setTimeout(() => {
      if (state !== "down" || !box) return;
      state = "held";
      swallow = Date.now() + 800;
      navigator.vibrate?.(10);
      act.onLift(id, box);
    }, HOLD_MS);
  };

  const move = (e: PointerEvent) => {
    if (e.pointerId !== pointer || (state !== "down" && state !== "swipe")) return;
    const dx = e.clientX - x;
    const dy = e.clientY - y;
    if (state === "down") {
      if (Math.abs(dx) < BEGUN_PX && Math.abs(dy) < BEGUN_PX) return;
      stop();
      if (!sideways(dx, dy) || !act.canReply() || !box) {
        state = "scroll";
        return;
      }
      state = "swipe";
      try {
        root.setPointerCapture(pointer);
      } catch {
        /* goes on without */
      }
      arrow = document.createElement("span");
      arrow.className = "rm-swipe";
      arrow.setAttribute("aria-hidden", "true");
      arrow.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14 4 9l5-5"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/></svg>';
      box.parentElement?.appendChild(arrow);
      arrow.style.top = `${box.offsetTop + box.offsetHeight / 2}px`;
    }
    moved = pull(dx);
    box!.style.transform = `translate3d(${moved}px,0,0)`;
    const k = Math.min(1, moved / ANSWER_PX);
    if (arrow) {
      arrow.style.opacity = String(k);
      arrow.style.transform = `scale(${0.5 + k / 2})`;
    }
    if (moved >= ANSWER_PX !== ready) {
      ready = !ready;
      if (ready) navigator.vibrate?.(8);
    }
  };

  const up = (e: PointerEvent) => {
    if (e.pointerId !== pointer) return;
    stop();
    if (state === "swipe") {
      swallow = Date.now() + 400;
      const answer = ready;
      const which = id;
      reset();
      if (answer) act.onReply(which);
      return;
    }
    const was = state;
    reset();
    if (was !== "down" || !row) return;
    // Something in it that a tap belongs to (a picture, a link, a vote).
    if ((e.target as HTMLElement).closest("a,button,video,audio,[role=slider]")) return;
    const now = Date.now();
    if (lastTap.id === id && now - lastTap.at < TAP_AGAIN_MS) {
      window.clearTimeout(tap);
      lastTap = { id: "", at: 0 };
      act.onHeart(id, { x: e.clientX, y: e.clientY });
      return;
    }
    lastTap = { id, at: now };
    const here = row;
    window.clearTimeout(tap);
    tap = window.setTimeout(() => act.onTap(here), TAP_AGAIN_MS);
  };

  const click = (e: MouseEvent) => {
    // The click that a hold or a swipe leaves behind isn't one.
    if (Date.now() < swallow) {
      swallow = 0;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-lift]");
    if (btn) {
      const r = btn.closest<HTMLElement>("[data-id]");
      const w = btn.closest<HTMLElement>("[data-w]");
      if (r && w) act.onLift(r.dataset.id!, w);
      return;
    }
    if (!mouse || e.button !== 0) return;
    const t = e.target as HTMLElement;
    const r = t.closest<HTMLElement>("[data-id]");
    if (!r || !t.closest("[data-w]") || t.closest(OWN) || t.closest("a,button,video,audio,[role=slider]")) return;
    window.clearTimeout(tap);
    if (e.detail === 2) {
      window.getSelection()?.removeAllRanges();
      act.onHeart(r.dataset.id!, { x: e.clientX, y: e.clientY });
      return;
    }
    // Words being marked aren't a click.
    tap = window.setTimeout(() => (window.getSelection()?.toString() ?? "") === "" && act.onTap(r), TAP_AGAIN_MS);
  };

  const menu = (e: MouseEvent) => {
    const t = e.target as HTMLElement;
    const w = t.closest<HTMLElement>("[data-w]");
    const r = t.closest<HTMLElement>("[data-id]");
    if (!w || !r || t.closest("textarea,input,.rm-rx")) return;
    // Words you've marked, or a link, next to a mouse: the browser's own menu.
    const touch = (e as PointerEvent).pointerType === "touch";
    if (!touch && (t.closest("a[href]") || (window.getSelection()?.toString() ?? "") !== "")) return;
    e.preventDefault();
    if (state === "held" || state === "down" || Date.now() < swallow) return;
    act.onLift(r.dataset.id!, w);
  };

  root.addEventListener("pointerdown", down);
  root.addEventListener("pointermove", move);
  root.addEventListener("pointerup", up);
  root.addEventListener("pointercancel", reset);
  root.addEventListener("click", click, true);
  root.addEventListener("contextmenu", menu);
  root.addEventListener("scroll", stop, { passive: true });
  return () => {
    reset();
    window.clearTimeout(tap);
    root.removeEventListener("pointerdown", down);
    root.removeEventListener("pointermove", move);
    root.removeEventListener("pointerup", up);
    root.removeEventListener("pointercancel", reset);
    root.removeEventListener("click", click, true);
    root.removeEventListener("contextmenu", menu);
    root.removeEventListener("scroll", stop);
  };
}

/** The heart that rises where you tapped twice. */
export function heartAt({ x, y }: { x: number; y: number }) {
  if (calm()) return;
  const el = document.createElement("span");
  el.className = "rm-heart";
  el.textContent = "❤️";
  el.setAttribute("aria-hidden", "true");
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
  document.body.appendChild(el);
  el.animate(
    [
      { transform: "translate(-50%,-50%) scale(0)", opacity: 1 },
      { transform: "translate(-50%,-60%) scale(1.25)", opacity: 1, offset: 0.4, easing: POP },
      { transform: "translate(-50%,-150%) scale(.9)", opacity: 0 },
    ],
    { duration: 700, easing: "ease-out" },
  ).finished.then(
    () => el.remove(),
    () => el.remove(),
  );
}
