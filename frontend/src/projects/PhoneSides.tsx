import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";

import { cn } from "@/utils/cn";

import { useOpenComputers } from "./computers";
import { holdStrip, useSwitchOn } from "./phoneBrowser";
import { SidesSwitch } from "./SidesSwitch";

/** The strip's height with its line, as `SWITCH` in the browser's Screen.kt. */
const HIGH = 48;
/** Pages that fill the phone themselves. The menu has the switch there. */
const WHOLE = /^\/(maps|rooms)(\/|$)/;

/** In the Android app, on top of Promptly's pages: the switch, where the browser beside it has the
 *  same one. */
export function PhoneSides() {
  const { pathname } = useLocation();
  return useSwitchOn() && !WHOLE.test(pathname) ? <Strip key={pathname} /> : null;
}

function Strip() {
  const { computers } = useOpenComputers();
  const typing = useTyping();
  const [away, setAway] = useAway();
  useEffect(holdStrip, []);
  return (
    <div
      onFocusCapture={() => setAway(false)}
      style={{ height: HIGH, marginTop: typing || away ? -HIGH : 0 }}
      // Behind the keyboard's own movement nobody sees it go, so it does so at once.
      className={cn("flex shrink-0 items-center border-b border-[var(--border)] bg-[var(--surface)] px-2", !typing && "transition-[margin] duration-150 ease-out motion-reduce:transition-none")}
    >
      <SidesSwitch side="promptly" projects={computers.length > 0} className="w-full" />
    </div>
  );
}

/** Something is being typed and the phone's keyboard is up: the page needs every line it has. */
export function useTyping(): boolean {
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    const vv = window.visualViewport;
    let width = window.innerWidth;
    let whole = window.innerHeight;
    // The keyboard makes the window itself lower (interactive-widget in index.html), or only what is seen of it.
    const look = () => {
      if (window.innerWidth !== width) {
        width = window.innerWidth;
        whole = 0;
      }
      whole = Math.max(whole, window.innerHeight);
      const at = document.activeElement as HTMLElement | null;
      const field = !!at && (at.isContentEditable || /^(INPUT|TEXTAREA|IFRAME)$/.test(at.tagName));
      setTyping(field && whole - (vv?.height ?? window.innerHeight) * (vv?.scale ?? 1) > 140);
    };
    look();
    const on = vv ?? window;
    on.addEventListener("resize", look);
    return () => on.removeEventListener("resize", look);
  }, []);
  return typing;
}

/** Away while the page is scrolled down with a finger, back on the way up, as the browser's bars. */
function useAway(): [boolean, (v: boolean) => void] {
  const [away, set] = useState(false);
  const now = useRef(false);
  const change = useRef((v: boolean) => {
    now.current = v;
    set(v);
  }).current;
  useEffect(() => {
    const last = new WeakMap<Element, number>();
    let gone = 0;
    let touched = 0;
    let quiet = 0;
    const touch = () => void (touched = performance.now());
    const scroll = (e: Event) => {
      const el = e.target === document ? document.scrollingElement : (e.target as Element);
      if (!(el instanceof HTMLElement) || el.clientHeight < window.innerHeight / 2) return;
      const t = performance.now();
      const top = el.scrollTop;
      const by = top - (last.get(el) ?? top);
      last.set(el, top);
      if (top <= 0 && now.current) return change(false);
      // A chat that follows its answer down, or the page growing by the strip's own height, is no one's finger.
      if (t - touched > 1500 || t < quiet || el.scrollHeight - el.clientHeight < HIGH * 4) return void (gone = 0);
      gone = by > 0 === gone > 0 ? gone + by : by;
      const next = gone > 32 && top > HIGH ? true : gone < -24 ? false : now.current;
      if (next === now.current) return;
      gone = 0;
      quiet = t + 250;
      change(next);
    };
    const opts = { capture: true, passive: true } as const;
    document.addEventListener("scroll", scroll, opts);
    document.addEventListener("touchmove", touch, opts);
    return () => {
      document.removeEventListener("scroll", scroll, opts);
      document.removeEventListener("touchmove", touch, opts);
    };
  }, [change]);
  return [away, change];
}
