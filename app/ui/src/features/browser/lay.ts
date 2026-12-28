import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PpPane, PpWebState } from "@/lib/shell";
import { stage, useDrag } from "./drag";
import { columns, corners, outside, scaled, without, type Area } from "./geometry";
import { shown, web } from "./store";

/** The number the shell knows the start page by (`web/start.rs`). */
const START = 0xffffffff;

/** Something of the app's is open over the pages: a menu, a dialog. */
const OVER = "[data-radix-popper-content-wrapper], [role=dialog], [role=alertdialog], [data-over]";

const rectOf = (e: Element | null): Area | null => {
  const r = e?.getBoundingClientRect();
  return r && r.width > 0 && r.height > 0 ? [r.left, r.top, r.right, r.bottom] : null;
};

/**
 * Tells the shell where the pages lie and which parts of the window the app keeps. The pages
 * are the system's own windows under this one, which is see-through there; a click reaches
 * them only where this one is cut away. While a menu is open or a tab is in hand nothing is
 * cut, so that a click beside a menu closes it.
 */
export function useLay(state: PpWebState, area: React.RefObject<HTMLElement | null>, sizes: number[] | null, round: number) {
  const [box, setBox] = useState<Area>([0, 0, 0, 0]);
  const last = useRef("");
  const drag = useDrag((s) => s.id !== null);
  const settling = useDrag((s) => s.settling);

  const say = useCallback(() => {
    const at = rectOf(area.current);
    if (!at) return;
    setBox((had) => (had.every((v, i) => v === at[i]) ? had : at));
    const { tabs, sizes: own } = shown(state);
    const split = tabs.length > 1;
    const inner: Area = split ? [at[0] + 3, at[1] + 3, at[2] - 3, at[3] - 3] : at;
    const cols = columns(inner, sizes ?? own);
    const all = tabs.map((t, i) => ({ id: t.id, area: cols[i]! }));
    // Where they would be is kept still while a tab is in hand: that is what it is aimed at.
    if (!drag || settling) [stage.area, stage.panes] = [at, all];
    const vault = state.panel === "vault";
    const pop = state.panel === "site" || state.panel === "passkey" ? rectOf(document.querySelector("[data-passwords]")) : null;
    const pages = vault ? [{ id: 0, area: at }] : all.filter((p) => tabs.find((t) => t.id === p.id)?.url && !tabs.find((t) => t.id === p.id)?.trouble);
    const day = vault ? null : rectOf(area.current?.querySelector("[data-start]") ?? null);
    if (day) pages.push({ id: START, area: day });
    // The page looked at lies over the others. Until its card is there, and as it goes, only the card.
    const card = vault ? null : area.current?.querySelector("[data-peek]");
    const look = card && state.peek ? rectOf(card.querySelector("[data-peek-page]")) : null;
    stage.peek = look;
    const dpr = window.devicePixelRatio;
    const pane = (p: { id: number; area: Area }): PpPane => {
      const [l, t, r, b] = scaled(p.area, dpr);
      return { id: p.id, x: l, y: t, w: r - l, h: b - t };
    };
    const whole: Area = [0, 0, window.innerWidth, window.innerHeight];
    const over = drag || sizes !== null || document.querySelector(OVER) !== null || (!!card && !look);
    let kept: Area[] | null = null;
    // The corners a little rounder than they are cut: between the two would be nothing at all.
    if (pop) kept = [...without(whole, [pop]), ...outside(pop, 14)];
    else if (look && !over) kept = [...without(whole, [look]), ...outside(look, 11)];
    else if (!over)
      kept = [
        ...without(whole, pages.map((p) => p.area)),
        ...pages.flatMap((p) => corners(p.area, split && !vault ? 8 : round)),
        ...[...document.querySelectorAll(".br [data-grip], [data-bubble], [data-toast]")].map(rectOf).filter((r) => r !== null),
      ];
    const args = { panes: [...pages.map(pane), ...(look && state.peek ? [pane({ id: state.peek.id, area: look })] : []), ...(pop ? [pane({ id: 0, area: pop })] : [])], own: kept && kept.map((a) => scaled(a, dpr)) };
    const text = JSON.stringify(args);
    if (text === last.current) return;
    last.current = text;
    void web("lay", args);
  }, [state, area, sizes, round, drag, settling]);

  useLayoutEffect(say, [say]);
  useEffect(() => {
    let due = 0;
    const soon = () => {
      cancelAnimationFrame(due);
      due = requestAnimationFrame(say);
    };
    const size = new ResizeObserver(soon);
    if (area.current) size.observe(area.current);
    const menus = new MutationObserver(soon);
    menus.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("resize", soon);
    return () => {
      cancelAnimationFrame(due);
      size.disconnect();
      menus.disconnect();
      window.removeEventListener("resize", soon);
    };
  }, [say, area]);
  return box;
}
