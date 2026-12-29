import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";

import { useBesidePage, useIsMobile } from "@/hooks/useIsMobile";

import { ask, fitWidth, useAsk } from "./state";
import "./ask.css";

const load = () => import("./AskPanel");
const AskPanel = lazy(load);

/** Pages for people without Promptly around them, and the app's own vault. */
const NOT_HERE = /^\/(s|f|join|welcome|setup|sync|vault|passwords|dev)(\/|$)|^\/calendar\/answer\//;
/** Below this the page would be squeezed: the panel lies over its side. */
const ROOM_FOR_BOTH = 1000;

/**
 * The Ask panel's place, once for the whole of Promptly (also for an app in a
 * window of its own). Mounted from its first opening on, so that neither
 * closing it nor another page ends an answer.
 *
 * The page makes room for it: `--ask-room` on <html> is how much, and the
 * frame's sheet and board end there.
 */
export function AskHost() {
  const { pathname } = useLocation();
  const phone = useIsMobile();
  const here = !NOT_HERE.test(pathname);
  const open = useAsk((s) => s.open) && here;
  const width = useAsk((s) => s.width);
  const screen = useScreenWidth();
  const [used, setUsed] = useState(open);
  if (open && !used) setUsed(true);

  // Fetched a while after the first page, so that it opens at once.
  useEffect(() => {
    const t = window.setTimeout(() => void load().catch(() => undefined), 2500);
    return () => window.clearTimeout(t);
  }, []);

  const floats = !phone && screen < ROOM_FOR_BOTH;
  const room = open && !phone && !floats ? fitWidth(width, screen) + 10 : 0;
  const had = useRef(0);
  useEffect(() => {
    const el = document.documentElement;
    if (room) el.style.setProperty("--ask-room", `${room}px`);
    else el.style.removeProperty("--ask-room");
    useBesidePage.setState({ width: room });
    if (had.current === room) return;
    // What measured itself (a map, a sheet) is now as big as it stays. Only
    // when it changed: this also lets go of what a finger is dragging.
    const t = window.setTimeout(() => {
      had.current = room;
      window.dispatchEvent(new Event("resize"));
    }, 360);
    return () => window.clearTimeout(t);
  }, [room]);

  useEffect(() => {
    if (!here) return;
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "j") return;
      e.preventDefault();
      if (useAsk.getState().open) useAsk.getState().setOpen(false);
      else ask();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [here]);

  // On a phone the next page is what they went to see.
  useEffect(() => useAsk.getState().setTall(false), [pathname]);

  if (!used) return null;
  return (
    <Suspense fallback={open ? <aside className="ask" aria-label="Ask" data-phone={phone || undefined} style={phone ? { height: "62dvh" } : { width: fitWidth(width, screen) }} /> : null}>
      <AskPanel open={open} floats={floats} />
    </Suspense>
  );
}

function useScreenWidth(): number {
  const [w, setW] = useState(() => window.innerWidth);
  useEffect(() => {
    const on = () => setW(window.innerWidth);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return w;
}
