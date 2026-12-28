// Runs in every page, in the isolated world. It finds fields and asks the background
// for nothing it doesn't need. Secrets arrive only at fill time, for fields it checked,
// and are never kept. Its DOM footprint is one empty host element, shown only when a
// person focuses a field, carrying nothing about whether the vault's locked.
import { capture, type Captured, looksFailed, requestVerdict } from "../../../frontend/src/passwords/core/autofill/capture";
import { analyzePage, detailForm, type DomAdapter, type FillableElement, type FormInfo, inputsOnPage, isVisible, saysSignIn } from "../../../frontend/src/passwords/core/autofill/classify";
import { fillField, fillFields, type FillValues } from "../../../frontend/src/passwords/core/autofill/fill";
import { checkAtClick, fieldIsClear, fieldIsFillable, type GuardState, inViewport, showsOnFocus, visibilityV2 } from "../../../frontend/src/passwords/core/autofill/guard";
import { type OpenCare, openSteps } from "../../../frontend/src/passwords/core/autofill/flow";
import { TypingWatch } from "../../../frontend/src/passwords/core/autofill/learn";
import { applyRule, describeForm, learntFits, selectorFor } from "../../../frontend/src/passwords/core/autofill/rules";
import { randomUuid } from "../../../frontend/src/passwords/core/bytes";
import type { SiteRule } from "../../../frontend/src/passwords/core/model";
import { APP_BUILD, ext, type FrameRect, type FrameRef, type PageReport, type ToContent } from "./rpc";

/** The inline menu starts this tall and then fits its rows, up to the most. */
const MENU_START_H = 48;
const MENU_MAX_H = 240;
/** A frame smaller than this can't show the menu whole (a hosted card box is often 40 to
 *  70 px tall): the frame around it draws the menu instead (D137). */
const MENU_ROOM_H = 180;
const MENU_ROOM_W = 330;

const w = window as unknown as { __promptlyContent?: boolean };
// A document with an opaque origin (a site's sandboxed uploads, say) isn't the site its
// address says, whatever location.href claims. It doesn't get this script's attention.
if (!w.__promptlyContent && self.origin !== "null") {
  w.__promptlyContent = true;
  main();
}

const FIELD_TAGS = ["INPUT", "SELECT", "TEXTAREA"];

function isPassword(role: string): boolean {
  return role === "password" || role === "new-password" || role === "current-password";
}

declare const __TEST_BUILD__: boolean;
const TEST_BUILD = typeof __TEST_BUILD__ !== "undefined" && __TEST_BUILD__;

/** IntersectionObserver v2, which only Chromium has. */
function ioSupported(): boolean {
  return typeof IntersectionObserverEntry !== "undefined" && "isVisible" in IntersectionObserverEntry.prototype;
}

function watchVisibility(el: Element, onReading: (visible: boolean) => void): IntersectionObserver {
  const io = new IntersectionObserver(
    (entries) => onReading((entries[entries.length - 1] as unknown as { isVisible: boolean }).isVisible),
    { threshold: [0, 1], trackVisibility: true, delay: 100 } as IntersectionObserverInit,
  );
  io.observe(el);
  return io;
}

/** One reading for an element, or undefined if the browser can't say. */
function readVisibility(el: Element): Promise<boolean | undefined> {
  // A tab in the background has nothing on screen to read. Its answer means nothing.
  if (!ioSupported() || document.visibilityState !== "visible") return Promise.resolve(undefined);
  return new Promise((resolve) => {
    // A frame in another process reads false until its parent's answer gets to it, so
    // false only counts if it's still false when the time's up.
    let reading: boolean | undefined;
    const timer = setTimeout(() => {
      io.disconnect();
      resolve(reading);
    }, 500);
    const io = watchVisibility(el, (visible) => {
      reading = visible;
      if (!visible) return;
      clearTimeout(timer);
      io.disconnect();
      resolve(true);
    });
  });
}

