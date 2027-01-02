import { useEffect } from "react";
import { isMac } from "@/lib/keys/chords";
import { openClear, toggleHistory } from "./history/open";
import { find } from "./FindBar";
import { endPeek } from "./Peek";
import { openPrivate, setLook, star, useWebStore, web } from "./store";

/** Does what a shortcut of the browser's says. In a page the shell sees it (`web/view.rs`). */
function act(what: string) {
  const { state } = useWebStore.getState();
  if (!state) return;
  if (state.peek) {
    if (what === "close" || what === "peek-end") return endPeek();
    // They are about the page that lies under it.
    if (what.startsWith("find")) return;
  }
  const step = (by: number) => {
    const at = state.tabs.findIndex((t) => t.id === state.active);
    const to = state.tabs[(at + by + state.tabs.length) % state.tabs.length];
    if (to) void web("select", { id: to.id });
  };
  const nth = /^tab-(\d)$/.exec(what)?.[1];
  if (nth) {
    // Ctrl+9 is the last one, as in every browser.
    const to = nth === "9" ? state.tabs[state.tabs.length - 1] : state.tabs[Number(nth) - 1];
    if (to) void web("select", { id: to.id });
  } else if (what === "new" || what === "close" || what === "reopen") void web(what);
  else if (what === "bookmark") void star();
  else if (what === "next") step(1);
  else if (what === "previous") step(-1);
  else if (what === "address") askAddress();
  else if (what === "find") find("open");
  else if (what === "find-on") find("on");
  else if (what === "find-back") find("back");
  else if (what === "zoom-in" || what === "zoom-out") void web("zoom", { on: what === "zoom-in" });
  else if (what === "zoom-reset") void web("zoom");
  else if (what === "chat") toggleChat();
  else if (what === "private") openPrivate();
  else if (what === "profiles" && state.profile) {
    window.focus();
    useWebStore.setState((s) => ({ profiles: !s.profiles }));
  } else if (what.startsWith("profile-") && state.profile?.list[Number(what.slice(8)) - 1]) void web("profile", { at: Number(what.slice(8)) - 1 });
  else if (state.private) return;
  else if (what === "history") toggleHistory();
  else if (what === "clear-data") openClear();
}

/** Opens the chat beside the page, ready to type in, or closes it. */
export function toggleChat() {
  const open = !useWebStore.getState().look.chat;
  setLook({ chat: open });
  if (!open) return;
  window.focus();
  // Its box is drawn a moment after it opens.
  setTimeout(() => document.querySelector<HTMLTextAreaElement>(".chat textarea")?.focus(), 120);
}

/** Puts the cursor in the address box. With only icons at the side there is none, so the names come back first. */
export function askAddress() {
  const ask = () => useWebStore.setState((s) => ({ asked: s.asked + 1 }));
  const { look } = useWebStore.getState();
  if (look.layout !== "side" || !look.rail) return ask();
  setLook({ rail: false });
  setTimeout(ask, 60);
}

/** Pressing the wheel means something here: a bookmark opens behind, a tab closes. In a list long
 *  enough to scroll, the web view would take the press to begin scrolling, and no click comes. */
export function keepMiddleClick(e: MouseEvent) {
  if (e.button === 1 && e.target instanceof Element && e.target.closest("[data-mark], [data-tab], .folder button, .nt .qs button")) e.preventDefault();
}

const zoomed = (k: string) => ({ "+": "zoom-in", "=": "zoom-in", "-": "zoom-out", _: "zoom-out", "0": "zoom-reset" })[k];

/** What one turn of the wheel by a notch says. A touchpad says it in many small ones. */
const NOTCH = 100;

/** How many steps larger (or smaller, below 0) the pages become by what the wheel said, and what
 *  is left over for the next time. One move is never more than one step, however fast. */
