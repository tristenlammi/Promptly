import { useEffect } from "react";
import { openClear, toggleHistory } from "./history/open";
import { setLook, star, useWebStore, web } from "./store";

/** Does what a shortcut of the browser's says. In a page the shell sees it (`web/view.rs`). */
function act(what: string) {
  const { state } = useWebStore.getState();
  if (!state) return;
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
  else if (what === "chat") toggleChat();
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

export function useBrowserKeys() {
  useEffect(() => {
    const fromPage = (e: WindowEventMap["pp-shell:web-key"]) => act(e.detail);
    const here = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      const what =
        k === "tab" ? (e.shiftKey ? "previous" : "next") : e.shiftKey ? { t: "reopen", e: "chat", delete: "clear-data" }[k] : /^[1-9]$/.test(k) ? `tab-${k}` : { t: "new", w: "close", l: "address", d: "bookmark", h: "history", r: "reload" }[k];
      if (!what) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (what === "reload") void web("reload");
      else act(what);
    };
    window.addEventListener("pp-shell:web-key", fromPage);
    window.addEventListener("keydown", here, true);
    window.addEventListener("mousedown", keepMiddleClick, true);
    return () => {
      window.removeEventListener("mousedown", keepMiddleClick, true);
      window.removeEventListener("pp-shell:web-key", fromPage);
      window.removeEventListener("keydown", here, true);
    };
  }, []);
}