function main() {
  const dom: DomAdapter = {
    shadowRoot: (el) => {
      const c = chrome as unknown as { dom?: { openOrClosedShadowRoot?: (e: Element) => ShadowRoot | null } };
      try {
        const viaApi = c.dom?.openOrClosedShadowRoot?.(el);
        if (viaApi) return viaApi;
      } catch {
        /* no such root */
      }
      // Firefox: on the element itself, visible to content scripts only.
      const ff = (el as unknown as { openOrClosedShadowRoot?: ShadowRoot | null }).openOrClosedShadowRoot;
      return ff ?? el.shadowRoot ?? null;
    },
  };

  let rule: SiteRule | null = null;
  /** The form a rule found, if it did. */
  let ruled: FormInfo | null = null;
  /** Only on a page the vault has a login for: which boxes someone types in, to learn from (D155). */
  let watch: TypingWatch | null = null;
  let forms: FormInfo[] = [];
  let best: FormInfo | null = null;
  let lastAnalysis = 0;
  let analyses = 0;
  let lastCapture: Captured | null = null;
  let lookAgain: ReturnType<typeof setTimeout> | null = null;

  // Noticing a submit that has no submit event: the password box a person typed in, what
  // it held, and what background requests said since. Page memory only.
  let dirty: { form: FormInfo; snapshot: Captured } | null = null;
  let gone: { snapshot: Captured; at: number } | null = null;
  let submittedAt = 0;
  let submittedPerf = 0;
  let requestOkAt = 0;
  let requests: PerformanceObserver | null = null;

  // What a person typed in a box, or we put there. A capture only trusts a password box
  // still holding exactly that: a page can set a value and submit with no one involved.
  const vouched = new WeakMap<Element, string>();
  // "On click" mode has no inline menu. Off until the background says otherwise.
  let inlineMenu = false;

  const roleOf = (el: EventTarget | null) => forms.flatMap((f) => f.fields).find((f) => f.el === el);

  /** The boxes that could get a value right now. Off-screen ones may yet be scrolled to. */
  const showing = (f: FormInfo["fields"][number]) => showsOnFocus(f.el, dom.shadowRoot);

  /** A box that is see-through until it's used, or has its label lying on it, shows itself
   *  once focused. It still has to pass the full check after that (readyToFill). */
  async function wake(el: FillableElement) {
    const ready = () => fieldIsFillable(el).ok && (!inViewport(el) || fieldIsClear(el, dom.shadowRoot).ok);
    if (ready() || !showsOnFocus(el, dom.shadowRoot)) return;
    el.focus({ preventScroll: true });
    for (let i = 0; i < 12 && !ready(); i++) await new Promise((r) => setTimeout(r, 50));
  }

  // When a person was last in this page, to tell two on one address apart (the app's browser).
  let usedAt = document.hasFocus() ? Date.now() : 0;
  let keyAt = 0;
  for (const kind of ["focus", "pointerdown", "keydown"]) {
    window.addEventListener(kind, (e) => {
      if (!e.isTrusted) return;
      usedAt = Date.now();
      if (kind !== "keydown") return;
      keyAt = usedAt;
      watch?.keydown(e.composedPath()[0] as Element, (e as KeyboardEvent).key ?? "");
    }, true);
  }

  /** While a person's details go in that they have just said yes to (the app's browser). */
  let details = false;

  function analyze() {
    const page = analyzePage(document, dom);
    forms = page.forms;
    best = page.best;
    ruled = null;
    if (rule) {
      const taught = applyRule(document, rule);
      if (taught && learntFits(rule, taught, forms)) {
        ruled = taught;
        forms = [taught, ...forms];
        best = taught;
      } else if (rule.never) {
        forms = [];
        best = null;
      }
    }
    const theirs = details ? detailForm(document, dom) : null;
    if (theirs) {
      forms = [theirs, ...forms];
      best = theirs;
    }
    lastAnalysis = Date.now();
    analyses++;
    noticeFormGone();
  }

  /** ``strict`` is for a fill: only boxes that can be seen count, so a hidden one isn't
   *  even sent a value. It takes layout, so ordinary reports don't. */
  /** For a bug report: the page's structure, and what was decided about each box and why. No values. */
  function diagnose(): string {
    analyze();
    const about = (el: Element) => {
      const r = el.getBoundingClientRect();
      return {
        name: el.getAttribute("name"),
        type: el.getAttribute("type"),
        size: [Math.round(r.width), Math.round(r.height)],
        tabindex: el.getAttribute("tabindex"),
        aria_hidden_above: !!el.closest('[aria-hidden="true"]'),
        visible: isVisible(el, dom),
        fillable: fieldIsFillable(el),
        on_screen: inViewport(el),
        clear: fieldIsClear(el, dom.shadowRoot),
        role: forms.flatMap((f) => f.fields).find((f) => f.el === el)?.role ?? null,
      };
    };
    return JSON.stringify(
      {
        structure: JSON.parse(describeForm(document, location.hostname)),
        decided: {
          frames: window.parent === window ? "top" : "framed",
          forms: forms.map((f) => ({ kind: f.kind, roles: f.fields.map((x) => x.role), has_submit: !!f.submit, submit_text: f.submit?.textContent?.trim().slice(0, 30) ?? null })),
          best: best?.kind ?? null,
          strict_field_count: report(true).fieldCount,
          boxes: [...document.querySelectorAll("input")].filter((i) => i.type !== "hidden" && i.type !== "checkbox").slice(0, 30).map(about),
          last_fill: lastFill,
        },
      },
      null,
      1,
    );
  }

  /** The kind of the form the menu's box is in: a date or a name box on a page that also
   *  has a card form somewhere isn't offered cards. */
  function menuKinds(): string[] | undefined {
    const box = menuField ?? liftedFor;
    if (!box) return undefined;
    const form = forms.find((f) => f.fields.some((x) => x.el === box));
    return form ? [form.kind] : undefined;
  }

  function report(strict = false): PageReport {
    const fields = strict ? (best?.fields ?? []).filter(showing) : best?.fields ?? [];
    return {
      url: location.href,
      origin: self.origin,
      kinds: forms.filter((f) => f.fields.length).map((f) => f.kind),
      best: best?.kind,
      passwordShown: strict && !fields.length ? [...document.querySelectorAll("input[type=password]")].some((el) => isVisible(el, dom)) : undefined,
      menuKinds: menuKinds(),
      roles: fields.map((f) => f.role),
      fieldCount: fields.length,
      // So the panel can say a cookie notice is in the way, rather than that there's nothing here.
      covered: strict && !fields.length && (best?.fields ?? []).some((f) => fieldIsFillable(f.el, { ownFade: true }).ok && inViewport(f.el) && fieldIsClear(f.el, dom.shadowRoot).reason === "covered"),
      top: window === window.top,
      ...(TEST_BUILD ? { analyses } : {}),
    };
  }

  // After an extension update or removal this frame is orphaned, and the call throws.
  const send = (m: unknown): Promise<unknown> => {
    try {
      return ext.runtime.sendMessage(m).catch(() => null);
    } catch {
      return Promise.resolve(null);
    }
  };

  function publish() {
    send({ t: "pageReport", report: report() });
  }

  // ---- A budgeted observer: SPAs add fields late, and some pages never stop changing. ----

  /** When the page has a moment: it comes first, above all while it is still loading. */
  const whenFree = (f: () => void) => (typeof requestIdleCallback === "function" ? requestIdleCallback(f, { timeout: 500 }) : setTimeout(f, 0));

  let pending = false;
  const schedule = () => {
    if (pending) return;
    pending = true;
    const wait = analyses > 60 ? 4000 : analyses > 20 ? 1200 : 250;
    setTimeout(() => whenFree(() => {
      pending = false;
      if (Date.now() - lastAnalysis < wait / 2) return schedule();
      analyze();
      publish();
      if (menuField && !menuField.isConnected) closeMenu();
      // A box that took focus before it was ready: if it still has focus, now's its turn.
      const waiting = focusWaiting;
      focusWaiting = null;
      if (waiting && inlineMenu && !host && !liftedFor && waiting.isConnected && focusedBox(document.activeElement) === waiting && roleOf(waiting)?.el === waiting && fieldIsFillable(waiting).ok) showMark(waiting);
    }), wait);
  };

  const hasField = (n: Node) => n.nodeType === 1 && ((n as Element).tagName === "INPUT" || !!(n as Element).querySelector?.("input,select,textarea"));

  // Whether a box around some fields was last seen shown. A step shown with
  // style="display:block", as jQuery's show() does it, adds nothing and changes no class.
  const shown = new WeakMap<Element, boolean>();
  function cameOrWent(t: Element): boolean {
    const s = getComputedStyle(t);
    const now = s.display !== "none" && s.visibility !== "hidden" && Number(s.opacity) > 0.05;
    const before = shown.get(t);
    shown.set(t, now);
    return before !== now;
  }

  const observer = new MutationObserver((records) => {
    if (pending) return;
    let looked = 0;
    let styled = 0;
    for (const r of records) {
      if (r.type === "attributes") {
        const t = r.target as Element;
        if (dirty || ["INPUT", "SELECT", "TEXTAREA", "FORM"].includes(t.tagName)) return schedule();
        // A step or a dialog shown by a class or a hidden attribute on the box around its
        // fields, with nothing added. Only a few looks per batch: animations change styles
        // many times a second.
        if (r.attributeName !== "style") {
          if (looked++ < 20 && t.querySelector?.("input,select,textarea")) return schedule();
        } else if (styled++ < 10 && t.querySelector?.("input,select,textarea") && cameOrWent(t)) return schedule();
        continue;
      }
      for (const n of r.addedNodes) {
        if (hasField(n) || (n as Element).shadowRoot) return schedule();
      }
      for (const n of r.removedNodes) {
        if (hasField(n)) return schedule();
      }
    }
  });

  function startObserving() {
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["type", "style", "class", "hidden", "disabled", "aria-hidden", "inert", "open"] });
  }

  // A step that slides or fades in is still see-through when its fields are added, and the
  // end of the animation changes no attribute. Its end is the moment to look again.
  const settled = (e: Event) => {
    const t = e.target as Element | null;
    if (e.isTrusted && t?.nodeType === 1 && (FIELD_TAGS.includes(t.tagName) || t.querySelector?.("input,select,textarea"))) schedule();
  };
  document.addEventListener("transitionend", settled, true);
  document.addEventListener("animationend", settled, true);

  // Routes that change with no field added or removed. schedule() is the same budget.
  // pushState can't be seen from here: the background tells us, from webNavigation.
  window.addEventListener("hashchange", schedule);
  window.addEventListener("popstate", schedule);

  async function hello(again = false) {
    const r = (await send({ t: "hello", url: location.href })) as { r?: { rule: SiteRule | null; pendingSave: boolean; submittedKind?: string; unlocked: boolean; inlineMenu: boolean; learn?: boolean; fills?: boolean } } | null;
    rule = r?.r?.rule ?? null;
    inlineMenu = !!r?.r?.inlineMenu && !isVaultPage();
    if (!r?.r?.learn || isVaultPage()) watch = null;
    else watch ??= new TypingWatch(document);
    // A tab nobody has looked at yet may be too small for its boxes to count as there at all.
    if (r?.r?.fills) whenSeen();
    if (!again) await new Promise<void>((done) => whenFree(done));
    analyze();
    publish();
    if (again) return;
    // A page that focused its own box before we were ready: that focus was its moment.
    const active = focusedBox(document.activeElement);
    if (active && inlineMenu && !host) offerFor(active);
    if (r?.r?.pendingSave) arrived(r.r.submittedKind ?? "signin");
  }

  let arriving: ReturnType<typeof setTimeout> | null = null;

  /** A new page with a save waiting, from a submit on the page before. If that form's
   *  back, or there's an error, the login failed and the page reloaded. */
  function arrived(kind: string) {
    if (window !== window.top || arriving) return;
    arriving = setTimeout(() => {
      arriving = null;
      if (looksFailed(document, { kind: kind as FormInfo["kind"] }, dom)) send({ t: "submitFailed" });
      else showSaveBar();
    }, 600);
  }

  // ---- The inline menu ---------------------------------------------------------------

  let host: HTMLElement | null = null;
  let frame: HTMLIFrameElement | null = null;
  let guard: GuardState | null = null;
  let tampered = false;
  let hostObserver: MutationObserver | null = null;
  let menuField: Element | null = null;
  let closedRoot: ShadowRoot | null = null;
  let io: IntersectionObserver | null = null;
  let ioReading: boolean | undefined;
  // Names this menu. Only the frame holding it speaks for the menu the click landed on.
  let menuToken: string | null = null;
  // Where the menu goes: under a box of ours, or under a box in a frame inside this one.
  let menuAnchor: (() => FrameRect) | null = null;
  // This frame drew the menu for a box in that frame (D137). Such a menu only suggests, but in the
  // app it fills a card it has asked about (D187).
  let relayFor: FrameRef | null = null;
  // The other side: our box, whose menu a bigger frame is drawing.
  let liftedFor: Element | null = null;

  const frameTooSmall = () => window.innerHeight < MENU_ROOM_H || window.innerWidth < MENU_ROOM_W;

  const newToken = () => {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  };

  function closeMenu() {
    hostObserver?.disconnect();
    hostObserver = null;
    io?.disconnect();
    io = null;
    ioReading = undefined;
    host?.remove();
    host = null;
    frame = null;
    guard = null;
    menuField = null;
    closedRoot = null;
    menuToken = null;
    menuAnchor = null;
    relayFor = null;
    if (liftedFor) {
      liftedFor = null;
      void send({ t: "menuUpClose" });
    }
  }

  /** The menu for a box of ours. In a frame too small to show it, the frame around this
   *  one draws it; if that can't be done, it's drawn here after all. */
  function openMenu(field: Element) {
    if (window !== window.top && frameTooSmall()) {
      closeMenu();
      liftedFor = field;
      const r = field.getBoundingClientRect();
      void send({ t: "menuUp", rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom } }).then((out) => {
        if (liftedFor !== field) return;
        if ((out as { r?: unknown } | null)?.r === true) return;
        liftedFor = null;
        if (focusedBox(document.activeElement) === field) drawMenu(field);
      });
      return;
    }
    drawMenu(field);
  }

  function drawMenu(field: Element, anchor?: () => FrameRect, source?: FrameRef) {
    closeMenu();
    tampered = false;
    menuField = field;
    menuAnchor = anchor ?? (() => field.getBoundingClientRect());
    relayFor = source ?? null;
    host = document.createElement("div");
    // No id, class or data attribute: nothing a script can read to learn about us.
    const shadow = host.attachShadow({ mode: "closed" });
    closedRoot = shadow;
    frame = document.createElement("iframe");
    menuToken = newToken();
    frame.src = `${ext.runtime.getURL("menu.html")}#${menuToken}`;
    frame.setAttribute("allow", "");
    // The same colour scheme as the menu page, or the browser paints the frame's empty
    // part as a solid block.
    frame.setAttribute("style", `all:initial;display:block;width:320px;height:${MENU_START_H}px;border:0;background:transparent;color-scheme:light dark`);
    shadow.appendChild(frame);
    const r = menuAnchor();
    const top = Math.max(4, Math.min(r.bottom + 4, window.innerHeight - MENU_START_H - 8));
    const left = Math.max(4, Math.min(r.left, window.innerWidth - 328));
    host.setAttribute(
      "style",
      `all:initial;position:fixed;left:${left}px;top:${top}px;width:320px;height:${MENU_START_H}px;z-index:2147483647;display:block;opacity:1;border:0;padding:0;margin:0;overflow:hidden;inset:auto;background:transparent`,
    );
    // Style it again with inset so a page's popover rules can't move it.
    host.style.setProperty("left", `${left}px`, "important");
    host.style.setProperty("top", `${top}px`, "important");
    host.style.setProperty("height", `${MENU_START_H}px`, "important");
    for (const [k, v] of [["opacity", "1"], ["visibility", "visible"], ["display", "block"], ["filter", "none"], ["clip-path", "none"], ["mask-image", "none"], ["transform", "none"], ["mix-blend-mode", "normal"], ["position", "fixed"], ["pointer-events", "auto"]]) {
      host.style.setProperty(k, v, "important");
    }
    host.setAttribute("popover", "manual");
    document.documentElement.appendChild(host);
    try {
      host.showPopover();
    } catch {
      /* older browsers: it's still last in the DOM at the top z-index */
    }
    const b = host.getBoundingClientRect();
    guard = { shownAt: performance.now(), rect: { left: b.left, top: b.top, width: b.width, height: b.height } };
    if (ioSupported()) {
      io = watchVisibility(host, (visible) => {
        ioReading = visible;
      });
    }
    hostObserver = new MutationObserver(() => {
      tampered = true;
    });
    hostObserver.observe(host, { attributes: true, attributeFilter: ["style", "class", "popover", "hidden"] });
    // Tampering with the document around it is checked at click time.
    new MutationObserver((_, obs) => {
      if (!host) return obs.disconnect();
      if (document.documentElement.lastElementChild !== host) tampered = true;
    }).observe(document.documentElement, { childList: true });
  }

  /** The menu says how tall its rows are, and the box fits them, so there's no empty
   *  block over the page. Ours to do, so it isn't tampering; if the box has to move up to
   *  stay on screen, the wait before a click counts starts again. */
  function resizeMenu(h: number) {
    if (!host || !frame || !guard || !menuField || !menuAnchor) return;
    const height = Math.max(24, Math.min(MENU_MAX_H, Math.ceil(h)));
    const r = menuAnchor();
    const top = Math.max(4, Math.min(r.bottom + 4, window.innerHeight - height - 8));
    frame.style.setProperty("height", `${height}px`);
    host.style.setProperty("height", `${height}px`, "important");
    const moved = Math.abs(top - guard.rect.top) > 1;
    if (moved) host.style.setProperty("top", `${top}px`, "important");
    hostObserver?.takeRecords();
    const b = host.getBoundingClientRect();
    guard = { shownAt: moved ? performance.now() : guard.shownAt, rect: { left: b.left, top: b.top, width: b.width, height: b.height } };
  }

  /** The frame element that has focus here: when a box inside one of our iframes has
   *  focus, this document's active element is that iframe. Read from the browser, so the
   *  page has no say in which frame it is. */
  function focusedFrame(): HTMLIFrameElement | null {
    let a: Element | null = document.activeElement;
    for (let i = 0; i < 8 && a; i++) {
      const inner: Element | null = dom.shadowRoot?.(a)?.activeElement ?? null;
      if (!inner) break;
      a = inner;
    }
    return a && (a.tagName === "IFRAME" || a.tagName === "FRAME") ? (a as HTMLIFrameElement) : null;
  }

  /** Our own iframe element for a frame id, in the page or a shadow root we can reach.
   *  Firefox can name a frame element's id. Chromium can't from a content script, so
   *  there it's the frame that has focus, which is where the box that asked is. */
  function childFrame(frameId: number): HTMLIFrameElement | null {
    const idOf = (ext.runtime as unknown as { getFrameId?: (el: Element) => number }).getFrameId;
    if (typeof idOf !== "function") return focusedFrame();
    const walk = (root: Document | ShadowRoot, depth: number): HTMLIFrameElement | null => {
      for (const el of Array.from(root.querySelectorAll("iframe, frame"))) {
        try {
          if (idOf.call(ext.runtime, el) === frameId) return el as HTMLIFrameElement;
        } catch {
          /* not a frame the browser will name */
        }
      }
      if (depth >= 4) return null;
      for (const el of Array.from(root.querySelectorAll("*"))) {
        const inner = dom.shadowRoot?.(el);
        const found = inner ? walk(inner, depth + 1) : null;
        if (found) return found;
      }
      return null;
    };
    return walk(document, 0);
  }

  /** The box that really has focus. From out here a closed shadow root shows only its
   *  host, so look inside the roots we can reach. */
  function focusedBox(start: Element | null): Element | null {
    let n = start;
    for (let i = 0; i < 8 && n && !FIELD_TAGS.includes(n.tagName); i++) {
      const inner = dom.shadowRoot?.(n)?.activeElement ?? null;
      if (!inner || inner === n) break;
      n = inner;
    }
    return n && FIELD_TAGS.includes(n.tagName) ? n : null;
  }

  // A box that got focus before we knew what it was: a sign-in step that slides in and
  // focuses its password box as it arrives. The next look at the page settles it.
  let focusWaiting: Element | null = null;

  // ---- The mark in the box ---------------------------------------------------------------
  // One small button at the end of the box that has focus. It holds nothing and says nothing
  // about the vault: it is there for any box we know, locked or not. The menu never opens by
  // itself (D184): it waits for a press on this, or the down arrow.
  /** Where someone signs in. There the mark shows in a small frame too, as nothing else would.
   *  In the app also a shop's hosted card boxes, since a card is filled from there (D187). */
  const WAYS_IN = new Set(["signin", "email-first", "password-next", "otp", ...(APP_BUILD ? ["card"] : [])]);
  const kindOf = (el: Element) => forms.find((x) => x.fields.some((y) => y.el === el))?.kind;
  let mark: HTMLElement | null = null;
  let markField: Element | null = null;

  function hideMark() {
    mark?.remove();
    mark = null;
    markField = null;
  }

  function placeMark() {
    if (!mark || !markField) return;
    if (!markField.isConnected) return hideMark();
    const r = markField.getBoundingClientRect();
    const size = Math.max(14, Math.min(20, r.height - 8));
    const set = (k: string, v: string) => mark!.style.setProperty(k, v, "important");
    set("display", "none");
    if (r.width < 130 || r.height < 20 || !fieldIsFillable(markField).ok) return;
    // Not on top of the page's own button in the box (show password, clear): step left of it.
    const y = r.top + r.height / 2;
    let right = 8;
    for (let i = 0; i < 3; i++) {
      const at = document.elementFromPoint(r.right - right - size / 2, y);
      if (!at || at === markField || focusedBox(at) === markField || at.contains(markField)) break;
      right += size + 10;
    }
    if (right + size > r.width / 2) return;
    set("left", `${Math.round(r.right - right - size)}px`);
    set("top", `${Math.round(y - size / 2)}px`);
    set("width", `${size}px`);
    set("height", `${size}px`);
    set("display", "block");
  }

  function showMark(field: Element) {
    if (window !== window.top && frameTooSmall() && !WAYS_IN.has(kindOf(field) ?? "")) return;
    if (markField === field && mark?.isConnected) return placeMark();
    hideMark();
    markField = field;
    mark = document.createElement("div");
    const shadow = mark.attachShadow({ mode: "closed" });
    const b = document.createElement("button");
    b.type = "button";
    b.tabIndex = -1;
    b.setAttribute("aria-label", "Promptly Passwords: show what can go in this box");
    b.setAttribute("style", "all:initial;display:flex;align-items:center;justify-content:center;width:100%;height:100%;border-radius:5px;background:#D97757;cursor:pointer;opacity:.9");
    b.innerHTML = '<svg viewBox="0 0 24 24" width="70%" height="70%" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="15" r="4"/><path d="m11 12 8-8m-3 3 3 3"/></svg>';
    // Focus stays in the box, so the box's own menu and this don't fight over it.
    b.addEventListener("pointerdown", (e) => e.preventDefault());
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", (e) => {
      if (!e.isTrusted) return;
      e.preventDefault();
      e.stopPropagation();
      if (host && menuField === field) return closeMenu();
      (field as HTMLElement).focus({ preventScroll: true });
      offerFor(field, true);
    });
    shadow.appendChild(b);
    mark.setAttribute("style", "all:initial;position:fixed;z-index:2147483646;display:none;border:0;padding:0;margin:0;background:transparent");
    // Before the menu, which has to stay last in the page (its own checks ask that).
    if (host && host.parentNode === document.documentElement) document.documentElement.insertBefore(mark, host);
    else document.documentElement.appendChild(mark);
    placeMark();
  }

  let marking = false;
  const moveMark = () => {
    if (!mark || marking) return;
    marking = true;
    requestAnimationFrame(() => {
      marking = false;
      placeMark();
    });
  };
  window.addEventListener("scroll", moveMark, { capture: true, passive: true });
  window.addEventListener("resize", moveMark, { passive: true });

  /** The mark for a box that's in use, and the menu too once it was `asked` for. */
  function offerFor(target: Element, asked = false) {
    // A box we haven't seen classified may be new: look again rather than trust a reading
    // taken while it was still sliding in or hidden. A known box keeps the cheaper rule.
    if (!roleOf(target) ? Date.now() - lastAnalysis > 50 : Date.now() - lastAnalysis > 1500) analyze();
    const f = roleOf(target);
    if (!f || f.el !== target) {
      focusWaiting = target;
      schedule();
      return;
    }
    focusWaiting = null;
    if (host && menuField === target) return;
    if (liftedFor === target) return;
    // Only into visible fields a person could have chosen.
    if (!fieldIsFillable(target).ok) return;
    // On to another box: the menu for the one before is done with.
    if (!asked && (host || liftedFor)) closeMenu();
    showMark(target);
    if (asked) openMenu(target);
  }

  /** The down arrow in a box we know asks for the menu, as it does for a browser's own list. */
  function onArrow(e: KeyboardEvent) {
    if (!e.isTrusted || !inlineMenu || host || liftedFor || e.key !== "ArrowDown" || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const target = focusedBox((e.composedPath()[0] ?? e.target) as Element);
    if (!target || target.tagName !== "INPUT" || (target as HTMLInputElement).type === "number" || !roleOf(target)) return;
    offerFor(target, true);
  }

  function onFocus(e: Event) {
    // A page can dispatch a focus event any time it likes.
    if (!e.isTrusted || !inlineMenu) return;
    const target = focusedBox((e.composedPath()[0] ?? e.target) as Element);
    if (!target) return;
    offerFor(target);
  }

  /** A press on the box that already has focus fires no focus event: a page that focused
   *  its own box first would otherwise never get the mark. */
  function onPress(e: Event) {
    if (!e.isTrusted || !inlineMenu || host || liftedFor) return;
    const target = focusedBox((e.composedPath()[0] ?? e.target) as Element);
    if (!target || focusedBox(document.activeElement) !== target) return;
    offerFor(target);
  }

  function onBlurOrEscape(e: Event) {
    if (e.type === "keydown" && (e as KeyboardEvent).key !== "Escape") return;
    if (e.type === "focusout") {
      const to = (e as FocusEvent).relatedTarget as Element | null;
      if (to && (to === host || host?.contains(to))) return;
      // Focus moved into our iframe, which isn't visible from here: wait and see.
      setTimeout(() => {
        const active = document.activeElement;
        if (active !== host && !roleOf(active)) closeMenu();
        if (markField && active !== host && focusedBox(active) !== markField) hideMark();
      }, 150);
      return;
    }
    closeMenu();
  }

  document.addEventListener("focusin", onFocus, true);
  document.addEventListener("pointerdown", onPress, true);
  document.addEventListener("focusout", onBlurOrEscape, true);
  document.addEventListener("keydown", onBlurOrEscape, true);
  document.addEventListener("keydown", onArrow, true);
  window.addEventListener("pagehide", closeMenu);
  window.addEventListener("pagehide", hideMark);

  // ---- Filling ----------------------------------------------------------------------

  /** The check for each box, right before its value goes in. A box off screen is scrolled
   *  to and looked at again, but only if it's near the box before it: a form's boxes sit
   *  together, and one 5000 px away from the rest isn't meant to be seen. */
  let lastFill: Record<string, unknown> | null = null;

  function readyToFill(): (el: Element) => boolean {
    let last: { x: number; y: number } | null = null;
    return (el) => {
      if (!fieldIsFillable(el).ok) return false;
      if (!inViewport(el)) {
        const r = el.getBoundingClientRect();
        const at = { x: r.left + window.scrollX, y: r.top + window.scrollY };
        if (last && (Math.abs(at.x - last.x) > window.innerWidth || Math.abs(at.y - last.y) > window.innerHeight)) return false;
        el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
        if (!inViewport(el)) return false;
      }
      if (!fieldIsClear(el, dom.shadowRoot).ok) return false;
      const r = el.getBoundingClientRect();
      last = { x: r.left + window.scrollX, y: r.top + window.scrollY };
      return true;
    };
  }

  async function doFill(values: FillValues, origin: string): Promise<{ filled: string[]; left: string[] }> {
    const out = await doFillInner(values, origin);
    lastFill = { at: new Date().toISOString(), asked: Object.keys(values), filled: out.filled, left: out.left, form: best?.kind ?? null, ...out.how };
    return { filled: out.filled, left: out.left };
  }

  async function doFillInner(values: FillValues, origin: string): Promise<{ filled: string[]; left: string[]; how?: Record<string, unknown> }> {
    // The frame may not hold what the background checked by now. Secrets stop here.
    if (self.origin !== origin || self.origin === "null") return { filled: [], left: [], how: { stopped: "origin" } };
    // First, since our own menu covers boxes below the one it opened on.
    closeMenu();
    analyze();
    const form = best;
    if (!form) return { filled: [], left: [], how: { stopped: "no form" } };
    // From inside a frame, a parent hiding the whole frame can't be seen by style. Where
    // the browser can say, it decides. A background tab can't, and then this adds nothing.
    if (window !== window.top && (await readVisibility(document.documentElement)) === false) return { filled: [], left: form.fields.map((f) => f.role) };
    // Only the boxes these values are for, and the page gets no box it can hide.
    const wanted = form.fields.filter((f) => values[f.role] !== undefined || (f.role === "otp-digit" && values.otp !== undefined) || (f.role === "email" && values.username !== undefined) || (f.role === "username" && values.email !== undefined));
    const results = await fillFields(wanted, values, (role) => {
      analyze();
      return (best?.fields.find((f) => f.role === role)?.el as FillableElement | undefined) ?? null;
    }, readyToFill(), wake);
    for (const r of results) if (r.ok) vouched.set(r.el, r.el.value);
    const filled = wanted.filter((f) => results.some((r) => r.el === f.el && r.ok)).map((f) => f.role);
    const left = wanted.filter((f) => results.some((r) => r.el === f.el && r.method === "skipped")).map((f) => f.role);
    if (filled.some(isPassword)) markDirty(form);
    return { filled, left, how: { wanted: wanted.map((f) => f.role), results: results.map((r) => ({ ok: r.ok, method: r.method })) } };
  }

  // ---- Filling as the page opens (D153) -----------------------------------------------

  /** On screen, and with room: the app keeps a tab nobody has looked at 1 by 1 pixel big. */
  const seen = () => document.visibilityState === "visible" && window.innerWidth >= 100 && window.innerHeight >= 100;
  let unseen = false;

  function whenSeen(): boolean {
    if (seen()) return true;
    if (unseen) return false;
    unseen = true;
    const look = () => {
      if (!seen()) return;
      unseen = false;
      document.removeEventListener("visibilitychange", look);
      window.removeEventListener("resize", look);
      analyze();
      publish();
    };
    document.addEventListener("visibilitychange", look);
    window.addEventListener("resize", look);
    return false;
  }

  /** Whether the person is writing somewhere else on the page. A box the page itself put the
   *  keyboard in, with nothing in it and no key pressed yet, is nobody's. Inside a frame we
   *  can't tell. */
  function busyElsewhere(form: FormInfo): boolean {
    const a = document.activeElement as HTMLElement | null;
    if (!a || a === document.body) return false;
    if (a.tagName === "IFRAME" || a.tagName === "FRAME") return true;
    const box = focusedBox(a) as HTMLInputElement | null;
    if (box ? form.fields.some((f) => f.el === box) : !a.isContentEditable) return false;
    return keyAt > 0 || !!box?.value;
  }

  /** Nobody asked for this one, so it's stricter than a fill someone picked: only a sign-in form
   *  that says so, only empty boxes in plain view, and nothing if the person has begun.
   *  ``done`` means don't try this page again. */
  async function fillUnasked(values: FillValues, origin: string, care: OpenCare): Promise<{ filled: string[]; left: string[]; done: boolean }> {
    const none = (done: boolean) => ({ filled: [], left: [], done });
    if (self.origin !== origin || self.origin === "null" || window !== window.top || isVaultPage()) return none(true);
    if (!seen()) return none(false);
    analyze();
    const form = best;
    const roles = openSteps(form?.kind);
    if (!form || !roles.length || form.fields.some((f) => f.role !== "password" && isPassword(f.role))) return none(false);
    // A rule's boxes carry names a settings page may use too, so not on a page full of boxes.
    const isWayIn = form === ruled ? inputsOnPage(document) <= 4 && (care !== "lone" || saysSignIn(form, document)) : saysSignIn(form, document, care === "lone");
    if (care !== "asked" && !isWayIn) return none(false);
    const began = Date.now();
    if (busyElsewhere(form)) return none(true);
    // Typing right now, or typed and taken out again.
    if (form.fields.some((f) => vouched.has(f.el) && (began - keyAt < 1000 || !(f.el as HTMLInputElement).value))) return none(true);
    const wanted: FormInfo["fields"] = [];
    for (const f of form.fields) {
      const role = f.role === "email" ? "username" : f.role;
      const value = values[role as keyof FillValues];
      if (!roles.includes(role) || !value) continue;
      const has = (f.el as HTMLInputElement).value;
      if (!has) wanted.push(f);
      // Something's there: theirs, or the site remembering them. If it isn't this login's name, this isn't its password.
      else if (role === "password" || has.trim().toLowerCase() !== value.trim().toLowerCase()) return none(true);
    }
    const before = document.activeElement as HTMLElement | null;
    const inView = (el: FillableElement) => inViewport(el) && fieldIsFillable(el).ok && fieldIsClear(el, dom.shadowRoot).ok;
    if (!wanted.length || !wanted.every((f) => inView(f.el))) return none(false);
    closeMenu();
    const results = await fillFields(wanted, values, undefined, (el) => keyAt <= began && seen() && !(el as HTMLInputElement).value && inView(el));
    for (const r of results) if (r.ok) vouched.set(r.el, r.el.value);
    const filled = wanted.filter((f) => results.some((r) => r.el === f.el && r.ok)).map((f) => f.role);
    if (filled.some(isPassword)) markDirty(form);
    // The page's own box had the keyboard, so it gets it back.
    if (before?.isConnected && before !== document.activeElement && (!document.activeElement || document.activeElement === document.body)) before.focus({ preventScroll: true });
    return { filled, left: [], done: results.some((r) => r.method !== "skipped") };
  }

  // ---- Noticing a submit --------------------------------------------------------------

  /** What a person put in these boxes, or we did. A password box holding anything else
   *  says nothing: the page may have written it. */
  function provenCapture(form: FormInfo): Captured | null {
    const c = capture(form, location);
    if (!c) return null;
    const proven = (f: FormInfo["fields"][number]) => vouched.get(f.el) === (f.el as HTMLInputElement).value;
    const boxes = form.fields.filter((f) => isPassword(f.role) && (f.el as HTMLInputElement).value);
    if (boxes.some((f) => !proven(f))) {
      c.password = undefined;
      c.newPassword = undefined;
    }
    if (!c.password && !c.newPassword) {
      // The username step, for the next page: only if someone really typed it.
      const box = form.fields.find((f) => (f.role === "username" || f.role === "email") && (f.el as HTMLInputElement).value);
      if (!box || !proven(box)) return null;
    }
    return c;
  }

  /** The vault's own page says so (frontend/passwords.html), for an extension that isn't
   *  connected yet, or is connected to another server. A page saying it only turns our menu
   *  and save offer off, never on, so there's nothing to gain by faking it. */
  function isVaultPage(): boolean {
    return !!document.querySelector('meta[name="promptly-passwords"][content="vault"]');
  }

  /** Someone signed in on a page we couldn't fill. What they typed goes to the background the
   *  way a password to save does, with which boxes it was in. */
  function learn(): boolean {
    if (!watch || window !== window.top) return false;
    const known = (el: Element) => forms.some((f) => f.fields.some((x) => x.el === el && x.role !== "new-password" && x.role !== "confirm-password"));
    const lesson = watch.lesson(known, (el) => fieldIsFillable(el).ok && (!inViewport(el) || fieldIsClear(el, dom.shadowRoot).ok), () => saysSignIn({ kind: "email-first", fields: [], container: null, submit: null }, document));
    const c = lesson && provenCapture(lesson.form);
    if (!lesson || !c) return false;
    if (c.password) send({ t: "captured", capture: c, lesson: { boxes: lesson.boxes, guess: lesson.guess } });
    else if (c.username) send({ t: "capturedUser", username: c.username, box: lesson.boxes.username });
    // A form we took for a sign-up may be one: then it's still offered for saving, as ever.
    const main = lesson.form.fields[lesson.form.fields.length - 1].el;
    return !forms.some((f) => f.fields.some((x) => x.el === main));
  }

  function grab(form0?: FormInfo, snapshot?: Captured) {
    if (isVaultPage()) return;
    if (!form0 && !snapshot && learn()) return;
    if (!form0 && !snapshot && !best) analyze();
    const form = form0 ?? forms.find((f) => f.fields.some((x) => isPassword(x.role))) ?? best;
    if (!form && !snapshot) return;
    const c = snapshot ?? provenCapture(form!);
    if (!c || (!c.password && !c.newPassword)) {
      // Username on one page, password on the next. It may be a full navigation, so the
      // background keeps it for this tab. It never comes back here.
      if (c?.username) {
        lastCapture = c;
        send({ t: "capturedUser", username: c.username });
      }
      return;
    }
    if (!c.username && lastCapture?.username) c.username = lastCapture.username;
    lastCapture = c;
    submittedAt = Date.now();
    submittedPerf = performance.now();
    watchRequests();
    send({ t: "captured", capture: c });
    // SPAs: no navigation. Look again shortly, once however many events said "submit".
    lookIn(1800);
  }

  function lookIn(ms: number) {
    if (lookAgain) clearTimeout(lookAgain);
    lookAgain = setTimeout(() => {
      lookAgain = null;
      if (lastCapture) void checkPendingSave();
    }, ms);
  }

  function markDirty(form: FormInfo) {
    const snapshot = provenCapture(form);
    if (!snapshot?.password && !snapshot?.newPassword) return;
    dirty = { form, snapshot };
    watchRequests();
  }

  /** What the page's own requests came back with. Read from the page's performance
   *  timeline, here in the isolated world: nothing is patched and nothing runs in the
   *  page. Cross-origin requests without CORS report status 0, and say nothing. */
  function watchRequests() {
    if (requests || typeof PerformanceObserver === "undefined") return;
    try {
      requests = new PerformanceObserver((list) => onRequests(list.getEntries() as PerformanceResourceTiming[]));
      requests.observe({ type: "resource" });
    } catch {
      requests = null;
    }
  }

  function onRequests(entries: PerformanceResourceTiming[]) {
    for (const e of entries) {
      if (e.initiatorType !== "fetch" && e.initiatorType !== "xmlhttprequest") continue;
      const verdict = requestVerdict((e as unknown as { responseStatus?: number }).responseStatus ?? 0);
      const afterSubmit = submittedAt > 0 && e.startTime >= submittedPerf - 20;
      if (verdict === "failed" && afterSubmit) {
        // The server said no. Nobody should be asked to save a typo.
        if (lookAgain) clearTimeout(lookAgain);
        lookAgain = null;
        submittedAt = 0;
        lastCapture = null;
        send({ t: "submitFailed" });
        return;
      }
      if (verdict !== "ok") continue;
      requestOkAt = Date.now();
      if (gone && Date.now() - gone.at < 2000) {
        const { snapshot } = gone;
        gone = null;
        grab(undefined, snapshot);
      } else if (afterSubmit && lastCapture) {
        lookIn(400);
      }
    }
  }

  /** The form a person typed a password into has left the page, with no submit event we
   *  could see. That's a submit only if a request just succeeded, and no other password
   *  box took its place: closing a dialog or switching to a Register tab isn't one. */
  function noticeFormGone() {
    if (!dirty) return;
    const box = dirty.form.fields.find((f) => isPassword(f.role));
    if (box && box.el.isConnected && fieldIsFillable(box.el).ok) return;
    if (forms.some((f) => f.fields.some((x) => isPassword(x.role) && fieldIsFillable(x.el).ok))) return;
    const { snapshot } = dirty;
    dirty = null;
    if (requests) onRequests(requests.takeRecords() as PerformanceResourceTiming[]);
    if (submittedAt && Date.now() - submittedAt < 8000) {
      if (lastCapture) lookIn(150);
      return;
    }
    if (Date.now() - requestOkAt < 6000) grab(undefined, snapshot);
    else gone = { snapshot, at: Date.now() };
  }

  document.addEventListener(
    "input",
    (e) => {
      if (!e.isTrusted) return;
      const t = e.composedPath()[0] as Element;
      if (!t || !["INPUT", "TEXTAREA"].includes(t.tagName)) return;
      vouched.set(t, (t as HTMLInputElement).value);
      watch?.input(t, (e as InputEvent).inputType, (e as InputEvent).data);
      let form = forms.find((f) => f.fields.some((x) => x.el === t));
      // Typing in a chat box or a document isn't a reason to read the whole page again.
      if (!form && (t as HTMLInputElement).type === "password" && Date.now() - lastAnalysis > 300) {
        analyze();
        form = forms.find((f) => f.fields.some((x) => x.el === t));
      }
      if (dirty?.form.fields.some((x) => x.el === t)) markDirty(dirty.form);
      else if (form?.fields.some((x) => x.el === t && isPassword(x.role))) markDirty(form);
    },
    true,
  );

  function onClickCapture(e: Event) {
    if (!e.isTrusted) return;
    const t = (e.composedPath()[0] ?? e.target) as Element;
    if (!t?.closest) return;
    const button = t.closest("button,input[type=submit],input[type=button],[role=button]");
    if (button && forms.some((f) => f.submit === button || f.container?.contains(button))) grab();
    // On a page we can't read, the way in may be a picture or a plain box.
    else if (watch?.password && !focusedBox(t) && t.tagName !== "BODY" && t.tagName !== "HTML") learn();
  }

  document.addEventListener("submit", (e) => e.isTrusted && grab(), true);
  document.addEventListener("click", onClickCapture, true);
  document.addEventListener(
    "keydown",
    (e) => {
      if (!e.isTrusted || e.key !== "Enter") return;
      if (roleOf(e.composedPath()[0])) grab();
      else if (watch) learn();
    },
    true,
  );

  let saveHost: HTMLElement | null = null;
  let saveToken: string | null = null;
  let saveDrawn = false;
  let saveTimers: ReturnType<typeof setTimeout>[] = [];
  /** How long a bar may sit with nothing in it. Its page asks more than once (save.ts),
   *  which takes under this long. */
  const SAVE_EMPTY_MS = 8000;
  /** An offer lives five minutes in the background; the bar asking about it goes then too. */
  const SAVE_LIFE_MS = 5 * 60 * 1000;

  async function checkPendingSave() {
    if (window !== window.top) return;
    if (lastCapture && looksFailed(document, lastCapture, dom)) {
      send({ t: "submitFailed" });
      lastCapture = null;
      return;
    }
    const r = (await send({ t: "hello", url: location.href })) as { r?: { pendingSave: boolean } } | null;
    if (r?.r?.pendingSave) showSaveBar();
  }

  function hideSaveBar() {
    saveHost?.remove();
    saveHost = null;
    saveToken = null;
    saveDrawn = false;
    for (const t of saveTimers) clearTimeout(t);
    saveTimers = [];
  }

  function showSaveBar() {
    if (saveHost) return;
    requests?.disconnect();
    requests = null;
    saveHost = document.createElement("div");
    const shadow = saveHost.attachShadow({ mode: "closed" });
    const f = document.createElement("iframe");
    saveToken = newToken();
    f.src = `${ext.runtime.getURL("save.html")}#${saveToken}`;
    // The same colour scheme as the bar's page (as for the menu), or with the computer set
    // to dark the browser paints the whole frame as a solid black block.
    f.setAttribute("style", "all:initial;display:block;width:360px;height:150px;border:0;background:transparent;color-scheme:light dark");
    shadow.appendChild(f);
    saveHost.setAttribute("style", "all:initial;position:fixed;top:12px;right:12px;width:360px;height:150px;z-index:2147483647;display:block;inset:12px 12px auto auto;border:0;padding:0;margin:0;overflow:hidden;background:transparent");
    // As for the menu: a page's stylesheet can't reach past these.
    for (const [k, v] of [["opacity", "1"], ["visibility", "visible"], ["display", "block"], ["filter", "none"], ["clip-path", "none"], ["mask-image", "none"], ["transform", "none"], ["mix-blend-mode", "normal"], ["position", "fixed"], ["pointer-events", "auto"], ["top", "12px"], ["right", "12px"]]) {
      saveHost.style.setProperty(k, v, "important");
    }
    saveHost.setAttribute("popover", "manual");
    document.documentElement.appendChild(saveHost);
    try {
      saveHost.showPopover();
    } catch {
      /* it's still there at the top z-index */
    }
    // A bar that never got its question (the offer went, or nobody could vouch for this
    // bar) is an unseen box over the corner of the page, taking its clicks. It goes.
    const mine = saveToken;
    saveDrawn = false;
    saveTimers = [
      setTimeout(() => {
        if (saveToken === mine && !saveDrawn) hideSaveBar();
      }, SAVE_EMPTY_MS),
      setTimeout(() => {
        if (saveToken === mine) hideSaveBar();
      }, SAVE_LIFE_MS),
    ];
  }

  // ---- A short note on the page, with nothing a script could read ------------------------

  function notice(text: string) {
    if (window !== window.top) return;
    const note = document.createElement("div");
    const shadow = note.attachShadow({ mode: "closed" });
    const p = document.createElement("p");
    p.textContent = text;
    p.setAttribute("style", "margin:0;background:#1A1A19;color:#fff;font:13px system-ui,sans-serif;padding:8px 12px;border-radius:8px");
    shadow.appendChild(p);
    note.setAttribute("style", "all:initial;position:fixed;right:12px;bottom:12px;z-index:2147483647;display:block;pointer-events:none");
    // Not a popover and never after the menu, so it can't make the menu's own checks fail.
    if (host && host.parentNode === document.documentElement) document.documentElement.insertBefore(note, host);
    else document.documentElement.appendChild(note);
    setTimeout(() => note.remove(), 3500);
  }

  // ---- Passkeys: the bridge from the page's world. Every decision is made on this side. --

  const pkWaiting = new Map<number, boolean>();
  const pkOffered = new Set<number>();
  // This document's, and out of the page's reach. An answer has to carry it back, so one can't
  // land in a later document in this frame, on a browser that can't address a document by id.
  // Not crypto.randomUUID: a plain http page, such as a router's, hasn't got it, and nothing here ran.
  const pkDocument = randomUuid();

  /** The frame's real Permissions-Policy, from this world. A browser with no way to ask
   *  gets the conservative answer: top-level or same-origin frames only. */
  function policyAllows(op: "get" | "create"): boolean {
    const feature = op === "get" ? "publickey-credentials-get" : "publickey-credentials-create";
    const policy = (document as unknown as { featurePolicy?: { allowsFeature: (f: string) => boolean } }).featurePolicy;
    if (policy) return policy.allowsFeature(feature);
    if (window === window.top) return true;
    try {
      return window.top!.location.origin === location.origin;
    } catch {
      return false;
    }
  }

  /** Cross-origin means any ancestor differs, not just the top: A inside B inside A is. */
  function ancestry(): { crossOrigin: boolean; topOrigin?: string } {
    if (window === window.top) return { crossOrigin: false };
    let crossOrigin = false;
    for (let at: Window = window; at !== at.parent; at = at.parent) {
      try {
        if (at.parent.location.origin !== location.origin) crossOrigin = true;
      } catch {
        crossOrigin = true;
      }
    }
    const listed = location.ancestorOrigins;
    if (listed && [...listed].some((o) => o !== location.origin)) crossOrigin = true;
    let topOrigin: string | undefined;
    try {
      topOrigin = window.top!.location.origin;
    } catch {
      topOrigin = listed?.[listed.length - 1];
    }
    return { crossOrigin, topOrigin };
  }

  window.addEventListener("message", async (e) => {
    if (e.source !== window || e.origin !== location.origin) return;
    const d = e.data as { __pk?: string; id?: number; op?: "get" | "create"; options?: unknown };
    if (d?.__pk === "cancel" && typeof d.id === "number") {
      // The page has given up on it, so its window goes too: left open, it would stand in the way of the next one.
      if (pkWaiting.delete(d.id)) void send({ t: "pkCancel", id: d.id });
      if (pkOffered.delete(d.id)) void send({ t: "pkOfferGone", id: d.id });
      return;
    }
    // A request someone may answer from the toolbar. Everything that matters about it is checked
    // in the background, against what the browser says this frame is.
    if (d?.__pk === "offer" && typeof d.id === "number" && typeof d.options === "object") {
      if (!policyAllows("get")) return;
      pkOffered.add(d.id);
      const { crossOrigin, topOrigin } = ancestry();
      void send({ t: "pkOffer", id: d.id, options: d.options, crossOrigin, topOrigin, document: pkDocument });
      return;
    }
    if (d?.__pk !== "req" || typeof d.id !== "number" || (d.op !== "get" && d.op !== "create") || typeof d.options !== "object") return;
    const reply = (r: Record<string, unknown>) => window.postMessage({ __pk: "res", id: d.id, ...r }, location.origin);
    // Tells the page's wrapper someone's here. Without this it goes to the browser's own.
    window.postMessage({ __pk: "ack", id: d.id }, location.origin);
    if (!policyAllows(d.op)) {
      // Fails closed here, before anything reaches the background.
      reply({ ok: false, name: "NotAllowedError", message: "The Permissions-Policy of this page doesn't allow it." });
      return;
    }
    // Sites ask for a sign-in passkey as a page loads, so a request with no click behind it can
    // still get our window, with limits the background sets. Making a new one always takes a click.
    const clicked = !!(navigator as unknown as { userActivation?: { isActive: boolean } }).userActivation?.isActive;
    if (!clicked && d.op === "create") {
      reply({ ok: false, native: true });
      return;
    }
    pkWaiting.set(d.id, true);
    const { crossOrigin, topOrigin } = ancestry();
    const r = (await send({ t: "pkRequest", id: d.id, op: d.op, options: d.options, crossOrigin, topOrigin, noClick: !clicked })) as { ok: boolean; r?: Record<string, unknown> } | null;
    if (!pkWaiting.get(d.id)) return;
    pkWaiting.delete(d.id);
    reply(r?.r ?? { ok: false, native: true });
  });

  // ---- Teach it once --------------------------------------------------------------------

  function teach() {
    const steps: { key: keyof SiteRule; say: string }[] = [
      { key: "username", say: "Click the username box. Esc to skip." },
      { key: "password", say: "Click the password box. Esc to skip." },
      { key: "submit", say: "Click the sign-in button. Esc to skip." },
    ];
    const rule: SiteRule = { host: location.host };
    let i = 0;
    const tip = document.createElement("div");
    tip.setAttribute("style", "all:initial;position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;background:#1A1A19;color:#fff;font:14px system-ui;padding:8px 12px;border-radius:8px");
    tip.textContent = steps[0].say;
    document.documentElement.appendChild(tip);
    const done = () => {
      document.removeEventListener("click", onPick, true);
      document.removeEventListener("keydown", onKey, true);
      tip.remove();
      if (rule.username || rule.password) send({ t: "teachResult", rule });
      rule_applied(rule);
    };
    const next = () => {
      i++;
      if (i >= steps.length) return done();
      tip.textContent = steps[i].say;
    };
    const onPick = (e: Event) => {
      if (!e.isTrusted) return;
      e.preventDefault();
      e.stopPropagation();
      const el = e.composedPath()[0] as Element;
      (rule as unknown as Record<string, string>)[steps[i].key as string] = selectorFor(el);
      next();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") next();
    };
    document.addEventListener("click", onPick, true);
    document.addEventListener("keydown", onKey, true);
  }

  function rule_applied(r: SiteRule) {
    rule = r;
    analyze();
    publish();
  }

  // ---- From the background ----------------------------------------------------------------

  ext.runtime.onMessage.addListener((msg: ToContent, sender, reply) => {
    if (sender.id !== ext.runtime.id) return false;
    switch (msg.t) {
      case "pkOfferResult":
        // Only for a request this document really made, and it's still waiting.
        if (msg.document === pkDocument && self.origin === msg.origin && pkOffered.delete(msg.id)) window.postMessage({ __pk: "res", id: msg.id, ok: true, result: msg.result }, location.origin);
        reply(true);
        return false;
      case "report":
        // A page mid-step has just swapped its boxes, and what gets sent depends on this.
        details = !!msg.details;
        if (msg.fresh || Date.now() - lastAnalysis > 400) analyze();
        reply(report(!!msg.fresh));
        if (details) {
          details = false;
          analyze();
        }
        return false;
      case "doFill":
        if (msg.unasked) {
          fillUnasked(msg.values, msg.origin, msg.unasked).then(reply);
          return true;
        }
        details = !!msg.details;
        doFill(msg.values, msg.origin)
          .finally(() => {
            if (!details) return;
            details = false;
            analyze();
          })
          .then(reply);
        return true;
      case "ownsMenu":
        reply(host && menuToken && msg.token === menuToken ? { origin: self.origin, url: location.href, ...(relayFor ? { relayed: relayFor } : {}) } : false);
        return false;
      case "openMenuFor": {
        // A box in one of our own iframes, too small to show the menu itself (D137).
        if (!inlineMenu) {
          reply(false);
          return false;
        }
        const el = childFrame(msg.child);
        if (!el || !isVisible(el)) {
          reply(false);
          return false;
        }
        const inner = msg.rect;
        const anchor = (): FrameRect => {
          const b = el.getBoundingClientRect();
          const x = b.left + el.clientLeft;
          const y = b.top + el.clientTop;
          // Never outside the frame's own box here: a framed page can put its box anywhere
          // in its own document, and that mustn't move our menu about over this one.
          const cx = (v: number) => Math.max(b.left, Math.min(b.right, v));
          const cy = (v: number) => Math.max(b.top, Math.min(b.bottom, v));
          return { left: cx(x + inner.left), top: cy(y + inner.top), right: cx(x + inner.right), bottom: cy(y + inner.bottom) };
        };
        if (window !== window.top && frameTooSmall()) {
          // Not here either: further up, still for the same box.
          send({ t: "menuUp", rect: anchor(), source: msg.source }).then((out) => reply((out as { r?: unknown } | null)?.r === true));
          return true;
        }
        drawMenu(el, anchor, msg.source);
        reply({ token: menuToken });
        return false;
      }
      case "closeMenuFor":
        // The box lost focus. That's also what a press on the menu does, so wait and see
        // whether focus came to the menu.
        // Only the frame this menu was drawn for can take it down.
        if (host && relayFor && relayFor.frameId === msg.from) {
          const mine = menuToken;
          setTimeout(() => {
            if (host && relayFor && menuToken === mine && document.activeElement !== host) closeMenu();
          }, 200);
        }
        reply(true);
        return false;
      case "ownsSave":
        reply(saveHost && saveToken && msg.token === saveToken ? { origin: self.origin, url: location.href } : false);
        return false;
      case "menuResize":
        if (host && msg.token === menuToken) resizeMenu(msg.h);
        reply(true);
        return false;
      case "menuDone":
        if (host && msg.token === menuToken) closeMenu();
        reply(true);
        return false;
      case "menuCheck": {
        if (!host || !guard || msg.token !== menuToken) {
          reply({ ok: false, reason: "no-menu" });
          return false;
        }
        const verdict = checkAtClick(host, guard, {
          isTrusted: true, // Checked in the menu frame, where the page can't reach.
          tampered,
          shadowContains: (el) => el === host || el === frame || (closedRoot?.contains(el) ?? false),
          visibleV2: visibilityV2(ioSupported(), ioReading),
        });
        reply(verdict);
        return false;
      }
      case "fillGenerated": {
        const form = forms.find((f) => f.fields.some((x) => x.role === "new-password")) ?? forms.find((f) => f.fields.some((x) => x.role === "password")) ?? best;
        const boxes = (form?.fields ?? []).filter((f) => ["new-password", "confirm-password", "password"].includes(f.role));
        (async () => {
          if (self.origin !== msg.origin) return reply(false);
          closeMenu();
          const ready = readyToFill();
          for (const b of boxes) {
            if (!ready(b.el)) continue;
            const r = await fillField(b.el as FillableElement, msg.password);
            if (r.ok) vouched.set(r.el, r.el.value);
          }
          if (form) markDirty(form);
          reply(true);
        })();
        return true;
      }
      case "openMenu": {
        if (!inlineMenu) {
          reply(false);
          return false;
        }
        const active = document.activeElement;
        analyze();
        const f = roleOf(active) ?? best?.fields[0];
        if (f) openMenu(f.el);
        reply(true);
        return false;
      }
      case "inFront":
        reply({ visible: document.visibilityState === "visible", at: usedAt });
        return false;
      case "whenSeen":
        reply(whenSeen());
        return false;
      case "again":
        void hello(true);
        reply(true);
        return false;
      case "teachStart":
        teach();
        reply(true);
        return false;
      case "describeForm":
        reply(diagnose());
        return false;
      case "routeChanged":
        schedule();
        reply(true);
        return false;
      case "notice":
        notice(msg.text);
        reply(true);
        return false;
      case "checkFailed":
        reply(lastCapture ? looksFailed(document, lastCapture, dom) : false);
        return false;
      case "showSave":
        arrived(msg.kind);
        reply(true);
        return false;
      case "hideSave":
        hideSaveBar();
        reply(true);
        return false;
      case "saveDrawn":
        if (saveToken && msg.token === saveToken) saveDrawn = true;
        reply(true);
        return false;
      default:
        return false;
    }
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      startObserving();
      hello();
    });
  } else {
    startObserving();
    hello();
  }
}
