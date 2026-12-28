// Runs in a world of its own in every page of the browser side: says which text the person has
// selected and where it lies, so that the app can show what goes with it over the page, and with
// which button of the mouse the page is pressed. The
// page cannot see this script, and what it does itself is not listened to.
(() => {
  if (window !== top || globalThis.promptlySelects) return;
  globalThis.promptlySelects = true;
  const MOST = 5000;

  // With which button a link is pressed: a tab opened with the middle one waits behind the page,
  // and the web view doesn't say which it was. Enter is as good as the left one.
  const pressed = (button) => globalThis.promptlySelected?.(`{"press":${button}}`);
  addEventListener("pointerdown", (e) => e.isTrusted && pressed(e.button), true);
  addEventListener("keydown", (e) => e.isTrusted && e.key === "Enter" && pressed(0), true);
  // A private window has no bar by what is selected.
  if (globalThis.promptlyOnlyPresses) return;

  // Which language it is in, so that the app can offer to translate it. A few words go along: many
  // pages are marked wrong.
  const tongue = () => {
    const words = [...document.querySelectorAll("h1,h2,h3,p,li,td,a")].slice(0, 60).map((e) => e.textContent.trim()).filter((t) => t.length > 3).join(" ").replace(/\s+/g, " ");
    if (words.length > 20) globalThis.promptlySelected?.(JSON.stringify({ tongue: document.documentElement.lang || "", words: words.slice(0, 400) }));
  };
  const later = () => setTimeout(tongue, 700);
  document.readyState === "loading" ? addEventListener("DOMContentLoaded", later, { once: true }) : later();

  let last = "null";

  const say = (what) => {
    const text = JSON.stringify(what);
    if (text === last) return;
    last = text;
    globalThis.promptlySelected?.(text);
  };

  /** Writing somewhere is not reading: nothing is put over what is typed. */
  function writes(node) {
    for (let e = node?.nodeType === 1 ? node : node?.parentElement; e; e = e.parentElement || e.getRootNode()?.host) {
      if (e.isContentEditable || /^(input|textarea|select)$/.test(e.localName) || e.getAttribute("role") === "textbox") return true;
    }
    return false;
  }

  /** The first and the last line of it, as far as they are in sight. */
  function place(range) {
    const all = [...range.getClientRects()].filter((r) => r.width > 1 && r.height > 1 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth);
    if (!all.length) return null;
    const top = Math.min(...all.map((r) => r.top));
    const bottom = Math.max(...all.map((r) => r.bottom));
    const first = all.filter((r) => r.top < top + 6);
    return [Math.min(...first.map((r) => r.left)), top, Math.max(...first.map((r) => r.right)), bottom].map(Math.round);
  }

  function look() {
    const s = getSelection();
    if (!s || s.isCollapsed || !s.rangeCount || writes(s.anchorNode) || writes(s.focusNode) || writes(document.activeElement)) return say(null);
    const text = s.toString().replace(/\u00a0/g, " ").trim();
    const at = text && place(s.getRangeAt(0));
    if (!at) return say(null);
    const near = s.anchorNode?.nodeType === 1 ? s.anchorNode : s.anchorNode?.parentElement;
    say({ text: text.slice(0, MOST), more: text.length > MOST, at, wide: innerWidth, high: innerHeight, lang: near?.closest?.("[lang]")?.lang || "" });
  }

  const soon = () => setTimeout(look, 20);
  addEventListener("pointerup", (e) => e.isTrusted && e.button === 0 && soon(), true);
  addEventListener("keyup", (e) => e.isTrusted && (e.shiftKey || e.key === "Shift" || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a")) && soon(), true);
  // It goes as soon as it no longer lies where it was.
  addEventListener("pointerdown", (e) => e.isTrusted && say(null), true);
  addEventListener("keydown", (e) => e.isTrusted && !["Shift", "Control", "Alt", "Meta", "c", "C"].includes(e.key) && say(null), true);
  addEventListener("scroll", () => last !== "null" && say(null), { capture: true, passive: true });
  addEventListener("resize", () => say(null));
  addEventListener("pagehide", () => say(null));
  document.addEventListener("selectionchange", () => last !== "null" && getSelection()?.isCollapsed && say(null));
})();
