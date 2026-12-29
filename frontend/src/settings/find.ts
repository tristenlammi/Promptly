import { useEffect } from "react";
import { useLocation } from "react-router-dom";

import { anchor } from "./parts";

const PATIENCE = 6000;

/** Scrolls to the setting the address names (``#timezone``) and marks it for a
 *  moment. The page may still be loading: it waits for it, opens "More" when the
 *  setting is in there, and stops as soon as the person scrolls. */
export function useFindOnPage(page: string) {
  const { hash, key } = useLocation();
  useEffect(() => {
    const name = decodeURIComponent(hash.slice(1));
    if (!name) return;
    let done = false;
    let seen: HTMLElement | null = null;
    const until = Date.now() + PATIENCE;
    const look = () => {
      const el = document.getElementById(anchor(name)) ?? document.getElementById(name);
      if (!el) return;
      const more = el.closest<HTMLElement>('[data-more="closed"]');
      if (more) return void more.querySelector<HTMLButtonElement>(":scope > button")?.click();
      const first = seen !== el;
      el.scrollIntoView({ block: el.offsetHeight > window.innerHeight * 0.6 ? "start" : "center" });
      if (!first) return;
      seen = el;
      el.setAttribute("data-found", "");
      window.setTimeout(() => el.removeAttribute("data-found"), 1900);
      // For the keyboard and a screen reader, without the picture jumping.
      el.querySelector<HTMLElement>("button, input, select, textarea, a[href]")?.focus({ preventScroll: true });
    };
    look();
    // What stands above it may still grow, so it is looked for again for a while.
    const timer = window.setInterval(() => {
      if (done || Date.now() > until || (seen && Date.now() > until - PATIENCE + 1600)) return window.clearInterval(timer);
      look();
    }, 120);
    const stop = () => {
      if (seen) done = true;
    };
    const root = window;
    root.addEventListener("wheel", stop, { passive: true });
    root.addEventListener("touchmove", stop, { passive: true });
    root.addEventListener("keydown", stop);
    root.addEventListener("pointerdown", stop);
    return () => {
      window.clearInterval(timer);
      root.removeEventListener("wheel", stop);
      root.removeEventListener("touchmove", stop);
      root.removeEventListener("keydown", stop);
      root.removeEventListener("pointerdown", stop);
    };
  }, [hash, key, page]);
}