export function wheelSteps(rest: number, e: { deltaY: number; deltaMode: number }): [steps: number, rest: number] {
  const by = -e.deltaY * (e.deltaMode === 1 ? NOTCH / 3 : e.deltaMode === 2 ? NOTCH : 1);
  const sum = rest * by < 0 ? by : rest + by;
  return Math.abs(sum) < NOTCH - 1 ? [0, sum] : [Math.sign(sum), 0];
}

/** With Shift a digit's key is another sign, so it goes by where it is. */
function shifted(k: string, code: string): string | undefined {
  const profile = useWebStore.getState().state?.profile;
  const digit = profile && /^Digit([1-9])$/.exec(code)?.[1];
  if (digit) return `profile-${digit}`;
  if (k === "m" && profile) return "profiles";
  return { t: "reopen", e: "chat", n: "private" }[k];
}

/** What a key says on a Mac (`web/mac/view.rs` has the same for a page). ⌘H is the system's. */
export function onMac(e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">): string | undefined {
  const k = e.key.toLowerCase();
  const { metaKey: cmd, ctrlKey: ctrl, altKey: alt, shiftKey: shift } = e;
  if (k === "tab" && ctrl && !cmd && !alt) return shift ? "previous" : "next";
  if (!cmd || ctrl) return;
  const digit = /^(?:Digit|Numpad)([1-9])$/.exec(e.code)?.[1];
  // With ⇧ some of them take a picture of the screen.
  if (digit) return shift ? undefined : alt ? `profile-${digit}` : `tab-${digit}`;
  if (alt) return shift ? undefined : { ArrowRight: "next", ArrowLeft: "previous" }[e.code];
  if (zoomed(k)) return zoomed(k);
  if (shift) return { t: "reopen", e: "chat", n: "private", m: "profiles", g: "find-back", backspace: "clear-data", "]": "next", "}": "next", "[": "previous", "{": "previous" }[k];
  return { t: "new", w: "close", l: "address", d: "bookmark", y: "history", r: "reload", f: "find", g: "find-on", "[": "back", "]": "forward" }[k];
}

export function useBrowserKeys() {
  useEffect(() => {
    const fromPage = (e: WindowEventMap["pp-shell:web-key"]) => act(e.detail);
    const here = (e: KeyboardEvent) => {
      if (e.key === "F3" && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        return find(e.shiftKey ? "back" : "on");
      }
      const { peek } = useWebStore.getState().state ?? {};
      if (e.key === "Escape" && peek && !document.querySelector("[data-radix-popper-content-wrapper], [role=dialog]") && !(e.target as HTMLElement).closest?.("input, textarea")) return endPeek();
      if (!isMac && (!e.ctrlKey || e.altKey)) return;
      const k = e.key.toLowerCase();
      const what = isMac
        ? onMac(e)
        : zoomed(k) ?? (k === "tab" ? (e.shiftKey ? "previous" : "next") : e.shiftKey ? shifted(k, e.code) : /^[1-9]$/.test(k) ? `tab-${k}` : { t: "new", w: "close", l: "address", d: "bookmark", h: "history", r: "reload", f: "find", g: "find-on" }[k]);
      if (!what) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (what === "reload" || what === "back" || what === "forward") void web(what);
      else act(what);
    };
    // Over a page the engine does it itself. Over the rows around them it would make those larger.
    let rest = 0;
    let last = 0;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey || e.defaultPrevented) return;
      e.preventDefault();
      if (e.timeStamp - last > 400) rest = 0;
      last = e.timeStamp;
      const [steps, left] = wheelSteps(rest, e);
      rest = left;
      if (steps) void web("zoom", { on: steps > 0 });
    };
    window.addEventListener("wheel", wheel, { passive: false });
    window.addEventListener("pp-shell:web-key", fromPage);
    window.addEventListener("keydown", here, true);
    window.addEventListener("mousedown", keepMiddleClick, true);
    return () => {
      window.removeEventListener("wheel", wheel);
      window.removeEventListener("mousedown", keepMiddleClick, true);
      window.removeEventListener("pp-shell:web-key", fromPage);
      window.removeEventListener("keydown", here, true);
    };
  }, []);
}
