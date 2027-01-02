// Runs in a world of its own in every page of the browser side on a Mac, and tells the app what
// Apple's engine keeps to itself: what was pressed with the right button, the site's icon, and that
// something began to sound. The page cannot see this script.
(() => {
  if (globalThis.promptlyHere) return;
  globalThis.promptlyHere = true;
  const say = (what) => globalThis.promptlyPage?.(JSON.stringify(what));

  for (const name of ["playing", "pause", "ended", "volumechange", "emptied"]) document.addEventListener(name, () => say({ sound: true }), true);

  // ---- the right button -------------------------------------------------------------------------

  /** From here to the corner of the whole page. Null in a frame of another site. */
  const corner = () => {
    let [x, y] = [0, 0];
    try {
      for (let w = window; w !== top; w = w.parent) {
        const r = w.frameElement.getBoundingClientRect();
        x += r.left + w.frameElement.clientLeft;
        y += r.top + w.frameElement.clientTop;
      }
    } catch {
      return null;
    }
    return [x, y];
  };
  const writes = (path) => path.some((e) => e.isContentEditable || /^(textarea|select)$/.test(e.localName) || (e.localName === "input" && !/^(button|submit|reset|checkbox|radio|image|range|color|file)$/.test(e.type)));
  const behind = (path, x, y) => {
    const on = (e) => ({ img: "image", video: "video", audio: "audio" })[e?.localName];
    const it = path.find(on);
    if (it) return [on(it), it];
    // A picture under something see-through is still what was meant.
    const under = document.elementsFromPoint(x, y).slice(0, 4).find(on);
    return under ? [on(under), under] : ["page", null];
  };

  let last = null;
  // At the very end: a page with a menu of its own has said so by then.
  window.addEventListener("contextmenu", (e) => {
    if (!e.isTrusted || e.defaultPrevented) return;
    const at = corner();
    const path = e.composedPath().filter((n) => n.nodeType === 1);
    // For writing the system's menu is the better one: it knows how words are spelt.
    if (!at || writes(path)) return;
    const link = path.find((n) => (n.localName === "a" || n.localName === "area") && n.href);
    const [kind, it] = behind(path, e.clientX, e.clientY);
    last = it;
    const source = it ? it.currentSrc || it.src || null : null;
    const href = link ? String(link.href?.baseVal ?? link.href) : null;
    const selection = String(getSelection() ?? "").slice(0, 5000);
    const items = [];
    const can = (name, on = true, checked = false) => items.push({ name, label: "", command: items.length + 1, on, checked, items: [] });
    if (href && /^https?:/.test(href)) can("saveLinkAs");
    if (kind === "image") (can("copyImage", !!source), can("saveImageAs", !!source));
    if (kind === "video") can("pictureInPicture", document.pictureInPictureEnabled !== false && !!it.videoWidth);
    if (it && kind !== "image") (can("loop", true, it.loop), can("saveMediaAs", /^https?:/.test(source ?? "")));
    if (selection) can("copy");
    can("inspectElement");
    e.preventDefault();
    say({ menu: { x: at[0] + e.clientX, y: at[1] + e.clientY, kind, link: href, link_text: link ? link.textContent.trim().slice(0, 300) : null, source, selection: selection || null, items } });
  });

  /** What only the page can do itself with what was pressed. */
  globalThis.promptlyDo = (name) => {
    if (!last?.isConnected) return false;
    if (name === "loop") last.loop = !last.loop;
    else if (name === "pictureInPicture") document.pictureInPictureElement === last ? document.exitPictureInPicture() : last.requestPictureInPicture();
    return true;
  };

  // ---- the site's icon --------------------------------------------------------------------------

  if (window !== top) return;
  const size = (l) => Math.max(0, ...(l.getAttribute("sizes") ?? "").split(/\s+/).map((s) => parseInt(s) || 0));
  /** The one nearest to what is drawn: 32 pixels across, or larger. */
  const best = () => {
    const all = [...document.querySelectorAll("link[rel][href]")].filter((l) => l.relList.contains("icon") && l.href);
    const worth = (l) => (/svg/.test(l.type) || /\.svg(\?|$)/.test(l.href) ? 40 : size(l) || 16);
    return all.sort((a, b) => Math.abs(worth(a) - 40) - Math.abs(worth(b) - 40))[0]?.href ?? new URL("/favicon.ico", location.href).href;
  };
  let said = "";
  async function icon() {
    if (!/^https?:$/.test(location.protocol)) return;
    const url = best();
    if (url === said) return;
    said = url;
    let data = null;
    try {
      // With the page's own sign-in, which one of a home network may want.
      const r = await fetch(url, { credentials: "same-origin" });
      const b = r.ok ? await r.blob() : null;
      if (b?.size && b.size < 400000 && !/html/.test(b.type)) data = await new Promise((done) => Object.assign(new FileReader(), { onload: (e) => done(e.target.result) }).readAsDataURL(b));
    } catch {}
    say({ icon: { url, data } });
  }
  let soon = 0;
  const later = () => {
    clearTimeout(soon);
    soon = setTimeout(icon, 150);
  };
  const begin = () => {
    later();
    if (document.head) new MutationObserver(later).observe(document.head, { childList: true, subtree: true, attributes: true, attributeFilter: ["href", "rel"] });
  };
  document.readyState === "loading" ? addEventListener("DOMContentLoaded", begin, { once: true }) : begin();
})();
