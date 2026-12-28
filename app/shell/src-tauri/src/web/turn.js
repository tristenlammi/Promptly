// Turns the words of a page into another language, where they stand. In a world of its own, like
// `select.js`: the page sees that its words change, and not by whom. Only words are changed, never
// what they lie in: links, buttons and what the page does with them stay as they are.
(() => {
  if (globalThis.promptlyTurn) return;
  const SKIP = "script,style,noscript,template,code,pre,kbd,samp,textarea,input,select,svg,math,canvas,iframe,video,audio,[contenteditable=''],[contenteditable=true],[translate=no],.notranslate";
  const RTL = /^(ar|he|fa|ur)/;
  /** Each piece of text that was seen: what it said, and what it says now. */
  const had = new Map();
  /** By its words: what is there twice, such as a menu, is asked for once. */
  const known = new Map();
  /** On their way, by number. */
  const out = new Map();
  let [n, on, to, code] = [0, false, "", ""];
  let page = null;
  let wake = () => {};

  function* texts(root) {
    const all = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, (e) => (e.nodeType === 1 && e.matches(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT));
    for (let e = all.nextNode(); e; e = all.nextNode()) {
      if (e.nodeType === 3) yield e;
      else if (e.shadowRoot) yield* texts(e.shadowRoot);
    }
  }

  const lines = new WeakMap();
  /** Does it lie within a line of text? */
  const inline = (e) => {
    if (!lines.has(e)) lines.set(e, /^(inline|contents|ruby)/.test(getComputedStyle(e).display) && getComputedStyle(e).display !== "inline-block");
    return lines.get(e);
  };
  function block(node) {
    let e = node.parentElement ?? node.parentNode?.host;
    while (e?.parentElement && inline(e)) e = e.parentElement;
    return e;
  }

  const key = (list) => list.map((t) => t.data.trim()).join("\u0001");
  function put(list, words) {
    list.forEach((t, i) => {
      const was = had.get(t);
      // The page has written something else there meanwhile.
      if (was && t.data !== was.now) return had.delete(t);
      const own = was?.own ?? t.data;
      const [before] = own.match(/^\s*/);
      const [after] = own.match(/\s*$/);
      const now = before + words[i].trim() + after;
      had.set(t, { own, turned: now, now: on ? now : own });
      if (on) t.data = now;
    });
  }

  /** What is in sight and a little below, not yet turned: whole lines or paragraphs together. */
  function wanted() {
    const all = new Map();
    for (const t of texts(document.body)) {
      const was = had.get(t);
      if (was && was.now === t.data) continue;
      if (was) had.delete(t);
      if (t.data.length > 4000 || !/\p{L}/u.test(t.data)) continue;
      const b = block(t);
      if (b) all.set(b, [...(all.get(b) ?? []), t]);
    }
    const near = [];
    for (const [b, list] of all) {
      if (!/\p{L}{2}/u.test(list.map((t) => t.data).join(""))) continue;
      const r = b.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || r.bottom < -80 || r.top > innerHeight * 1.7 || r.left > innerWidth || r.right < 0) continue;
      if (b.checkVisibility && !b.checkVisibility({ visibilityProperty: true, opacityProperty: false })) continue;
      near.push([r.top > innerHeight ? 1 : 0, r.top, list]);
    }
    return near.sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
  }

  globalThis.promptlyTurn = {
    on(language, short) {
      if (to !== language) {
        this.back();
        had.clear();
        known.clear();
      }
      [on, to, code] = [true, language, short];
      for (const [t, was] of had) {
        if (!t.isConnected) had.delete(t);
        else if (was.turned && t.data === was.now) t.data = was.now = was.turned;
      }
      const top = document.documentElement;
      page ??= { lang: top.getAttribute("lang"), dir: top.getAttribute("dir"), was: getComputedStyle(top).direction };
      top.lang = short;
      if ((page.was === "rtl") !== RTL.test(short)) top.dir = RTL.test(short) ? "rtl" : "ltr";
      return true;
    },
    /** Up to `many` pieces of about `most` letters each. */
    next(many, most) {
      const pieces = [];
      let [piece, size] = [[], 0];
      for (const list of wanted()) {
        const k = key(list);
        if (known.has(k)) {
          put(list, known.get(k));
          continue;
        }
        if (pieces.length === many) break;
        // On its way already for another place with the same words.
        if ([...out.values()].some((o) => o.key === k)) continue;
        const text = list.map((t) => t.data.trim());
        const id = ++n;
        out.set(id, { key: k, list });
        piece.push({ id, text });
        size += text.join("").length;
        if (size >= most || piece.length >= 40) {
          pieces.push(piece);
          [piece, size] = [[], 0];
        }
      }
      if (piece.length && pieces.length < many) pieces.push(piece);
      return pieces;
    },
    /** `null` for one that could not be used: it stays as it is. */
    put(ids, blocks) {
      ids.forEach((id, i) => {
        const o = out.get(id);
        out.delete(id);
        if (!o) return;
        const words = Array.isArray(blocks?.[i]) && blocks[i].length === o.list.length && blocks[i].every((w) => typeof w === "string") ? blocks[i] : o.list.map((t) => t.data);
        known.set(o.key, words);
        // Only where the words are still the ones that were asked for.
        if (key(o.list) === o.key) put(o.list, words);
      });
      return true;
    },
    /** Those on their way do not come. */
    free: () => (out.clear(), true),
    back() {
      on = false;
      out.clear();
      for (const [t, was] of had) if (t.data === was.now) t.data = was.now = was.own;
      const top = document.documentElement;
      for (const k of page ? ["lang", "dir"] : []) page[k] === null ? top.removeAttribute(k) : top.setAttribute(k, page[k]);
      page = null;
      wake();
      return true;
    },
    /** Until there may be more to do. */
    wait: (most) =>
      new Promise((done) => {
        let due = 0;
        const over = () => {
          clearTimeout(due);
          clearTimeout(last);
          seen.disconnect();
          removeEventListener("scroll", soon, true);
          removeEventListener("resize", soon);
          done(true);
        };
        const soon = () => {
          clearTimeout(due);
          due = setTimeout(over, 180);
        };
        const seen = new MutationObserver(soon);
        const last = setTimeout(over, most);
        wake = over;
        addEventListener("scroll", soon, { capture: true, passive: true });
        addEventListener("resize", soon);
        seen.observe(document.body, { childList: true, subtree: true, characterData: true });
      }),
  };
})();
