// What the app runs in a page of its browser window when the person's agent asks to read the
// page, click or type. It is set up in every page before the page's own scripts, so that a page
// cannot put something of its own in its place, and so that it sees every password field from
// the start. Nothing leaves the page through it: each call answers with a string, which the
// shell reads.
(() => {
  if (window.__ppBrowser) return;
  const refs = new Map();

  // A field that takes a secret stays one when the page shows what is in it ("show password"
  // turns it into a text field). Every element that ever was a password field is remembered.
  const secrets = new WeakSet();
  const isInput = (n) => n instanceof HTMLInputElement;
  const note = (n) => {
    if (isInput(n) && n.type === "password") secrets.add(n);
  };
  new MutationObserver((changes) => {
    for (const c of changes) {
      if (c.type === "attributes") {
        if (isInput(c.target) && String(c.oldValue).toLowerCase() === "password") secrets.add(c.target);
        note(c.target);
      } else {
        for (const n of c.addedNodes) {
          note(n);
          if (n.querySelectorAll) n.querySelectorAll("input").forEach(note);
        }
      }
    }
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["type"], attributeOldValue: true });
  document.querySelectorAll("input").forEach(note);
  const secret = (el) => {
    note(el);
    if (secrets.has(el)) return true;
    if (!isInput(el) && !(el instanceof HTMLTextAreaElement)) return false;
    if (/\b(current-password|new-password|one-time-code|cc-[a-z-]+)\b/i.test(el.getAttribute("autocomplete") || "")) return true;
    return /pass_?-?(word|wd|code|phrase)|\bpwd\b|\botp\b|one_?-?time_?-?code|\bcvc\b|\bcvv\b/i.test((el.name || "") + " " + (el.id || ""));
  };

  const CLICKABLE =
    "a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=tab],[role=checkbox],[role=radio]," +
    "[role=switch],[role=menuitem],[role=option],[contenteditable=true],[onclick],[tabindex]:not([tabindex='-1'])";
  const short = (s, n) => {
    s = String(s == null ? "" : s).replace(/\s+/g, " ").trim();
    return s.length > n ? s.slice(0, n) + "…" : s;
  };
  const shown = (el) => {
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
  const kindOf = (el) => {
    const role = el.getAttribute("role");
    if (role) return role;
    const tag = el.tagName.toLowerCase();
    if (tag === "a") return "link";
    if (tag === "input") return (el.getAttribute("type") || "text") + " field";
    if (tag === "textarea") return "text area";
    if (tag === "select") return "list";
    return tag;
  };

  function snapshot() {
    refs.clear();
    const lines = [];
    let n = 0;
    for (const el of document.querySelectorAll(CLICKABLE)) {
      if (!shown(el)) continue;
      if (++n > 200) {
        lines.push("… (more than 200; the rest are left out)");
        break;
      }
      refs.set(n, el);
      let line = "[" + n + "] " + kindOf(el) + ' "' + said(el) + '"';
      if (el.tagName === "A") line += " → " + short(el.getAttribute("href") || "", 100);
      if (secret(el)) line += " (for a secret: the person fills it in)";
      else if ("value" in el && el.tagName !== "BUTTON" && el.type !== "checkbox" && el.type !== "radio") {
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
      .slice(0, 12000);
    return (
      "Page: " + short(location.href, 300) + "\n" +
      "Title: " + short(document.title, 160) + "\n\n" +
      "Text on the page:\n" + (body.trim() || "(none)") + "\n\n" +
      "Can be clicked or typed into:\n" + (lines.join("\n") || "(nothing)")
    );
  }

  function find(target) {
    const t = String(target).trim();
    if (/^\d+$/.test(t)) {
      const el = refs.get(Number(t));
      if (!el || !el.isConnected) throw new Error("Nothing on the page has the number " + t + " now. Take a new browser_snapshot and use its numbers.");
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

  function act(op, args) {
    if (op === "snapshot") return snapshot();
    if (op === "back") {
      history.back();
      return "Went back.";
    }
    const el = find(args.target);
    if (op === "place") {
      el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) throw new Error("That takes up no room on the page.");
      return JSON.stringify({ x: r.left - 12, y: r.top - 12, width: r.width + 24, height: r.height + 24 });
    }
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
      return "Clicked " + kindOf(el) + ' "' + said(el) + '".';
    }
    if (op === "type") {
      // A password is the person's to type, in the window, never an agent's.
      if (secret(el)) throw new Error("That field is for a password or another secret. The app does not fill those in: ask the person to sign in themselves in the browser window.");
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
        const key = { bubbles: true, cancelable: true, key: "Enter", code: "Enter", keyCode: 13, which: 13 };
        const go = el.dispatchEvent(new KeyboardEvent("keydown", key));
        if (go && el.form) {
          if (typeof el.form.requestSubmit === "function") el.form.requestSubmit();
          else el.form.submit();
        }
        el.dispatchEvent(new KeyboardEvent("keyup", key));
      }
      return "Typed into " + kindOf(el) + ' "' + said(el) + '"' + (args.submit ? " and sent it" : "") + ".";
    }
    throw new Error("The page does not know how to do that.");
  }

  Object.defineProperty(window, "__ppBrowser", {
    value: Object.freeze({
      run(op, args) {
        try {
          return JSON.stringify({ ok: true, text: act(op, args || {}) });
        } catch (err) {
          return JSON.stringify({ ok: false, text: String((err && err.message) || err) });
        }
      },
    }),
  });
})();
