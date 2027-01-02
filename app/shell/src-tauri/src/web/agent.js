// An agent's eyes and hands in one page. It runs beside the page's own scripts, in a world of its
// own: the page cannot see it, call it or change what it says (`agent.rs` puts it there).
//
// It says what a page holds as plain lines in the order of the page, with a number at everything
// that can be used, and it does what the agent asks by those numbers. What is the person's to do
// (sign in, pay, send, delete) it never does by itself: it says so, and the app asks them.
(() => {
  if (globalThis.pp) return;

  const numbers = new WeakMap();
  const things = new Map();
  let next = 1;
  /** Fields whose words are none of an agent's business: filled in from Passwords. */
  const kept = new WeakSet();
  /** Fields with the person's name, email or phone in a booking: not read out, but a picture of the
   *  page is for them and may show it. */
  const theirs = new WeakSet();
  /** While an appointment is booked with nobody looking on, more is the person's to say (below).
   *  `typed`: something about them was put into this site, or they are signed in there. */
  let booking = null;
  /** The lines as they were last told, to say what is new after a click. */
  let told = null;
  let changedAt = performance.now();

  const PART = 12000;
  const MOST = 40000;

  const clean = (s) => (s || "").replace(/[\s\u200b\u00a0]+/g, " ").trim();
  const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  const isEl = (n, ...names) => n && n.nodeType === 1 && names.includes(n.localName);

  const watched = new WeakSet();
  const watch = (root) => {
    if (watched.has(root)) return;
    watched.add(root);
    new MutationObserver(() => (changedAt = performance.now())).observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class", "style", "hidden", "open", "aria-expanded", "disabled"] });
  };

  // ---- what a thing is ----------------------------------------------------------------------------

  const ROLES = ["button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "combobox", "textbox", "searchbox", "slider", "spinbutton", "treeitem"];
  const textual = (e) => isEl(e, "textarea") || (isEl(e, "input") && !["checkbox", "radio", "button", "submit", "reset", "image", "file", "range", "color", "hidden"].includes(e.type));
  const editable = (e) => e.isContentEditable && !e.parentElement?.isContentEditable;

  function kindOf(e, style) {
    const role = (e.getAttribute("role") || "").trim().toLowerCase().split(" ")[0];
    if (isEl(e, "input")) {
      if (e.type === "hidden") return null;
      if (e.type === "checkbox" || e.type === "radio") return e.type;
      if (["button", "submit", "reset", "image"].includes(e.type)) return "button";
      if (e.type === "file") return "file";
      return "field";
    }
    if (isEl(e, "textarea") || editable(e)) return "field";
    if (isEl(e, "select")) return "list";
    if (ROLES.includes(role)) return role === "textbox" || role === "searchbox" ? "field" : role;
    if (isEl(e, "button", "summary")) return "button";
    if (isEl(e, "a") && e.hasAttribute("href")) return "link";
    if (e.hasAttribute("onclick")) return "button";
    // Made of a plain box: the pointer turns into a hand on it, and not only because it did around it.
    if (style && style.cursor === "pointer" && !isEl(e, "label", "body", "html", "option")) {
      const up = e.parentElement;
      if (up && getComputedStyle(up).cursor !== "pointer" && !e.closest("a[href],button,label")) return "button";
    }
    return null;
  }

  const byIds = (e, ids) => clean((ids || "").split(/\s+/).map((i) => i && e.getRootNode().getElementById?.(i)?.textContent).join(" "));
  function labelOf(e) {
    const own = clean(e.getAttribute("aria-label")) || byIds(e, e.getAttribute("aria-labelledby"));
    if (own) return own;
    if (e.labels?.length) return clean([...e.labels].map((l) => l.innerText || l.textContent).join(" "));
    return clean(e.getAttribute("placeholder") || e.getAttribute("title") || e.getAttribute("alt") || e.name || "");
  }
  /** What a button or a link says of itself. */
  function nameOf(e) {
    if (isEl(e, "input")) return clean(["submit", "button", "reset"].includes(e.type) ? e.value || (e.type === "submit" ? "Submit" : "") : "") || labelOf(e);
    const said = clean(e.innerText || e.textContent);
    if (said) return said;
    const inner = e.querySelector?.("[aria-label],[title],img[alt],svg title");
    return clean(e.getAttribute("aria-label")) || byIds(e, e.getAttribute("aria-labelledby")) || clean(e.getAttribute("title")) || clean(inner?.getAttribute("aria-label") || inner?.getAttribute("title") || inner?.getAttribute("alt") || (isEl(inner, "title") ? inner.textContent : ""));
  }
  /** All its names: a page may show one word and mean another. */
  const allNames = (e) => [...new Set([nameOf(e), clean(e.getAttribute("aria-label")), clean(e.getAttribute("title")), isEl(e, "input") ? clean(e.value) : ""])].filter(Boolean).join(" / ");

  const SECRET = /one-time-code|^cc-|current-password|new-password/i;
  const SECRET_WORDS = /pass ?word|passcode|passphrase|\bpin\b|\botp\b|\b2fa\b|(verification|security|authentication|authenticator|confirmation|one[- ]?time|sms|login|6[- ]digit) ?code|\bcv[cv]2?\b|\bcvn\b|card ?(number|no\b)|cardnumber|name on card|expir(y|ation)|\biban\b|account ?(number|no\b)|sort ?code|routing|\bbsb\b|tax file|\btfn\b|\bssn\b|social security|passport|licen[cs]e (number|no\b)|medicare|seed phrase|private key|recovery (code|phrase|key)|api[- ]?key/i;
  /** A password, a code, a card: never read out, never typed by an agent. */
  function secret(e) {
    if (isEl(e, "input") && e.type === "password") return true;
    if (!textual(e) && !isEl(e, "select")) return false;
    if (SECRET.test(e.getAttribute("autocomplete") || "")) return true;
    const called = `${labelOf(e)} ${e.getAttribute("placeholder") || ""} ${(e.name || "").replace(/[_-]+/g, " ")} ${(e.id || "").replace(/[_-]+/g, " ")}`;
    // A search for "passport" or "sort code" is neither.
    return SECRET_WORDS.test(called) && e.type !== "search" && !inSearch(e);
  }
  const inSearch = (e) => {
    const form = e.form || e.closest?.("form,[role=search]");
    return e.type === "search" || e.getAttribute("role") === "searchbox" || !!e.closest?.("[role=search]") || (!!form && (form.getAttribute("role") === "search" || !!form.querySelector?.("input[type=search]") || (!!form.elements && [...form.elements].filter((x) => textual(x)).length === 1 && /search|query|^q$|^s$/i.test([...form.elements].filter((x) => textual(x)).map((x) => `${x.name} ${x.placeholder} ${labelOf(x)}`).join(" ")))));
  };

  function numberOf(e) {
    let n = numbers.get(e);
    if (!n) {
      n = next++;
      numbers.set(e, n);
      things.set(n, new WeakRef(e));
    }
    return n;
  }

  // ---- reading ------------------------------------------------------------------------------------

  const SKIP = new Set(["script", "style", "noscript", "template", "head", "link", "meta", "object", "source", "track", "param"]);

  /** What is behind a dialog that has to be dealt with first is left for later. */
  function modal(doc) {
    const open = [...doc.querySelectorAll("dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true]")].filter((d) => d.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) && d.getBoundingClientRect().height > 40 && clean(d.innerText));
    return open.find((d) => !open.some((o) => o !== d && o.contains(d))) || null;
  }

  function lines() {
    const out = [];
    let line = "";
    let seen = 0;
    let depth = 0;
    const end = () => {
      const l = line.replace(/ +/g, " ").trim();
      line = "";
      if (l && l !== "-" && l !== "|" && l !== out[out.length - 1]) out.push(l);
    };
    const add = (s) => {
      if (s) line += (line && !line.endsWith(" ") && !/^[\s.,;:!?)\]%]/.test(s) ? " " : "") + s;
    };

    const field = (e, kind) => {
      const n = numberOf(e);
      const about = [];
      const label = cut(labelOf(e), 120);
      if (label) about.push(`"${label}"`);
      if (e.required || e.getAttribute("aria-required") === "true") about.push("required");
      if (e.disabled || e.readOnly || e.getAttribute("aria-disabled") === "true") about.push("cannot be changed");
      let value = "";
      if (kind === "file") value = "for a file: only the person can choose one";
      else if (kind === "checkbox" || kind === "radio" || kind === "switch") value = (e.checked ?? e.getAttribute("aria-checked") === "true") ? "on" : "off";
      else if (secret(e) || kept.has(e) || theirs.has(e)) value = (isEl(e, "input", "textarea", "select") ? e.value : clean(e.textContent)) ? (booking ? "(filled in)" : "filled in, not shown") : "empty";
      else if (kind === "list") {
        const all = [...e.options].filter((o) => !o.disabled || o.selected).map((o) => clean(o.label));
        value = `${clean(e.selectedOptions[0]?.label) || "nothing"} (of ${all.length}: ${cut(all.slice(0, 40).join(" / "), 700)})`;
      } else if (textual(e)) value = e.value ? cut(clean(e.value), 400) : "empty";
      else value = cut(clean(e.innerText), 800) || "empty";
      if (isEl(e, "input") && !["text", "field"].includes(e.type) && kind === "field") about.push(e.type);
      add(`[${n} ${kind}${about.length ? ` ${about.join(", ")}` : ""}: ${value}]`);
    };

    const walk = (node, inPre) => {
      if (seen > MOST) return;
      if (node.nodeType === 3) {
        const t = node.data;
        if (inPre && t.includes("\n")) {
          t.split("\n").forEach((l, i) => {
            if (i) end();
            add(l.trimEnd());
          });
        } else if (/\S/.test(t)) {
          if (/^\s/.test(t)) line += " ";
          line += t.replace(/[\s\u200b\u00a0]+/g, " ");
        } else if (line) line += " ";
        return;
      }
      if (node.nodeType !== 1 || SKIP.has(node.localName)) return;
      seen++;
      const e = node;
      const style = getComputedStyle(e);
      if (style.display === "none") return;
      const shown = style.visibility !== "hidden" && style.visibility !== "collapse";
      if (e.getAttribute("aria-hidden") === "true" && !e.querySelector("a,button,input,select,textarea")) return;
      if (e.localName === "br") return end();
      const inline = /^(inline|contents|ruby)/.test(style.display);
      const cell = e.localName === "td" || e.localName === "th" || style.display === "table-cell";
      if (!inline && !cell) end();
      if (e.localName === "hr") return;

      const kind = shown ? kindOf(e, style) : null;
      if (["field", "list", "file"].includes(kind) || (isEl(e, "input") && ["checkbox", "radio"].includes(kind))) {
        field(e, kind);
        if (!inline) end();
        return;
      }
      if (e.localName === "img" || (e.localName === "svg" && !kind)) {
        const alt = shown ? clean(e.getAttribute("alt") || e.getAttribute("aria-label")) : "";
        if (alt.length > 2) add(`(picture: ${cut(alt, 160)})`);
        return;
      }
      if (["video", "audio", "canvas", "embed"].includes(e.localName)) {
        if (shown) add(e.localName === "embed" && /pdf/.test(e.type) ? "(a PDF: its words cannot be read here, look shows it)" : e.localName === "canvas" ? "(a drawing: look shows it)" : `(${e.localName})`);
        return;
      }
      if (e.localName === "iframe") {
        let inside = null;
        try {
          inside = e.contentDocument;
        } catch {
          // Of another site.
        }
        const r = e.getBoundingClientRect();
        if (booking && shown && CHECKS.test(e.src)) {
          if (r.width > 60 && r.height > 40) add("(a check that a person is there: only the person can do it)");
          return;
        }
        if (inside?.body && shown) {
          end();
          watch(inside);
          walk(inside.body, false);
          end();
        } else if (shown && r.width > 60 && r.height > 40) {
          let host = "";
          try {
            host = new URL(e.src).host;
          } catch {
            // Without an address.
          }
          const open = booking && /^https?:/.test(e.src) && e.src.length < 1500 ? ` Open it by itself to use it: ${e.src}` : "";
          if (host) add(`(a part of the page that comes from ${host} and cannot be read or used here${labelOf(e) ? `: ${cut(labelOf(e), 80)}` : ""}${open})`);
        }
        return;
      }

      const h = /^h([1-6])$/.exec(e.localName) || (e.getAttribute("role") === "heading" ? [0, e.getAttribute("aria-level") || 2] : null);
      if (h) {
        end();
        line = `${"#".repeat(Math.min(6, Number(h[1]) || 2))} `;
      } else if (e.localName === "li" || style.display === "list-item") {
        end();
        line = `${"  ".repeat(Math.max(0, Math.min(3, depth - 1)))}- `;
      } else if (cell && /\S/.test(line)) line += " | ";

      if (kind) {
        const what = [kind];
        if (kind === "link") {
          try {
            const to = new URL(e.href, location.href);
            if (/^https?:$/.test(to.protocol) && to.host !== location.host) what.push(`to ${to.host}`);
            else if (!/^(https?|javascript):$/.test(to.protocol)) what.push(to.protocol.replace(":", ""));
          } catch {
            // Leads nowhere.
          }
        }
        const state = { "aria-expanded": ["open", "closed"], "aria-selected": ["chosen", ""], "aria-checked": ["on", "off"], "aria-pressed": ["on", "off"], "aria-current": ["here", ""] };
        for (const [k, [yes, no]] of Object.entries(state)) {
          const v = e.getAttribute(k);
          if (v && (v !== "false" || no)) what.push(v === "false" ? no : yes);
        }
        if (e.disabled || e.getAttribute("aria-disabled") === "true") what.push("cannot be used now");
        add(`[${numberOf(e)} ${what.join(", ")}]`);
        const said = clean(e.innerText || (isEl(e, "input") ? "" : e.textContent));
        if (!said || isEl(e, "input")) add(cut(nameOf(e), 160) || "(no name)");
        if (isEl(e, "input")) return;
      }

      const list = e.localName === "ul" || e.localName === "ol";
      if (list) depth++;
      const pre = inPre || /^pre/.test(style.whiteSpace);
      const kids = e.shadowRoot ? (watch(e.shadowRoot), e.shadowRoot.childNodes) : e.localName === "slot" && e.assignedNodes().length ? e.assignedNodes() : e.childNodes;
      if (shown || e.childElementCount) {
        for (const k of e.localName === "details" && !e.open ? [...kids].filter((x) => isEl(x, "summary")) : kids) if (shown || k.nodeType === 1) walk(k, pre);
      }
      if (list) depth--;
      if ((!inline && !cell) || h) end();
    };

    watch(document);
    if (!document.body) return ["(the page is still empty)"];
    const over = modal(document);
    if (over) {
      out.push("(This is open over the page:)");
      walk(over, false);
      end();
      out.push("(The page behind it:)");
    }
    walk(document.body, false);
    end();
    if (seen > MOST) out.push("(the page is too long to be read whole: use find)");
    return out;
  }

  function parts(all) {
    const out = [[]];
    let size = 0;
    for (const l of all) {
      if (size + l.length > PART && out[out.length - 1].length) {
        out.push([]);
        size = 0;
      }
      out[out.length - 1].push(cut(l, PART));
      size += l.length + 1;
    }
    return out;
  }

  const place = () => {
    const h = document.scrollingElement;
    const far = h ? h.scrollHeight - h.clientHeight : 0;
    return far > 60 ? `Scrolled ${Math.round((h.scrollTop / far) * 100)}% down.` : "";
  };

  function read({ part, find, most }) {
    const all = lines();
    told = all;
    const selection = clean(String(getSelection() || ""));
    const page = { url: location.href, title: clean(document.title), selection: cut(selection, 4000), place: place() };
    if (find) {
      const words = clean(find).toLowerCase();
      const hits = all.map((l, i) => (l.toLowerCase().includes(words) ? i : -1)).filter((i) => i >= 0);
      const near = new Set(hits.slice(0, 30).flatMap((i) => [i - 2, i - 1, i, i + 1, i + 2, i + 3]));
      const text = [];
      let last = -1;
      for (const i of [...near].filter((i) => i >= 0 && i < all.length).sort((a, b) => a - b)) {
        if (last >= 0 && i > last + 1) text.push("…");
        text.push(all[i]);
        last = i;
      }
      return { ...page, found: hits.length, text: cut(text.join("\n"), PART) };
    }
    if (most) {
      const text = all.join("\n");
      return { ...page, text: cut(text, most), more: text.length > most };
    }
    const p = parts(all);
    const at = Math.min(Math.max(1, part || 1), p.length);
    return { ...page, part: at, parts: p.length, text: p[at - 1].join("\n") };
  }

  /** What is on the page now that was not when it was last told. */
  function news() {
    if (!told) return null;
    const had = new Map();
    for (const l of told) had.set(l, (had.get(l) || 0) + 1);
    const all = lines();
    const fresh = [];
    for (const l of all) {
      const n = had.get(l) || 0;
      if (n) had.set(l, n - 1);
      else fresh.push(l);
    }
    const gone = [...had.values()].reduce((a, b) => a + b, 0);
    told = all;
    return { url: location.href, title: clean(document.title), place: place(), fresh: cut(fresh.join("\n"), 5000), gone, all: all.length };
  }

  // ---- what is the person's to decide ----------------------------------------------------------------

  const PAY = /\b(pay( now| with| and| \W?\d)?|buy (it )?now|buy with|place (your |my |the )?(order|bid)|order now|order (and|&) pay|(complete|confirm|submit|finali[sz]e) (your |my |the )?(order|purchase|payment|checkout|transaction)|purchase|1-click|donate|bid now|top up|add funds|deposit|withdraw|send money|transfer( money| funds| now)?|start (my |your )?(free )?trial|subscribe (for|now|and pay)|upgrade (now|plan|to)|jetzt kaufen|zahlungspflichtig|bezahlen|acheter|payer|comprar ahora|pagar|acquista|paga)\b/i;
  const PAY_ONLY = /^(pay|buy|checkout and pay|purchase|donate)$/i;
  const SIGN = /\b((sign|log) ?(in|on|up)|continue|connect|join|register) (with|using|via) (google|apple|facebook|microsoft|github|x|twitter|amazon|linkedin|a passkey|passkey|sso|email)\b|\bpasskey\b/i;
  const TELL = /\b(send|post|publish|tweet|reply|submit|invite|comment|share now|forward|delete|erase|deactivate|close (my |your )?account|confirm|book( now| it| this)?|reserve|rsvp|apply (now|for)|register|sign up|create (an? |my )?account|enrol+|unsubscribe|subscribe|cancel (my |your |the |this )?(order|booking|subscription|plan|membership|appointment|reservation|account)|i agree|agree|accept|authori[sz]e|allow access|grant|approve|request (a |to )|call now|start (a )?call|save and send|report|block|leave (group|meeting)|vote|sign (now|document|here)|log ?out|sign ?out|check ?in|absenden|senden|envoyer|enviar|invia|l[öo]schen|supprimer|eliminar)\b/i;
  const TELL_LINK = /\b(unsubscribe|delete|deactivate|confirm|cancel (my |your |the |this )?(order|booking|subscription|plan|membership|appointment|reservation|account)|accept|approve|authori[sz]e|log ?out|sign ?out)\b/i;
  const COOKIES = /cookie|consent|gdpr|onetrust|didomi|cmp|privacy (choices|preferences|settings)/i;

  function aboutCookies(e) {
    for (let x = e, i = 0; x && i < 9; x = x.parentElement || x.getRootNode()?.host, i++) {
      if (x === document.body || x === document.documentElement) return false;
      const called = `${x.id} ${typeof x.className === "string" ? x.className : ""} ${x.getAttribute?.("aria-label") || ""}`;
      if (COOKIES.test(called)) return true;
      const pos = getComputedStyle(x).position;
      if ((pos === "fixed" || pos === "sticky" || x.getAttribute?.("role") === "dialog") && COOKIES.test((x.innerText || "").slice(0, 3000))) return true;
    }
    return false;
  }
  const formOf = (e) => e.form || e.closest?.("form") || null;
  const visible = (e) => e.checkVisibility?.({ visibilityProperty: true }) !== false && e.getClientRects().length > 0;
  const hasPassword = (form) => !!form && [...form.querySelectorAll("input[type=password]")].some(visible);
  const PAYERS = /stripe|braintree|adyen|paypal|squareup|checkout\.com|klarna|afterpay|worldpay|cybersource|recurly|paddle|razorpay|mollie|eway|windcave/i;
  function paysHere(form) {
    const root = form || document;
    if ([...root.querySelectorAll('input[autocomplete^="cc-"],input[name*="cardnumber" i],input[id*="cardnumber" i]')].some(visible)) return true;
    return [...root.querySelectorAll("iframe[src]")].some((f) => {
      const r = f.getBoundingClientRect();
      return r.width > 80 && r.height > 20 && visible(f) && PAYERS.test(f.src);
    });
  }
  const wrote = (form) => !!form && [...form.querySelectorAll("textarea,[contenteditable]")].some((t) => clean(t.value ?? t.innerText).length > 0);

  /** Why the app should ask first, or `null`. */
  function risk(e, enter) {
    const r = riskOf(e, enter);
    return booking ? careful(e, enter, r) : r;
  }
  function riskOf(e, enter) {
    const names = allNames(e);
    const form = formOf(e);
    const real = isEl(e, "a") && /^https?:/.test(e.href) && !(e.getAttribute("href") || "").startsWith("#") && e.getAttribute("role") !== "button";
    const kind = kindOf(e, getComputedStyle(e));
    const sends = enter || (isEl(e, "button", "input") && (e.type === "submit" || e.type === "image") && !!form);
    const say = (why) => ({ why, label: cut(enter ? nameOf(form?.querySelector("[type=submit],button:not([type=button])") || e) || "Enter" : names, 90) });
    if (kind === "file") return say("file");
    if (isEl(e, "a") && /^(mailto|tel|sms|facetime|skype|whatsapp|ms-[a-z-]+):/i.test(e.getAttribute("href") || "")) return say("app");
    if (isEl(e, "a") && (e.hasAttribute("download") || /\.(exe|msi|bat|cmd|ps1|scr|jar|dmg|pkg|zip|rar|7z|iso|apk)([?#]|$)/i.test(e.href))) return say("download");
    if (SIGN.test(names)) return say("sign_in");
    if (!real) {
      if (sends && hasPassword(form)) return say("sign_in");
      if (PAY.test(names) || PAY_ONLY.test(names)) return say("pay");
      if (sends && paysHere(form)) return say("pay");
    }
    if (aboutCookies(e)) return null;
    if (["checkbox", "radio", "switch"].includes(kind)) return /\b(agree|accept|consent|terms|authori[sz]e)\b/i.test(`${labelOf(e)} ${names}`) ? say("confirm") : null;
    if (real) return TELL_LINK.test(names) && names.length < 60 ? say("confirm") : null;
    if (["tab", "option", "treeitem", "combobox"].includes(kind) || inSearch(e) || (sends && form && (form.method || "get") === "get" && !wrote(form))) return names.length < 60 && /\b(delete|send)\b/i.test(names) ? say("confirm") : null;
    // A card of a list that is one big button tells a story, and only a button tells what it does.
    if (names.length < 80 && TELL.test(names)) return say("confirm");
    if (sends && wrote(form)) return say("confirm");
    return null;
  }

  // ---- while an appointment is booked ----------------------------------------------------------------
  // Nobody is looking on, and the server says what to press. So every button that could be the last
  // one comes back as a question, and only what plainly goes on to the next page is called a step.

  const CHECKS = /\/recaptcha\/|hcaptcha\.com|challenges\.cloudflare\.com|\/cdn-cgi\/challenge-platform|arkoselabs|funcaptcha|captcha-delivery\.com|geo\.captcha|geetest/i;
  const HUMAN = /\b(not a robot|i'?m human|i am (a )?human|verify (that )?(you are|you're|i am|i'm) (a )?(human|person|not a robot))\b/i;
  const WALL = /^(just a moment|attention required|checking (your|if the) |one more step|security check|verify(ing)? (that )?you are|verification required|are you (a )?(human|robot|person)|access (to this page has been )?denied|pardon our interruption|please verify)/i;
  const HUMAN_SAYS = "It wants to know that you are a person";

  const inCheck = (e) => {
    for (let w = e.ownerDocument.defaultView; w && w !== w.parent; w = w.parent) {
      try {
        if (CHECKS.test(w.location.href) || CHECKS.test(w.frameElement?.src || "")) return true;
      } catch {
        return false;
      }
    }
    return !!e.closest?.(".g-recaptcha,.h-captcha,.cf-turnstile,#px-captcha,.geetest_holder");
  };
  /** In sight, and not put away to where nobody looks. */
  const inSight = (e, w, h) => {
    const r = e.getBoundingClientRect();
    return visible(e) && r.width >= w && r.height >= h && r.right > 0 && r.top + scrollY > -50 && getComputedStyle(e).opacity !== "0";
  };
  const answered = (name) => [...document.querySelectorAll(`[name="${name}"]`)].some((x) => x.value);
  /** A box to tick that is still to be ticked. Many pages have one that lets nearly everybody by unseen: not that. */
  function box() {
    const of = (name) => (e) => !answered(name) && inSight(e, 200, 40);
    const frames = [...document.querySelectorAll("iframe[src]")];
    return (
      frames.filter((f) => /\/recaptcha\/(api2|enterprise)\/anchor/.test(f.src) && !/[?&]size=invisible/.test(f.src)).some(of("g-recaptcha-response")) ||
      frames.filter((f) => /hcaptcha\.com/.test(f.src) && /frame=checkbox/.test(f.src) && !/size=invisible/.test(f.src)).some(of("h-captcha-response")) ||
      [...document.querySelectorAll(".cf-turnstile"), ...frames.filter((f) => /challenges\.cloudflare\.com|\/cdn-cgi\/challenge-platform/.test(f.src))].some(of("cf-turnstile-response"))
    );
  }
  /** Something that wants to know whether a person is there, and has to be done before anything else.
   *  `soon`: it may let the page through by itself in a moment. */
  function human() {
    const say = (soon) => ({ why: "human", label: HUMAN_SAYS, soon });
    const words = clean(document.body?.innerText);
    if (words.length < 1500 && (WALL.test(clean(document.title)) || WALL.test(words) || (HUMAN.test(words) && words.length < 600))) return say(true);
    const frames = [...document.querySelectorAll("iframe[src]")];
    const puzzle = frames.some((f) => (/\/recaptcha\/(api2|enterprise)\/bframe/.test(f.src) || (/hcaptcha\.com/.test(f.src) && /frame=challenge/.test(f.src)) || /arkoselabs|funcaptcha|captcha-delivery\.com|geo\.captcha/i.test(f.src)) && inSight(f, 200, 150));
    if (puzzle || [...document.querySelectorAll("#px-captcha,.geetest_panel,.geetest_box")].some((e) => inSight(e, 150, 40))) return say(false);
    // A box beside a form that is not filled in yet is for later: pressing the form's button tells.
    const left = fieldsOf().some((e) => (textual(e) || isEl(e, "select")) && visible(e) && !e.disabled && !e.value && !inSearch(e) && !/captcha|turnstile/.test(e.name));
    return box() && !left ? say(true) : null;
  }

  const GO = /^((next|continue|proceed|go on)\b|(choose|select|pick|search)\b|check (for )?availability|(see|show|view|find|check) ((the|all|our|available|free|open|next|other|a|an) )*(times?|dates?|days?|availability|appointments?|slots?|services?|prices|staff|locations?|calendar|options)\b)/i;
  const GO_ONLY = /^(next( step)?|continue|proceed|go on)\W*$/i;
  const COMMITS = /\b(book|booking|reserve|reservation|confirm|finish|complete|finali[sz]e|done|schedule|make|submit|place|lock|secure|hold|claim|yes|ok(ay)?|agree|accept|request|order|check ?out|join|register|enrol|enroll|wait ?list|payment|save|send|buchen|reservieren|best[äa]tigen|r[ée]server|confirmer|valider|reservar|confirmar|prenota|conferma|boeken|bevestigen)\b/i;
  const LATE = /confirm|review|summary|check-?out|payment|\bpay\b|finali[sz]e|complete|overview|(last|final)[- ]step|check your|your (booking|appointment|reservation|details|visit|order)|almost (done|there)/i;
  const NEAR = /\b(book(s|ed|ing|ings)?|reserv(e|es|ed|ation|ing)|confirm\w*|complet(e|es|ing)|finali[sz]\w*|finish\w*|review|summary|(last|final) step|almost (done|there)|by (continuing|clicking|pressing|proceeding|tapping|selecting|choosing|submitting|using|going)|agree\w*|accept\w*|consent\w*|terms|conditions|polic(y|ies)|cancell?ation\w*|no[- ]shows?|fees?|pay(s|ing|ment|ments|able)?|charge[sd]?|deposit|credit card|debit card|card|check ?out|total|amount due|your (appointment|visit|details|order)|instant(ly)?|one[- ]click|immediately)\b/i;
  /** What a page is called says nothing of what its button does. */
  const TITLE = /^(book|schedule|make|find|request|online)( (an?|your|my|online|in))* ?(appointments?|bookings?|visits?|times?|tables?|online|consultations?|sessions?)?( (online|now|today|here|with us))?[.!:]*$/i;
  const PLAIN = /^(back|go back|previous|prev|edit|change|close|cancel|clear|reset|(show|view|see|load|read) (more|less|all)( times| dates| days)?|more|less|expand|collapse|(open )?menu|help|info|zoom (in|out)|(next|previous|prev|earlier|later) (day|week|month|year|page|slide|dates|times)s?|(add|remove) (a )?note|[\W_]{1,3}|x)$/i;
  const WHEN = /\b((mon|tues?|wed(nes)?|thu(rs)?|fri|sat(ur)?|sun)(day)?|(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sept?(ember)?|oct(ober)?|nov(ember)?|dec(ember)?)|\d{1,4}(st|nd|rd|th)?([:.h]\d\d)?( ?[ap]\.?m\b\.?)?|today|tomorrow|morning|afternoon|evening|noon|at|of|from|to|the|and|available|free|open|spots?|slots?|times?|left|with|any)\b/gi;
  /** A day or a time, and nothing else. */
  const aTime = (names) => names.length < 90 && /\d|day\b/i.test(names) && !/[a-z]/i.test(names.replace(/\b[ap]\.?m\b\.?/gi, "").replace(WHEN, ""));

  const PERSON = /\b(name|e-?mail|phone|mobile|tel|telephone|address|street|birth|dob|contact)\b/i;
  const saysOf = (e) => `${labelOf(e)} ${e.getAttribute("placeholder") || ""} ${(e.name || "").replace(/[_-]+/g, " ")} ${e.getAttribute("autocomplete") || ""}`;
  /** A field for what is looked for, and not for who it is for. */
  const neutral = (e) => inSearch(e) || ["date", "time", "datetime-local", "month", "week", "number"].includes(e.type) || (!PERSON.test(saysOf(e)) && /\b(date|time|when|post ?code|zip|suburb|city|location|where|guests?|people|party|quantity|service|treatment|find|filter)\b/i.test(saysOf(e)));
  /** The page knows who the person is: from what was typed, or from a time before. */
  function knows() {
    if (booking.typed) return true;
    if (fieldsOf().some((e) => textual(e) && e.value && visible(e) && !neutral(e))) return true;
    return [...document.querySelectorAll("a,button,[role=button],[role=menuitem]")].some((e) => /^(log ?out|sign ?out|my (account|profile|bookings|appointments|details))$/i.test(clean(e.textContent)) && visible(e));
  }

  /** What is said around a button: its form, its section, and the lines before and after it. */
  function around(e) {
    const text = [];
    const from = (x) => {
      if (!x || x === document.body) return;
      const titles = [...x.querySelectorAll("h1,h2,h3,h4,legend,[role=heading]")].map((h) => clean(h.innerText)).filter((t) => TITLE.test(t));
      // Line by line, so that a title is taken away only where it stands by itself.
      text.push(...(x.innerText || "").split("\n").map(clean).filter((l) => l && !titles.includes(l)));
      // And piece by piece: words of two things beside each other run into one.
      const w = document.createTreeWalker(x, 4);
      const said = [];
      for (let n = w.nextNode(); n && said.length < 2000; n = w.nextNode()) if (/\S/.test(n.data) && n.parentElement && !SKIP.has(n.parentElement.localName) && visible(n.parentElement) && !titles.includes(clean(n.data))) said.push(clean(n.data));
      text.push(said.join(" "));
    };
    from(formOf(e));
    from(e.closest("section,fieldset,article,dialog,[role=dialog],[role=region],li,tr"));
    from(e.parentElement);
    const all = lines();
    const at = all.findIndex((l) => l.includes(`[${numberOf(e)} `));
    if (at >= 0) text.push(...all.slice(Math.max(0, at - 4), at + 5).filter((l) => !(l.startsWith("#") && TITLE.test(l.replace(/^#+ /, "")))));
    else text.push("review");
    return text.join("\n");
  }

  /** Does this button plainly do no more than go on? In doubt it does not. */
  function goesOn(e, names) {
    if (knows() || COMMITS.test(names) || TELL.test(names)) return false;
    const title = [document.title, ...[...document.querySelectorAll("h1,h2,[aria-current=step]")].map((h) => h.innerText)].map(clean).join("\n");
    if (LATE.test(`${location.pathname}\n${title}`)) return false;
    if (paysHere(null) || hasPassword(document) || wrote(document.body)) return false;
    return !NEAR.test(around(e));
  }

  function careful(e, enter, r) {
    const form = formOf(e);
    const button = enter ? form?.querySelector("[type=submit],button:not([type])") || null : e;
    const names = button ? allNames(button) : "";
    // What a box is worth to the site is no word of its own.
    const ticks = button && isEl(button, "input") && /^(checkbox|radio)$/.test(button.type);
    const label = (ticks ? cut(nameOf(button), 90) : r?.label) || cut(names || (enter ? "Enter" : "(a button without a name)"), 90);
    const say = (why, step) => (why === "confirm" ? { why, label, step: !!step } : { why, label: why === "human" ? HUMAN_SAYS : label });
    if (inCheck(e) || HUMAN.test(names)) return say("human");
    if (r && r.why !== "confirm") return r;
    const kind = kindOf(e, getComputedStyle(e));
    // Of a notice about cookies only what closes it, and only when it is about them.
    if (/^(accept|reject|decline|deny|allow|ok(ay)?|got it|only |necessary|essential|close|dismiss|manage|settings|save|agree|i agree|continue without|no,? thanks?|[×x✕])/i.test(names) && names.length < 50 && aboutCookies(e) && !fieldsOf(form || e.parentElement).some((x) => textual(x))) {
      for (let x = e.parentElement, i = 0; x && x !== document.body && i < 9; x = x.parentElement, i++) if (/cookie/i.test(x.innerText || "")) return null;
    }
    if (["checkbox", "radio", "switch"].includes(kind) && !enter) return r ? say("confirm") : null;
    const tells = names.length < 300 && (TELL.test(names) || COMMITS.test(names));
    if (!enter && isEl(e, "a") && /^https?:/.test(e.href) && !(e.getAttribute("href") || "").startsWith("#") && e.getAttribute("role") !== "button") {
      if (r) return say("confirm");
      if (!knows() || names.length > 120) return null;
      if (PAY.test(names)) return say("pay");
      return tells || GO_ONLY.test(names) ? say("confirm") : null;
    }
    const sends = enter || (isEl(e, "button", "input") && (e.type === "submit" || e.type === "image") && !!form);
    if (!enter && !tells && (PLAIN.test(names) || ["tab", "option", "treeitem", "combobox"].includes(kind))) return null;
    if (aTime(names) && !enter && !(sends && knows())) return knows() && /\b(instant(ly)?|one[- ]click|immediately|book(s|ed)? (at once|right away))\b/i.test(around(e)) ? say("confirm") : null;
    const goes = GO.test(names) && !tells;
    if ((tells || goes || sends) && box()) return say("human");
    if (inSearch(e) && !tells && !r) return null;
    if (r || tells) return say("confirm");
    if (goes) return say("confirm", goesOn(button, names));
    // A form that is sent, or anything at all once the page knows whose booking it is.
    return sends || knows() ? say("confirm") : null;
  }

  const get = (n) => {
    const e = things.get(n)?.deref();
    return e?.isConnected ? e : null;
  };
  const GONE = { error: "That is no longer on the page. Read it again: the numbers of what is still there stay the same." };

  const fire = (e, type, C, more) => e.dispatchEvent(new C(type, { bubbles: true, cancelable: true, composed: true, view: window, ...more }));

  function press(e) {
    e.scrollIntoView({ block: "center", behavior: "instant" });
    const r = e.getBoundingClientRect();
    const at = { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0, detail: 1 };
    const pointer = { ...at, pointerId: 1, pointerType: "mouse", isPrimary: true };
    fire(e, "pointerover", PointerEvent, pointer);
    fire(e, "mouseover", MouseEvent, at);
    fire(e, "mousemove", MouseEvent, at);
    fire(e, "pointerdown", PointerEvent, { ...pointer, buttons: 1 });
    if (fire(e, "mousedown", MouseEvent, { ...at, buttons: 1 })) e.focus?.({ preventScroll: true });
    fire(e, "pointerup", PointerEvent, pointer);
    fire(e, "mouseup", MouseEvent, at);
    e.click();
  }

  /** What a step says it was done to. */
  const called = (e) => cut(clean((labelOf(e) || nameOf(e) || "").replace(/["\n]/g, " ")), 60);

  /** `allowed`: what the person said yes to, by its name. */
  function click({ target, allowed }) {
    const e = get(target);
    if (!e) return GONE;
    if (e.disabled || e.getAttribute("aria-disabled") === "true") return { error: "That cannot be used now. Something else on the page may have to be filled in first." };
    const r = risk(e, false);
    if (r && ((r.why !== "confirm" && (booking || r.why !== "download")) || allowed !== r.label)) return { ask: r };
    told ??= lines();
    changedAt = performance.now();
    // Its name now: pressed, it may be gone.
    const did = called(e);
    press(e);
    return { done: true, did };
  }

  function type({ target, text, submit, allowed, private: own }) {
    const e = get(target);
    if (!e) return GONE;
    const kind = kindOf(e, getComputedStyle(e));
    if (e.disabled || e.readOnly) return { error: "That field cannot be changed now." };
    if (kind === "file") return { error: "Only the person can choose a file. Ask them to do it on the page." };
    if (booking && secret(e)) {
      const says = `${e.getAttribute("autocomplete") || ""} ${labelOf(e)} ${e.name || ""}`;
      const why = /cc-|card|cv[cv]|expir|iban|account ?n/i.test(says) && !/medicare|health|member/i.test(says) ? "pay" : e.type === "password" || /password|pass(code|phrase)|one-time|code|\bpin\b|otp|2fa/i.test(says) ? "sign_in" : "other";
      return { ask: { why, label: cut(called(e), 90) } };
    }
    if (secret(e)) return { error: "That is a password, a code or a number that only the person fills in. Get the rest ready and use ask_person." };
    told ??= lines();
    changedAt = performance.now();

    if (["checkbox", "radio", "switch"].includes(kind)) {
      const on = !/^(off|no|false|0|)$/i.test(clean(text));
      const now = e.checked ?? e.getAttribute("aria-checked") === "true";
      if (on === now) return { done: true, note: `It was ${on ? "on" : "off"} already.` };
      return click({ target, allowed });
    }
    if (isEl(e, "select")) {
      const want = clean(text).toLowerCase();
      const all = [...e.options].filter((o) => !o.disabled);
      const one = all.find((o) => clean(o.label).toLowerCase() === want) || all.find((o) => o.value.toLowerCase() === want) || all.find((o) => clean(o.label).toLowerCase().includes(want));
      if (!one) return { error: `It has no such choice. It has: ${cut(all.map((o) => clean(o.label)).join(" / "), 1500)}` };
      e.focus({ preventScroll: true });
      e.value = one.value;
      fire(e, "input", Event);
      fire(e, "change", Event);
      return { done: true, did: called(e) };
    }

    const box = textual(e) ? e : e.isContentEditable ? e : e.querySelector("input,textarea,[contenteditable]") || e;
    if (!textual(box) && !box.isContentEditable) return { error: "Nothing can be typed there." };
    if (secret(box)) return { error: "That is for the person to fill in." };
    const manyLines = !isEl(box, "input");
    const same = clean(box.value ?? box.innerText) === clean(text);
    if (!(submit && allowed && same)) {
      box.scrollIntoView({ block: "center", behavior: "instant" });
      box.focus({ preventScroll: true });
      kept.delete(box);
      theirs.delete(box);
      if (textual(box)) {
        const last = [...text].pop() || "";
        fire(box, "keydown", KeyboardEvent, { key: last });
        box.value = text;
        fire(box, "input", InputEvent, { inputType: "insertText", data: text });
        fire(box, "keyup", KeyboardEvent, { key: last });
        if (!submit) fire(box, "change", Event);
        if (text && !box.value) return { error: `The field did not take that.${{ date: " It wants a date like 2026-12-31.", time: " It wants a time like 17:30.", "datetime-local": " It wants 2026-12-31T17:30.", number: " It wants a number.", month: " It wants a month like 2026-12.", color: " It wants a colour like #ff8800." }[box.type] || ""}` };
      } else {
        const sel = getSelection();
        sel.selectAllChildren(box);
        document.execCommand(text ? "insertText" : "delete", false, text);
      }
    }
    const did = called(box);
    if (booking && own) theirs.add(box);
    // Whatever is said of them from here on goes with what is pressed next.
    const about = booking && !!text && (own || !neutral(box)) ? { about: true } : {};
    if (about.about) booking.typed = true;
    if (!submit) return { done: true, did, ...about };

    const form = formOf(box);
    const button = form?.querySelector("[type=submit],button:not([type])");
    let r = inSearch(box) ? null : risk(box, true);
    if (!r && button && !inSearch(box)) r = risk(button, false);
    // Enter in a box for messages sends one.
    const message = /message|comment|reply|chat|post|status|say something|write/i.test(`${labelOf(box)} ${box.getAttribute("placeholder") || ""} ${box.getAttribute("data-placeholder") || ""}`);
    if (!r && !inSearch(box) && (manyLines || message)) r = { why: "confirm", label: cut(`Send "${clean(text)}"`, 90) };
    if (r && (r.why !== "confirm" || allowed !== r.label)) return { ask: r, ...about };
    const key = { key: "Enter", code: "Enter", keyCode: 13, which: 13 };
    const go = fire(box, "keydown", KeyboardEvent, key) && fire(box, "keypress", KeyboardEvent, key);
    if (go && textual(box)) fire(box, "change", Event);
    if (go && form && !manyLines) form.requestSubmit(button && !button.disabled ? button : undefined);
    fire(box, "keyup", KeyboardEvent, key);
    return { done: true, did, ...about };
  }

  function scroll({ what, target }) {
    if (target) {
      const e = get(target);
      if (!e) return GONE;
      e.scrollIntoView({ block: "center", behavior: "instant" });
      return { done: true };
    }
    told ??= lines();
    changedAt = performance.now();
    // The page itself, or the part of it that scrolls in its place.
    let s = document.scrollingElement;
    if (!s || s.scrollHeight - s.clientHeight < 60) {
      let x = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
      while (x && !(x.scrollHeight - x.clientHeight > 60 && /auto|scroll/.test(getComputedStyle(x).overflowY))) x = x.parentElement;
      s = x || s;
    }
    if (!s) return { error: "This page does not scroll." };
    const from = s.scrollTop;
    const by = s.clientHeight * 0.85;
    s.scrollTo({ top: { up: from - by, top: 0, bottom: s.scrollHeight }[what] ?? from + by, behavior: "instant" });
    return { done: true, note: s.scrollTop === from ? "It does not go any further." : "" };
  }

  // ---- for the app itself --------------------------------------------------------------------------

  const fieldsOf = (root = document) => [...root.querySelectorAll("input,textarea,select")];
  let before = null;
  /** Around a filling-in from Passwords: what changed in between is not told to an agent. */
  function filling(on) {
    if (on) {
      before = new Map(fieldsOf().map((e) => [e, e.value]));
      return 0;
    }
    const names = [];
    for (const e of fieldsOf()) {
      if (e.type === "hidden" || !e.value || before?.get(e) === e.value) continue;
      kept.add(e);
      if (visible(e)) names.push(cut(labelOf(e), 40));
    }
    before = null;
    return names.filter(Boolean);
  }

  let covered = [];
  /** Before a picture is taken: what is not told in words is not shown either. */
  function cover(on) {
    // While somebody looks on it stays: put on and taken off all the time, the page never came to rest.
    if (on === "stay") {
      for (const e of fieldsOf()) if (e.value && (kept.has(e) || secret(e)) && !covered.some(([c]) => c === e)) covered.push([e, veil(e)]);
      return { there: document.readyState !== "loading" && !!document.body?.childElementCount };
    }
    for (const [e, was] of covered) e.style.setProperty("-webkit-text-security", was);
    covered = [];
    if (!on) return;
    for (const e of fieldsOf()) {
      if (!e.value || !(kept.has(e) || secret(e))) continue;
      covered.push([e, veil(e)]);
    }
  }
  function veil(e) {
    const was = e.style.getPropertyValue("-webkit-text-security");
    e.style.setProperty("-webkit-text-security", "disc");
    return was;
  }

  /** The page as a recipe is read from it: what it says of itself in data, and its words. */
  function source() {
    const jsonld = [...document.querySelectorAll('script[type="application/ld+json" i]')].map((s) => s.textContent).filter((t) => t.length < 400_000);
    // Read again apart from the page: nothing in it runs there.
    const copy = new DOMParser().parseFromString(document.documentElement.outerHTML.slice(0, 5_500_000), "text/html");
    for (const e of copy.querySelectorAll("script,style,link,svg,iframe,noscript,template,canvas,video,audio,input,textarea,select")) e.remove();
    const url = location.href.split("#")[0];
    return { url: url.length > 2000 ? location.origin + location.pathname.slice(0, 1500) : url, jsonld: jsonld.slice(0, 60), html: copy.documentElement.outerHTML.slice(0, 3_000_000) };
  }

  globalThis.pp = {
    /** Before each thing that is asked while an appointment is booked. */
    booking: (how) => void (booking = how),
    human,
    /** A field the app filled in itself (`booking/signin.js`), and how it knows one. */
    keep: (e) => void kept.add(e),
    fields: () => fieldsOf().filter((e) => (textual(e) || isEl(e, "select")) && visible(e) && !e.disabled),
    labelOf,
    nameOf,
    source,
    read,
    news,
    click,
    type,
    scroll,
    filling,
    cover,
    /** For how long nothing has changed, and whether the page is there. */
    quiet: () => {
      watch(document);
      return { still: performance.now() - changedAt, ready: document.readyState !== "loading", blank: location.href === "about:blank" };
    },
    has: (words) => clean(document.body?.innerText).toLowerCase().includes(clean(words).toLowerCase()),
  };
})();
