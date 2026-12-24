// The app's element picker, added to every page the Preview panel shows.
//
// It does nothing until the app (the page's parent frame) asks. Then moving the mouse outlines
// the element under it and a click tells the app about that element: where it is in the
// page, what it says, how it looks, and, where the page's framework says so, the component
// and source file it comes from. Nothing leaves the page except those messages to the app.
(() => {
  if (window.__promptlyPicker || window.parent === window) return;
  window.__promptlyPicker = true;

  const TAG = "promptly-picker";

  // The page is framed by the app, which is another site to the browser, and there it drops a
  // cookie that is not marked as meant for that. The engine's door marks the ones the dev
  // server sets; these are the ones the page sets itself.
  try {
    const cookie = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
    if (cookie && cookie.set && cookie.configurable) {
      Object.defineProperty(Document.prototype, "cookie", {
        ...cookie,
        set(value) {
          const parts = String(value).split(";");
          const kept = parts.filter((p, i) => i === 0 || !/^\s*(samesite|secure|partitioned|domain)\s*(=|$)/i.test(p));
          cookie.set.call(this, kept.join(";") + "; SameSite=None; Secure; Partitioned");
        },
      });
    }
  } catch {
    // The page then keeps what the browser lets it keep.
  }

  // What the page writes to its console, and its errors, kept from the start of the page
  // (this script is the first thing in it) for the agent to read when the person lets it.
  const logs = [];
  const keep = (level, args) => {
    let line;
    try {
      line = args
        .map((a) => (typeof a === "string" ? a : a instanceof Error ? a.stack || a.message : JSON.stringify(a)))
        .join(" ");
    } catch {
      line = String(args[0]);
    }
    logs.push(level + ": " + String(line).slice(0, 2000));
    if (logs.length > 200) logs.shift();
  };
  for (const level of ["log", "info", "warn", "error"]) {
    const was = console[level];
    if (typeof was !== "function") continue;
    console[level] = function (...args) {
      keep(level, args);
      return was.apply(this, args);
    };
  }
  window.addEventListener("error", (e) => {
    if (e.message) keep("error", [e.message + (e.filename ? " (" + e.filename + ":" + e.lineno + ")" : "")]);
    else if (e.target && e.target.tagName) keep("error", ["Failed to load " + (e.target.src || e.target.href || e.target.tagName)]);
  }, true);
  window.addEventListener("unhandledrejection", (e) => {
    keep("error", ["Unhandled promise rejection: " + ((e.reason && (e.reason.stack || e.reason.message)) || e.reason)]);
  });
  const post = (event, more) => window.parent.postMessage({ source: TAG, event, ...more }, "*");
  const short = (s, n) => {
    s = String(s == null ? "" : s).replace(/\s+/g, " ").trim();
    return s.length > n ? s.slice(0, n) + "…" : s;
  };

  let picking = false;
  let box = null;
  let label = null;
  let over = null;

  function show() {
    if (box) return;
    box = document.createElement("div");
    box.setAttribute("data-promptly-picker", "");
    box.style.cssText =
      "position:fixed;z-index:2147483647;pointer-events:none;box-sizing:border-box;" +
      "border:2px solid #2f7de1;background:rgba(47,125,225,.14);border-radius:2px;display:none";
    label = document.createElement("div");
    label.setAttribute("data-promptly-picker", "");
    label.style.cssText =
      "position:fixed;z-index:2147483647;pointer-events:none;font:11px/1.4 ui-monospace,Menlo,Consolas,monospace;" +
      "background:#1f2937;color:#fff;padding:1px 6px;border-radius:3px;white-space:nowrap;display:none;" +
      "max-width:90vw;overflow:hidden;text-overflow:ellipsis";
    document.documentElement.append(box, label);
  }

  function hide() {
    if (box) box.remove();
    if (label) label.remove();
    box = label = over = null;
  }

  const name = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id) s += "#" + el.id;
    const cls = [...el.classList].slice(0, 3);
    if (cls.length) s += "." + cls.join(".");
    return s;
  };

  function outline(el) {
    over = el;
    if (!box) return;
    const r = el.getBoundingClientRect();
    box.style.display = "block";
    box.style.left = r.left + "px";
    box.style.top = r.top + "px";
    box.style.width = r.width + "px";
    box.style.height = r.height + "px";
    label.style.display = "block";
    label.textContent = name(el) + "  " + Math.round(r.width) + " × " + Math.round(r.height);
    const above = r.top - 20;
    label.style.top = (above >= 0 ? above : Math.min(r.bottom + 2, window.innerHeight - 18)) + "px";
    label.style.left = Math.max(0, Math.min(r.left, window.innerWidth - 60)) + "px";
  }

  const esc = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/[^\w-]/g, "\\$&"));

  /** A selector that finds this element and no other, as short as that allows. */
  function selectorOf(el) {
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      if (node.id && document.querySelectorAll("#" + esc(node.id)).length === 1) {
        parts.unshift("#" + esc(node.id));
        break;
      }
      let part = node.tagName.toLowerCase();
      const test = node.getAttribute("data-testid");
      if (test) part += '[data-testid="' + test.replace(/"/g, '\\"') + '"]';
      else {
        const cls = [...node.classList].filter((c) => /^[A-Za-z_-][\w-]*$/.test(c)).slice(0, 2);
        if (cls.length) part += "." + cls.map(esc).join(".");
      }
      const parent = node.parentElement;
      if (parent) {
        const same = [...parent.children].filter((c) => c.tagName === node.tagName);
        if (same.length > 1) {
          let alike;
          try {
            alike = [...parent.children].filter((c) => c.matches(part));
          } catch {
            alike = same;
          }
          if (alike.length > 1) part += ":nth-of-type(" + (same.indexOf(node) + 1) + ")";
        }
      }
      parts.unshift(part);
      const whole = parts.join(" > ");
      try {
        if (document.querySelectorAll(whole).length === 1) break;
      } catch {
        // An odd class name: keep climbing.
      }
      node = parent;
    }
    return parts.join(" > ") || el.tagName.toLowerCase();
  }

  /** The component and source file, where the page's framework keeps them on the element. */
  function componentOf(el) {
    const found = { name: null, file: null, line: null };
    try {
      for (let node = el; node && !found.name; node = node.parentElement) {
        const key = Object.keys(node).find((k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"));
        if (key) {
          for (let f = node[key]; f; f = f.return) {
            const t = f.type;
            const n = t && typeof t !== "string" && (t.displayName || t.name || (t.render && (t.render.displayName || t.render.name)));
            if (!found.file && f._debugSource && f._debugSource.fileName) {
              found.file = f._debugSource.fileName;
              found.line = f._debugSource.lineNumber || null;
            }
            if (n && !found.name) found.name = n;
            if (found.name && found.file) break;
          }
          break;
        }
        const vue = node.__vueParentComponent;
        if (vue && vue.type) {
          found.name = vue.type.name || vue.type.__name || null;
          found.file = vue.type.__file || null;
          if (found.name || found.file) break;
        }
        const svelte = node.__svelte_meta;
        if (svelte && svelte.loc && svelte.loc.file) {
          found.file = svelte.loc.file;
          found.line = svelte.loc.line || null;
          break;
        }
        // What source-tagging build plugins write on the element itself.
        for (const a of ["data-source", "data-source-file", "data-sourcefile", "data-inspector-relative-path", "data-component", "data-component-name"]) {
          const v = node.getAttribute && node.getAttribute(a);
          if (!v) continue;
          if (a.indexOf("component") >= 0) found.name = found.name || v;
          else found.file = found.file || v;
        }
        if (found.file || found.name) break;
      }
    } catch {
      // A page that guards its internals simply has no component to tell.
    }
    return found.name || found.file ? found : null;
  }

  function describe(el) {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const attrs = {};
    for (const a of ["role", "aria-label", "name", "type", "href", "src", "alt", "title", "placeholder", "data-testid", "for", "value"]) {
      const v = el.getAttribute(a);
      if (v != null && v !== "") attrs[a] = short(v, 200);
    }
    const styles = {};
    for (const p of [
      "display", "position", "color", "background-color", "font-family", "font-size", "font-weight", "line-height",
      "padding", "margin", "border", "border-radius", "gap", "text-align", "opacity",
    ]) {
      const v = cs.getPropertyValue(p);
      if (v && v !== "none" && v !== "normal" && v !== "0px" && v !== "rgba(0, 0, 0, 0)" && v !== "static" && v !== "start" && v !== "1")
        styles[p] = short(v, 120);
    }
    const copy = el.cloneNode(true);
    for (const junk of copy.querySelectorAll("script,style,svg > *")) junk.remove();
    return {
      page: location.pathname + location.search + location.hash,
      title: short(document.title, 120),
      selector: selectorOf(el),
      tag: el.tagName.toLowerCase(),
      text: short(el.innerText != null ? el.innerText : el.textContent, 300),
      html: short(copy.outerHTML, 1200),
      attributes: attrs,
      styles,
      rect: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
      viewport: { width: window.innerWidth, height: window.innerHeight },
      component: componentOf(el),
    };
  }

  const ours = (el) => !el || (el.hasAttribute && el.hasAttribute("data-promptly-picker"));

  function onMove(e) {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (ours(el) || el === document.documentElement) return;
    if (el !== over) outline(el);
  }

  function swallow(e) {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  }

  function onClick(e) {
    swallow(e);
    const el = over || document.elementFromPoint(e.clientX, e.clientY);
    if (ours(el)) return;
    const element = describe(el);
    stop();
    post("picked", { element });
  }

  function onKey(e) {
    if (e.key !== "Escape") return;
    swallow(e);
    stop();
    post("cancelled");
  }

  function onScroll() {
    if (over && over.isConnected) outline(over);
  }

  const EVENTS = [
    ["mousemove", onMove],
    ["click", onClick],
    ["mousedown", swallow],
    ["mouseup", swallow],
    ["pointerdown", swallow],
    ["pointerup", swallow],
    ["keydown", onKey],
    ["scroll", onScroll],
  ];

  function start() {
    if (picking) return;
    picking = true;
    show();
    for (const [type, fn] of EVENTS) window.addEventListener(type, fn, true);
    document.documentElement.style.setProperty("cursor", "crosshair", "important");
  }

  function stop() {
    if (!picking) return;
    picking = false;
    for (const [type, fn] of EVENTS) window.removeEventListener(type, fn, true);
    document.documentElement.style.removeProperty("cursor");
    hide();
  }

  // ----- what the agent's tools do in the page -----

  const refs = new Map();
  const CLICKABLE =
    "a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=tab],[role=checkbox],[role=radio]," +
    "[role=switch],[role=menuitem],[role=option],[contenteditable=true],[onclick],[tabindex]:not([tabindex='-1'])";

  const shown = (el) => {
    if (ours(el)) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none";
  };

  const said = (el) =>
    short(
      el.getAttribute("aria-label") ||
        (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" ? "" : el.innerText) ||
        el.getAttribute("placeholder") ||
        el.getAttribute("alt") ||
        el.getAttribute("title") ||
        el.getAttribute("name") ||
        "",
      80,
    );

  function kindOf(el) {
    const role = el.getAttribute("role");
    if (role) return role;
    const tag = el.tagName.toLowerCase();
    if (tag === "a") return "link";
    if (tag === "input") return (el.getAttribute("type") || "text") + " field";
    if (tag === "textarea") return "text area";
    if (tag === "select") return "list";
    return tag;
  }

  function snapshot() {
    refs.clear();
    const lines = [];
    let n = 0;
    for (const el of document.querySelectorAll(CLICKABLE)) {
      if (!shown(el)) continue;
      if (++n > 150) {
        lines.push("… (more than 150; the rest are left out)");
        break;
      }
      refs.set(n, el);
      let line = "[" + n + "] " + kindOf(el) + ' "' + said(el) + '"';
      if (el.tagName === "A") {
        const href = el.getAttribute("href") || "";
        line += " → " + short(href, 80);
      }
      if ("value" in el && el.tagName !== "BUTTON" && el.type !== "checkbox" && el.type !== "radio" && el.type !== "password") {
        line += ' holds "' + short(el.value, 60) + '"';
      }
      if (el.type === "checkbox" || el.type === "radio") line += el.checked ? " (ticked)" : " (not ticked)";
      if (el.disabled || el.getAttribute("aria-disabled") === "true") line += " (disabled)";
      lines.push(line);
    }
    const body = String(document.body ? document.body.innerText : "")
      .split("\n")
      .map((l) => l.replace(/\s+/g, " ").trim())
      .filter((l, i, all) => l || (i > 0 && all[i - 1]))
      .join("\n")
      .slice(0, 6000);
    return (
      "Page: {origin}" + location.pathname + location.search + location.hash + "\n" +
      "Title: " + short(document.title, 160) + "\n\n" +
      "Text on the page:\n" + (body.trim() || "(none)") + "\n\n" +
      "Can be clicked or typed into:\n" + (lines.join("\n") || "(nothing)")
    );
  }

  function find(target) {
    const t = String(target).trim();
    if (/^\d+$/.test(t)) {
      const el = refs.get(Number(t));
      if (!el || !el.isConnected) throw new Error("Nothing on the page has the number " + t + " now. Take a new preview_snapshot and use its numbers.");
      return el;
    }
    let el;
    try {
      el = document.querySelector(t);
    } catch {
      throw new Error('"' + short(t, 80) + '" is not a number from the snapshot or a CSS selector.');
    }
    if (!el) throw new Error('Nothing on the page matches "' + short(t, 80) + '".');
    return el;
  }

  const settle = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---- a picture of the page ------------------------------------------------------------
  // The page is copied with each element's own computed style written onto it, drawn as an
  // SVG picture, and that picture is put on a canvas. It is what is on screen now (the part
  // scrolled into view), close to what the person sees but not exact: pictures and fonts
  // from other sites, backgrounds loaded from files, videos and ::before/::after are left
  // out, because a picture made this way may not load anything.
  const PICTURE_STYLES = [
    "display", "position", "top", "right", "bottom", "left", "float", "clear", "z-index", "box-sizing",
    "width", "height", "min-width", "min-height", "max-width", "max-height",
    "margin-top", "margin-right", "margin-bottom", "margin-left",
    "padding-top", "padding-right", "padding-bottom", "padding-left",
    "border-top-width", "border-right-width", "border-bottom-width", "border-left-width",
    "border-top-style", "border-right-style", "border-bottom-style", "border-left-style",
    "border-top-color", "border-right-color", "border-bottom-color", "border-left-color",
    "border-top-left-radius", "border-top-right-radius", "border-bottom-left-radius", "border-bottom-right-radius",
    "background-color", "background-image", "background-size", "background-position", "background-repeat", "background-clip",
    "color", "font-family", "font-size", "font-weight", "font-style", "line-height", "letter-spacing", "text-align",
    "text-decoration-line", "text-decoration-color", "text-transform", "text-indent", "text-overflow", "white-space", "word-break", "overflow-wrap", "vertical-align",
    "flex-direction", "flex-wrap", "flex-grow", "flex-shrink", "flex-basis", "justify-content", "align-items", "align-self", "align-content", "order", "gap", "row-gap", "column-gap",
    "grid-template-columns", "grid-template-rows", "grid-column-start", "grid-column-end", "grid-row-start", "grid-row-end", "grid-auto-flow",
    "overflow-x", "overflow-y", "opacity", "visibility", "transform", "transform-origin", "box-shadow", "outline-style", "outline-width", "outline-color",
    "list-style-type", "list-style-position", "table-layout", "border-collapse", "border-spacing", "object-fit", "object-position", "cursor", "fill", "stroke", "stroke-width",
  ];
  const PICTURE_MOST = 5000;
  const PICTURE_WIDE = 1200;

  function asDataUrl(blob) {
    return new Promise((done, fail) => {
      const r = new FileReader();
      r.onload = () => done(String(r.result));
      r.onerror = () => fail(r.error);
      r.readAsDataURL(blob);
    });
  }

  /** Where an element is on screen, with a little room around it, once it is in view. */
  async function placeOf(target) {
    const el = find(target);
    el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    // What moves when the page is scrolled (a header that shrinks) comes to rest.
    await settle(200);
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) throw new Error("That takes up no room on the page.");
    const x = Math.max(0, r.left - 12);
    const y = Math.max(0, r.top - 12);
    return { x, y, width: Math.min(window.innerWidth, r.right + 12) - x, height: Math.min(window.innerHeight, r.bottom + 12) - y };
  }

  async function picture(part) {
    const root = document.documentElement;
    const real = [root].concat(Array.from(root.querySelectorAll("*")));
    if (real.length > PICTURE_MOST) throw new Error("The page is too large to take a picture of (" + real.length + " elements). Use preview_snapshot to read it.");
    const copyRoot = root.cloneNode(true);
    const copy = [copyRoot].concat(Array.from(copyRoot.querySelectorAll("*")));
    const drop = [];
    const waits = [];
    for (let i = 0; i < real.length; i++) {
      const from = real[i];
      const to = copy[i];
      const tag = from.tagName.toLowerCase();
      if (tag === "script" || tag === "style" || tag === "link" || tag === "noscript" || tag === "iframe" || tag === "object" || tag === "embed" || tag === "video" || tag === "audio" || tag === "meta" || tag === "base" || tag === "title") {
        drop.push(to);
        continue;
      }
      const cs = getComputedStyle(from);
      let style = "";
      for (const p of PICTURE_STYLES) {
        let v = cs.getPropertyValue(p);
        // A picture made this way may load nothing: a background from a file is left out.
        if (p === "background-image" && /url\(/.test(v) && !/url\(["']?data:/.test(v)) v = "none";
        if (v) style += p + ":" + v + ";";
      }
      to.setAttribute("style", style);
      to.removeAttribute("class");
      if (tag === "input" || tag === "textarea" || tag === "select") {
        if (tag === "textarea") to.textContent = from.value;
        else if (from.type === "checkbox" || from.type === "radio") {
          if (from.checked) to.setAttribute("checked", "");
          else to.removeAttribute("checked");
        } else if (from.type !== "password") to.setAttribute("value", from.value);
        else to.setAttribute("value", "");
      }
      if (tag === "canvas") {
        try {
          const img = document.createElement("img");
          img.setAttribute("src", from.toDataURL());
          img.setAttribute("style", style);
          to.replaceWith(img);
        } catch (_) {
          // A canvas with something from another site on it cannot be read.
        }
      }
      if (tag === "img") {
        const src = from.currentSrc || from.src;
        to.removeAttribute("srcset");
        to.removeAttribute("loading");
        if (!src || src.startsWith("data:")) continue;
        let same = false;
        try {
          same = new URL(src, location.href).origin === location.origin;
        } catch (_) {
          same = false;
        }
        if (!same) {
          to.removeAttribute("src");
          continue;
        }
        waits.push(
          fetch(src)
            .then((r) => (r.ok ? r.blob() : Promise.reject(new Error("no picture"))))
            .then(asDataUrl)
            .then(
              (data) => to.setAttribute("src", data),
              () => to.removeAttribute("src"),
            ),
        );
      }
    }
    for (const el of drop) el.remove();
    // The picker's own veil and outline are not part of the page.
    for (const el of copyRoot.querySelectorAll("[data-promptly-picker]")) el.remove();
    await Promise.race([Promise.all(waits), settle(4000)]);

    const w = Math.max(1, Math.min(part ? part.width : root.clientWidth || window.innerWidth, 2400));
    const h = Math.max(1, Math.min(part ? part.height : window.innerHeight, 2400));
    const left = window.scrollX + (part ? part.x : 0);
    const above = window.scrollY + (part ? part.y : 0);
    const fullW = Math.max(root.scrollWidth, root.clientWidth, w);
    const fullH = Math.max(root.scrollHeight, window.innerHeight, h);
    const xml = new XMLSerializer().serializeToString(copyRoot);
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '">' +
      '<foreignObject x="' + -left + '" y="' + -above + '" width="' + fullW + '" height="' + fullH + '">' + xml + "</foreignObject></svg>";
    const img = new Image();
    const loaded = new Promise((done, fail) => {
      img.onload = () => done();
      img.onerror = () => fail(new Error("The page could not be drawn as a picture. Use preview_snapshot to read it."));
    });
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    await loaded;
    // One small thing is drawn at twice its size, so its edges can be judged.
    const scale = part && Math.max(w, h) <= 600 ? 2 : Math.min(1, PICTURE_WIDE / w);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const ctx = canvas.getContext("2d");
    // A page with no background of its own is white, as a browser shows it.
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    try {
      return canvas.toDataURL("image/jpeg", 0.82);
    } catch (_) {
      throw new Error("This kind of window cannot turn the page into a picture. Use preview_snapshot to read it.");
    }
  }

  async function act(op, args) {
    if (op === "snapshot") return snapshot();
    if (op === "screenshot") return picture(args.target ? await placeOf(args.target) : null);
    if (op === "place") return JSON.stringify(await placeOf(args.target));
    if (op === "console") return logs.length ? logs.join("\n") : "The page has written nothing to its console since it loaded, and had no errors.";
    const el = find(args.target);
    el.scrollIntoView({ block: "center", inline: "center" });
    if (op === "click") {
      const r = el.getBoundingClientRect();
      const at = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
      el.dispatchEvent(new PointerEvent("pointerdown", at));
      el.dispatchEvent(new MouseEvent("mousedown", at));
      if (typeof el.focus === "function") el.focus();
      el.dispatchEvent(new PointerEvent("pointerup", at));
      el.dispatchEvent(new MouseEvent("mouseup", at));
      el.click();
      await settle(500);
      return "Clicked " + kindOf(el) + ' "' + said(el) + '".\n\n' + snapshot();
    }
    if (op === "type") {
      const text = String(args.text == null ? "" : args.text);
      if (typeof el.focus === "function") el.focus();
      if (el.isContentEditable) {
        el.textContent = text;
        el.dispatchEvent(new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }));
      } else if ("value" in el) {
        // Through the element's own setter, so a framework that watches the field sees it.
        const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : el.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
        const set = Object.getOwnPropertyDescriptor(proto, "value");
        if (set && set.set) set.set.call(el, text);
        else el.value = text;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      } else {
        throw new Error("That is not something that can be typed into.");
      }
      if (args.submit) {
        const key = { bubbles: true, cancelable: true, key: "Enter", code: "Enter" };
        const go = el.dispatchEvent(new KeyboardEvent("keydown", key));
        if (go && el.form) {
          if (typeof el.form.requestSubmit === "function") el.form.requestSubmit();
          else el.form.submit();
        }
        el.dispatchEvent(new KeyboardEvent("keyup", key));
      }
      await settle(500);
      return "Typed into " + kindOf(el) + ' "' + said(el) + '"' + (args.submit ? " and sent it" : "") + ".\n\n" + snapshot();
    }
    throw new Error("The page does not know how to do that.");
  }

  window.addEventListener("message", (e) => {
    if (e.source !== window.parent || !e.data || e.data.source !== TAG) return;
    if (e.data.command === "drive" && typeof e.data.id === "string") {
      const id = e.data.id;
      act(e.data.op, e.data.args || {}).then(
        (text) => post("drove", { id, ok: true, text }),
        (err) => post("drove", { id, ok: false, text: String((err && err.message) || err) }),
      );
      return;
    }
    if (e.data.command === "start") start();
    else if (e.data.command === "stop") stop();
    else if (e.data.command === "hello") post("ready", { page: location.pathname + location.search + location.hash });
  });

  const ready = () => post("ready", { page: location.pathname + location.search + location.hash });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", ready);
  else ready();
})();
