// Finds the fields on a page and works out what each is for, scoring many signals and
// never trusting one attribute. No framework, no extension APIs: this runs in content
// scripts, test harnesses and anywhere else with a DOM. Plan section 6.1.
import * as W from "./words";

export type FieldRole =
  | "username"
  | "email"
  | "password"
  | "new-password"
  | "confirm-password"
  | "current-password"
  | "otp"
  | "otp-digit"
  | "card-number"
  | "card-name"
  | "card-exp"
  | "card-exp-month"
  | "card-exp-year"
  | "card-cvv"
  | "first-name"
  | "last-name"
  | "full-name"
  | "address1"
  | "address2"
  | "city"
  | "state"
  | "postcode"
  | "country"
  | "phone"
  | "company";

export type FormKind = "signin" | "email-first" | "password-next" | "signup" | "change-password" | "otp" | "card" | "identity" | "search" | "newsletter" | "none";

export type Field = { el: FillableElement; role: FieldRole; score: number };
export type FormInfo = { kind: FormKind; fields: Field[]; container: Element | null; submit: HTMLElement | null };
export type PageInfo = { forms: FormInfo[]; best: FormInfo | null };
export type FillableElement = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

export type DomAdapter = {
  /** Shadow root of an element, open or closed, where the platform allows. */
  shadowRoot?: (el: Element) => ShadowRoot | null;
  /** Skip layout-based visibility, for a DOM with no layout (jsdom). */
  noLayout?: boolean;
};

const MAX_ELEMENTS = 20000;
const MAX_INPUTS = 400;
const MAX_DEPTH = 32;

const SKIP_TYPES = new Set(["hidden", "submit", "button", "reset", "image", "file", "checkbox", "radio", "range", "color", "date", "datetime-local", "time", "week"]);

// ---- Text --------------------------------------------------------------------

// Anything past Latin Extended-B (U+024F). Written as the range it matches, not as
// "not U+0000 to U+024F", which puts a control character in the pattern.
const NON_LATIN = /[\u0250-\uFFFF]/;

/** Lowercase, joined across camelCase and separators: "User_Name" -> user name + username. */
export function tokens(text: string): { words: Set<string>; joined: string } {
  const spaced = text
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .normalize("NFC");
  const words = spaced.split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
  return { words: new Set(words), joined: words.join("") };
}

function hits(t: { words: Set<string>; joined: string }, list: readonly string[]): number {
  let best = 0;
  for (const raw of list) {
    const w = raw.replace(/\s+/g, "");
    if (!w) continue;
    if (t.words.has(w) || t.joined === w) {
      best = Math.max(best, 2);
    } else if (NON_LATIN.test(w)) {
      if (t.joined.includes(w)) best = Math.max(best, 2);
    } else if (w.length >= 5 && t.joined.includes(w)) {
      // Compounds: "loginusername", "benutzernamefeld".
      best = Math.max(best, 1);
    }
  }
  return best;
}

function phrase(text: string, list: readonly string[]): boolean {
  const lower = text.toLowerCase().replace(/\s+/g, " ");
  return list.some((p) => {
    const at = lower.indexOf(p);
    if (at < 0) return false;
    if (NON_LATIN.test(p)) return true;
    // Whole words: "subscriber" isn't "subscribe", and "signing" isn't "sign".
    for (let i = at; i >= 0; i = lower.indexOf(p, i + 1)) {
      const before = lower[i - 1] ?? " ";
      const after = lower[i + p.length] ?? " ";
      if (!/[\p{L}\p{N}]/u.test(before) && !/[\p{L}\p{N}]/u.test(after)) return true;
    }
    return false;
  });
}

// ---- Walking the DOM ---------------------------------------------------------

/** The only elements of HTML itself that can have a shadow root. Asking after it is most of what a
 *  look at a page costs, and most of a page is none of these. */
const HOSTS = new Set("article aside blockquote body div footer h1 h2 h3 h4 h5 h6 header main nav p section span".split(" "));

function shadowOf(el: Element, dom: DomAdapter): ShadowRoot | null {
  if (!HOSTS.has(el.localName) && !el.localName.includes("-")) return null;
  try {
    return dom.shadowRoot?.(el) ?? el.shadowRoot ?? null;
  } catch {
    return null;
  }
}

/** Every element in document order, through shadow roots, with a budget. */
export function* walk(root: ParentNode, dom: DomAdapter, depth = 0): Generator<Element> {
  if (depth > MAX_DEPTH) return;
  let budget = MAX_ELEMENTS;
  const stack: Element[] = [...root.children].reverse();
  while (stack.length && budget-- > 0) {
    const el = stack.pop()!;
    yield el;
    const shadow = shadowOf(el, dom);
    if (shadow) yield* walk(shadow, dom, depth + 1);
    for (let i = el.children.length - 1; i >= 0; i--) stack.push(el.children[i]);
  }
}

function isField(el: Element): el is FillableElement {
  const tag = el.tagName;
  if (tag === "INPUT") return !SKIP_TYPES.has(((el as HTMLInputElement).type || "text").toLowerCase());
  return tag === "SELECT" || tag === "TEXTAREA";
}

function isTextual(el: Element): el is HTMLInputElement {
  return el.tagName === "INPUT";
}

// ---- Visibility ---------------------------------------------------------------

/** Up through shadow hosts too. */
export function parentOf(el: Element): Element | null {
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode();
  return root instanceof ShadowRoot ? root.host : null;
}

export function isVisible(el: Element, dom: DomAdapter = {}): boolean {
  if (!el.isConnected) return false;
  // Behind an open modal the page is inert: nothing in it can be focused or typed into.
  for (let n: Element | null = el; n; n = parentOf(n)) if (n.hasAttribute("inert")) return false;
  if (dom.noLayout) {
    for (let n: Element | null = el; n; n = parentOf(n)) {
      if (n.hasAttribute("hidden")) return false;
      const s = (n.getAttribute("style") ?? "").replace(/\s/g, "");
      if (/display:none|visibility:hidden/.test(s)) return false;
    }
    return true;
  }
  const win = el.ownerDocument.defaultView;
  if (!win) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return false;
  // Far off the page's scrollable area. Below the fold is fine.
  if (rect.right < -100 || rect.bottom + win.scrollY < -100) return false;
  // Parked off the right edge, where a drawer waits: unreachable unless the page scrolls there.
  if (rect.left >= win.innerWidth) {
    const root = el.ownerDocument.documentElement;
    const clipped = ["hidden", "clip"].includes(win.getComputedStyle(root).overflowX) || ["hidden", "clip"].includes(win.getComputedStyle(el.ownerDocument.body).overflowX);
    if (clipped || root.scrollWidth <= win.innerWidth || rect.left + win.scrollX >= root.scrollWidth) return false;
  }
  const style = win.getComputedStyle(el);
  if (style.visibility === "hidden" || style.visibility === "collapse" || style.display === "none") return false;
  let opacity = 1;
  for (let n: Element | null = el, i = 0; n && i < 40; n = parentOf(n), i++) {
    const s = win.getComputedStyle(n);
    if (s.display === "none") return false;
    opacity *= Number(s.opacity);
    if (s.clipPath && /inset\(\s*(50|100)%/.test(s.clipPath)) return false;
    if (n !== el && (s.overflowX !== "visible" || s.overflowY !== "visible")) {
      // Clipped away by a box around it (height:0 and overflow:hidden, say).
      const r = n.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return false;
      if (s.overflowX !== "visible" && (rect.left >= r.right || rect.right <= r.left)) return false;
      if (s.overflowY !== "visible" && (rect.top >= r.bottom || rect.bottom <= r.top)) {
        // A scrolling box can bring it into view, a clipping one can't.
        if (s.overflowY === "hidden" || s.overflowY === "clip") return false;
      }
    }
  }
  if (opacity < 0.05) return false;
  // A positioned box wrapper a long way off-screen.
  if (style.position === "absolute" || style.position === "fixed") {
    if (rect.left < -500 || rect.top < -500) return false;
  }
  return true;
}

/** Whether a box names itself a password in so many words (true), or not (false). */
function saysPassword(s: { signals: Signals }): boolean {
  return [s.signals.idOwn, s.signals.label, s.signals.placeholder].some((t) => hits(t, W.PASSWORD_ONLY) > 0);
}

function looksHoneypot(el: FillableElement, signal: string): boolean {
  const ariaHidden = el.closest?.('[aria-hidden="true"]');
  if (ariaHidden) return true;
  if (el.tabIndex === -1 && !isOtpBox(el)) return true;
  return /\b(honeypot|honey|hp_?field|do_?not_?fill|leave_?blank|leave_?empty|bot_?field|url_?confirm|nofill)\b/i.test(signal);
}

function isOtpBox(el: FillableElement): boolean {
  return isTextual(el) && el.maxLength === 1;
}

// ---- Signals --------------------------------------------------------------------

function labelText(el: FillableElement): string {
  const out: string[] = [];
  const doc = el.ownerDocument;
  const root = el.getRootNode() as Document | ShadowRoot;
  if (el.id) {
    try {
      const safe = CSS.escape(el.id);
      for (const l of root.querySelectorAll?.(`label[for="${safe}"]`) ?? []) out.push(l.textContent ?? "");
    } catch {
      /* odd ids */
    }
  }
  const wrap = el.closest("label");
  if (wrap) out.push(wrap.textContent ?? "");
  const labelledby = el.getAttribute("aria-labelledby");
  if (labelledby) {
    for (const id of labelledby.split(/\s+/)) {
      const n = (root.querySelector?.(`#${CSS.escape(id)}`) ?? doc.getElementById(id)) as Element | null;
      if (n) out.push(n.textContent ?? "");
    }
  }
  return out.join(" ").slice(0, 300);
}

/** The text just before a field in reading order: unlabelled forms usually have it. */
function nearbyText(el: Element): string {
  const pick = (n: Element | null): string => {
    if (!n) return "";
    if (n.querySelector?.("input,select,textarea,button")) return "";
    return (n.textContent ?? "").trim().slice(0, 80);
  };
  let n: Element | null = el;
  for (let i = 0; i < 3 && n; i++) {
    const before = pick(n.previousElementSibling);
    if (before) return before;
    n = n.parentElement;
  }
  // A table layout: the cell before this one.
  const cell = el.closest("td,th");
  if (cell) return pick(cell.previousElementSibling);
  return "";
}

type Signals = {
  type: string;
  autocomplete: string;
  own: ReturnType<typeof tokens>;
  label: ReturnType<typeof tokens>;
  placeholder: ReturnType<typeof tokens>;
  near: ReturnType<typeof tokens>;
  rawOwn: string;
  rawId: string;
  idOwn: ReturnType<typeof tokens>;
  name: string;
  readonlyFilled: boolean;
  months: boolean;
  years: boolean;
  placeholderRaw: string;
  labelRaw: string;
  nearRaw: string;
  numeric: boolean;
};

function signalsOf(el: FillableElement): Signals {
  const type = isTextual(el) ? (el.type || "text").toLowerCase() : el.tagName.toLowerCase();
  const attr = (a: string) => el.getAttribute(a) ?? "";
  const dataAttrs = [...el.attributes].filter((a) => a.name.startsWith("data-") && a.value.length < 60).map((a) => `${a.name.slice(5)} ${a.value}`).join(" ");
  // What the field calls itself. Classes aren't in this: utility CSS is full of words like
  // "min" and "max", and they say nothing about what a box is for.
  const rawId = [attr("name"), attr("id"), attr("aria-label"), attr("title"), attr("formcontrolname"), attr("ng-model"), attr("v-model")].join(" ");
  const rawOwn = [attr("name"), attr("id"), attr("class"), attr("aria-label"), attr("title"), attr("formcontrolname"), attr("ng-model"), attr("v-model"), dataAttrs].join(" ");
  return {
    type,
    autocomplete: attr("autocomplete").toLowerCase().trim(),
    own: tokens(rawOwn),
    idOwn: tokens(rawId),
    rawId,
    label: tokens(labelText(el)),
    placeholder: tokens(attr("placeholder")),
    near: tokens(nearbyText(el)),
    rawOwn,
    placeholderRaw: attr("placeholder"),
    labelRaw: labelText(el),
    nearRaw: nearbyText(el),
    numeric: attr("inputmode") === "numeric" || type === "number" || type === "tel",
    name: attr("name").toLowerCase(),
    readonlyFilled: "readOnly" in el && el.readOnly && !!el.value,
    months: el.tagName === "SELECT" && [...(el as HTMLSelectElement).options].filter((o) => /^(0?[1-9]|1[0-2])$/.test(o.value.trim()) || /^(jan|feb|mar)/i.test(o.text.trim())).length >= 3,
    years: el.tagName === "SELECT" && [...(el as HTMLSelectElement).options].filter((o) => /^(20\d\d|\d\d)$/.test(o.text.trim()) && !/^(0?[1-9]|1[0-2])$/.test(o.text.trim())).length >= 3,
  };
}

const AUTOCOMPLETE: Record<string, FieldRole> = {
  username: "username",
  email: "email",
  "current-password": "password",
  "new-password": "new-password",
  "one-time-code": "otp",
  "cc-number": "card-number",
  "cc-name": "card-name",
  "cc-exp": "card-exp",
  "cc-exp-month": "card-exp-month",
  "cc-exp-year": "card-exp-year",
  "cc-csc": "card-cvv",
  "given-name": "first-name",
  "family-name": "last-name",
  name: "full-name",
  "street-address": "address1",
  "address-line1": "address1",
  "address-line2": "address2",
  "address-level2": "city",
  "address-level1": "state",
  "postal-code": "postcode",
  country: "country",
  "country-name": "country",
  tel: "phone",
  organization: "company",
};

const ROLE_WORDS: [FieldRole, readonly string[]][] = [
  ["password", W.PASSWORD],
  ["otp", W.OTP],
  ["username", W.USERNAME],
  ["email", W.EMAIL],
  ["card-number", W.CARD_NUMBER],
  ["card-name", W.CARD_NAME],
  ["card-cvv", W.CARD_CVV],
  ["card-exp-month", W.CARD_EXP_MONTH],
  ["card-exp-year", W.CARD_EXP_YEAR],
  ["card-exp", W.CARD_EXP],
  ["first-name", W.FIRST_NAME],
  ["last-name", W.LAST_NAME],
  ["full-name", W.FULL_NAME],
  ["address2", W.ADDRESS2],
  ["address1", W.ADDRESS1],
  ["city", W.CITY],
  ["state", W.STATE],
  ["postcode", W.POSTCODE],
  ["country", W.COUNTRY],
  ["phone", W.PHONE],
  ["company", W.COMPANY],
];

/** Points per role. The strongest signal wins, but they add up. */
function scoreRoles(s: Signals): Map<FieldRole, number> {
  const scores = new Map<FieldRole, number>();
  const add = (r: FieldRole, n: number) => scores.set(r, (scores.get(r) ?? 0) + n);

  for (const token of s.autocomplete.split(/\s+/)) {
    const hit = AUTOCOMPLETE[token];
    if (hit) add(hit, 8);
  }
  if (s.type === "password") add("password", 8);
  if (s.type === "email") add("email", 5);
  if (s.type === "tel") add("phone", 2);

  for (const [role, list] of ROLE_WORDS) {
    add(role, hits(s.own, list) * 2);
    add(role, hits(s.label, list) * 2.5);
    add(role, hits(s.placeholder, list) * 2);
    add(role, hits(s.near, list) * 1);
  }
  // A bare "name" means the person's name. "Family name", "user name" and "file name"
  // don't, and their own lists catch the ones that matter.
  for (const [t, weight] of [[s.own, 2], [s.label, 2.5], [s.placeholder, 2]] as const) {
    if (t.joined === "name" || t.joined === "yourname" || s.name === "name") add("full-name", weight * 2);
  }
  if (s.autocomplete.startsWith("tel") && hits(s.own, W.EMAIL) > 0) add("email", 9);
  if (s.label.words.has("full") && s.label.words.has("name")) add("full-name", 8);
  // A number or an ID that's yours, on a site that calls you a customer or member.
  if (["customer", "client", "member", "membership", "account"].some((w) => s.label.words.has(w)) && ["number", "no", "id"].some((w) => s.label.words.has(w)) && s.type !== "password") add("username", 4);
  // An "email address" or a type=email box isn't a street address.
  if (s.type === "email" || hits(s.placeholder, W.EMAIL) > 0 || hits(s.label, W.EMAIL) > 0) scores.delete("address1");
  // What the example looks like says more than any word, in any language.
  if (s.placeholderRaw.includes("@")) add("email", 6);
  if (/^\s*(\d{4}[ -]){3}\d{1,4}\s*$/.test(s.placeholderRaw)) add("card-number", 7);
  if (/^\s*\d{3}[ -]?\d{3}\s*$/.test(s.placeholderRaw)) add("otp", 3);
  if (/^\s*mm\s*\/\s*(yy|aa|jj)(yy)?\s*$/i.test(s.placeholderRaw)) add("card-exp", 5);
  if (/^\s*(cvc|cvv|\d{3,4})\s*$/i.test(s.placeholderRaw)) add("card-cvv", 2);
  if (/\bmm\s*\/\s*(yy|aa|jj)(yy)?\b/i.test(s.labelRaw)) add("card-exp", 7);
  // A number box that says "card" and isn't about the holder.
  if (/\bcard\b/i.test(s.labelRaw) && !/name|holder|gift/i.test(s.labelRaw) && s.numeric) add("card-number", 5);
  // "Corporate ID", "Member ID": an identifier, wherever one's asked for.
  if (s.label.words.has("id") && s.type !== "password") add("username", 4);
  if (s.label.joined === "card") add("card-number", 5);
  // Expiry split in two.
  const ph = s.placeholder.joined;
  if (ph === "mm") add("card-exp-month", 6);
  if (ph === "yy" || ph === "yyyy" || ph === "aa" || ph === "aaaa") add("card-exp-year", 6);
  if (s.type === "select") {
    if (s.months) add("card-exp-month", 6);
    if (s.years) add("card-exp-year", 6);
  }
  if (/\bexp[-_ ]?m(m|onth)?\b/i.test(s.rawOwn)) add("card-exp-month", 5);
  if (/\bexp[-_ ]?y(y|yyy|ear)?\b/i.test(s.rawOwn)) add("card-exp-year", 5);
  // A whole date, with a day in it, is a birthday or a moving-in day. A card's expiry has
  // no day, so "dd/mm/yyyy" and a date picker are never one unless the box says it is.
  const whole = /\bd{1,2}\s*[/.\- ]\s*m{1,2}\b|\bm{1,2}\s*[/.\- ]\s*d{1,2}\b|\by{2,4}\s*[/.\- ]\s*m{1,2}\s*[/.\- ]\s*d{1,2}\b/i;
  const wholeDate = s.type === "date" || whole.test(`${s.placeholderRaw} ${s.labelRaw}`);
  // The same written beside the box, when that's all that made it look like an expiry.
  const wholeBeside = whole.test(s.nearRaw);
  if (!s.autocomplete.includes("cc-")) {
    for (const r of ["card-exp", "card-exp-month", "card-exp-year"] as const) {
      if (wholeDate || (wholeBeside && (scores.get(r) ?? 0) <= 2)) scores.delete(r);
    }
  }
  return scores;
}

// ---- A field's own verdict -------------------------------------------------------

type Scored = { el: FillableElement; scores: Map<FieldRole, number>; signals: Signals; visible: boolean };

function topRole(scores: Map<FieldRole, number>): [FieldRole, number] | null {
  let best: [FieldRole, number] | null = null;
  for (const [r, n] of scores) if (n > 0 && (!best || n > best[1])) best = [r, n];
  return best;
}

const CARD_ROLES: FieldRole[] = ["card-number", "card-name", "card-exp", "card-exp-month", "card-exp-year", "card-cvv"];
const IDENTITY_ROLES: FieldRole[] = ["first-name", "last-name", "full-name", "address1", "address2", "city", "state", "postcode", "country", "phone", "company", "email"];

function isSearchField(s: Signals): boolean {
  return s.type === "search" || s.name === "q" || hits(s.idOwn, W.SEARCH) > 0 || hits(s.placeholder, W.SEARCH) > 1 || hits(s.label, W.SEARCH) > 1;
}

function notLoginField(s: Signals): boolean {
  // "Client address" of type email, a box that says "Email address": still an email.
  if (s.type === "email" || hits(s.placeholder, W.EMAIL) > 0 || hits(s.label, W.EMAIL) > 0) return false;
  return hits(s.idOwn, W.NOT_LOGIN_FIELD) > 0 || hits(s.label, W.NOT_LOGIN_FIELD) > 1 || hits(s.placeholder, W.NOT_LOGIN_FIELD) > 1;
}

// ---- Grouping into forms ------------------------------------------------------------

/** A form element, or the nearest ancestor that's clearly the box around these fields. */
function groupKey(el: FillableElement): Element {
  const form = el.form ?? el.closest("form");
  if (form) {
    // One form around the whole page (ASP.NET does this): with several submit buttons
    // inside, the box around this field with its own button is the real form.
    // Only buttons that show: a form can keep the buttons of its other steps inside it, hidden.
    const all = [...form.querySelectorAll(SENDS)];
    const drawn = all.filter((b) => b.getClientRects().length > 0);
    const sends = drawn.length ? drawn : all;
    if (sends.length > 1) {
      let n: Element | null = el.parentElement;
      for (let i = 0; i < 8 && n && n !== form; i++) {
        if (sends.some((b) => n!.contains(b))) return n;
        n = n.parentElement;
      }
    }
    return withItsButton(form);
  }
  let n: Element | null = el;
  for (let i = 0; i < 8 && n; i++) {
    const p = parentOf(n);
    if (!p || p.tagName === "BODY" || p.tagName === "HTML") break;
    const inputs = countInputs(p);
    // Stop at the first box holding a submit-like button, or more than this field.
    if (p.querySelector("button,input[type=submit],[role=button]") && inputs >= 1) return p;
    n = p;
  }
  return n ?? el;
}

const SENDS = "button:not([type=button]),input[type=submit],input[type=image]";

/** A form whose button sits just outside it: the box around both, as long as that brings in no
 *  other boxes to fill. */
function withItsButton(form: Element): Element {
  if ([...form.querySelectorAll("button,input[type=submit],input[type=image],[role=button]")].some((b) => b.matches(SENDS) || phrase(buttonText(b), W.SUBMIT_WORDS)) || [...form.querySelectorAll("a,div,span")].slice(0, 200).some(linkButton)) return form;
  const own = countInputs(form);
  let n: Element | null = form;
  for (let i = 0; i < 3 && n; i++) {
    const p: Element | null = parentOf(n);
    if (!p || p.tagName === "BODY" || p.tagName === "HTML" || countInputs(p) !== own) break;
    if ([...p.querySelectorAll("button,input[type=submit],[role=button]")].some((b) => phrase(buttonText(b), W.SUBMIT_WORDS))) return p;
    n = p;
  }
  return form;
}

function countInputs(p: Element): number {
  return p.querySelectorAll("input:not([type=hidden]):not([type=checkbox]):not([type=radio]),select,textarea").length;
}

function headingsOf(el: Element): string {
  return [...el.querySelectorAll("h1,h2,h3,h4,legend,[role=heading]")].map((h) => h.textContent ?? "").join(" | ") + " | " + headingAbove(el);
}

function textOf(el: Element): string {
  // Heading, legend and button text carry the form's purpose; body copy mostly doesn't.
  const parts: string[] = [];
  const add = (sel: string, limit: number) => {
    let n = 0;
    for (const x of el.querySelectorAll(sel)) {
      parts.push((x.textContent ?? "").slice(0, 120));
      if (++n >= limit) break;
    }
  };
  add("h1,h2,h3,h4,legend,[role=heading]", 4);
  add("button,input[type=submit],input[type=button],[role=button],a.button,a.btn", 6);
  for (const b of el.querySelectorAll("input[type=submit],input[type=button]")) parts.push((b as HTMLInputElement).value ?? "");
  // Icon buttons and submit inputs named only for screen readers.
  let named = 0;
  for (const b of el.querySelectorAll("button[aria-label],button[aria-labelledby],input[type=submit][aria-labelledby],[role=button][aria-label]")) {
    if (b.textContent?.trim() && !b.hasAttribute("aria-labelledby")) continue;
    parts.push(buttonText(b));
    if (++named >= 6) break;
  }
  return parts.join(" | ");
}

/** The first heading in a box, kept while one page is looked at: many forms have the same boxes
 *  above them, up to the page's own, and each would read all of it. */
let headings: Map<Element, Element | null> | null = null;
function firstHeading(box: Element): Element | null {
  const had = headings?.get(box);
  if (had !== undefined) return had;
  const found = box.querySelector("h1,h2,h3,[role=heading]");
  headings?.set(box, found);
  return found;
}

/** The nearest headings above a box, for forms whose title sits outside them. */
function headingAbove(el: Element): string {
  let n: Element | null = el;
  for (let i = 0; i < 4 && n; i++) {
    const heading = n.parentElement && firstHeading(n.parentElement);
    if (heading) return (heading.textContent ?? "").slice(0, 120);
    n = n.parentElement;
  }
  return "";
}

/** What a button says, including a name it only has for screen readers. */
export function buttonText(b: Element): string {
  const parts = [b.textContent ?? "", (b as HTMLInputElement).value ?? "", b.getAttribute("aria-label") ?? "", b.getAttribute("title") ?? ""];
  const by = b.getAttribute("aria-labelledby");
  if (by) {
    const root = b.getRootNode() as Document | ShadowRoot;
    for (const id of by.split(/\s+/)) {
      try {
        parts.push(root.querySelector?.(`#${CSS.escape(id)}`)?.textContent ?? "");
      } catch {
        /* odd ids */
      }
    }
  }
  return parts.join(" ").replace(/\s+/g, " ").trim().slice(0, 120);
}

/** A button a person can press: visible, or a see-through native button laid over a
 *  styled box that is (a common way to style submit inputs). */
function pressable(b: Element, dom: DomAdapter): boolean {
  if (isVisible(b, dom)) return true;
  const box = b.parentElement;
  if (!box || !isVisible(box, dom)) return false;
  const r = b.getBoundingClientRect();
  const o = box.getBoundingClientRect();
  return r.width >= 10 && r.height >= 10 && r.left >= o.left - 4 && r.right <= o.right + 4 && r.top >= o.top - 4 && r.bottom <= o.bottom + 4;
}

/** A link, or a plain box, dressed as the button that sends a form: it has to look or act like a
 *  button, hold nothing but its words, and say what a sign-in button says. */
function linkButton(el: Element): boolean {
  if (el.tagName !== "A" && el.tagName !== "DIV" && el.tagName !== "SPAN") return false;
  if (el.childElementCount > 3) return false;
  const cls = el.getAttribute("class") ?? "";
  const acts = /(^|[\s_-])(btn|button|submit)([\s_-]|$)/i.test(cls) || el.hasAttribute("onclick") || (el.tagName !== "A" && el.getAttribute("tabindex") === "0");
  if (!acts || el.querySelector("input,select,textarea,button")) return false;
  const text = buttonText(el);
  return !!text && text.length <= 30 && (phrase(text, W.SUBMIT_WORDS) || phrase(text, W.LOGIN_STRONG));
}

function submitOf(group: Element, fields: FillableElement[], dom: DomAdapter): HTMLElement | null {
  const candidates: HTMLElement[] = [];
  for (const el of walk(group, dom)) {
    if (el.tagName === "BUTTON" || el.getAttribute("role") === "button" || (el.tagName === "INPUT" && ["submit", "button", "image"].includes((el as HTMLInputElement).type))) {
      candidates.push(el as HTMLElement);
    } else if (linkButton(el)) candidates.push(el as HTMLElement);
    if (candidates.length > 30) break;
  }
  const ranked = candidates
    .filter((b) => pressable(b, dom) && !fields.includes(b as FillableElement))
    .map((b) => {
      const text = buttonText(b);
      let score = 0;
      if (b.getAttribute("type") === "submit" || b.tagName === "INPUT") score += 3;
      if (phrase(text, W.SUBMIT_WORDS)) score += 3;
      if (/show|hide|toggle|reveal|eye|forgot|sign up|create account|cancel|back|google|apple|facebook|microsoft|sso|github/i.test(text)) score -= 3;
      return { b, score };
    })
    .sort((x, y) => y.score - x.score);
  return ranked[0]?.score > 0 ? ranked[0].b : ranked[0]?.b ?? null;
}

// ---- Deciding ------------------------------------------------------------------------

function classifyGroup(group: Element, scored: Scored[], dom: DomAdapter, pageText: string): FormInfo {
  // A read-only box that already holds a value is showing something, not asking for it.
  const visible = scored.filter((s) => s.visible && !s.signals.readonlyFilled);
  const none: FormInfo = { kind: "none", fields: [], container: group, submit: null };
  if (!visible.length) return none;

  const own = `${group.getAttribute("action") ?? ""} ${group.getAttribute("id") ?? ""} ${group.getAttribute("name") ?? ""} ${group.getAttribute("class") ?? ""} ${group.getAttribute("aria-label") ?? ""}`;
  const text = `${textOf(group)} | ${headingAbove(group)} | ${own}`;
  const allText = `${text} ${group.textContent?.slice(0, 600) ?? ""}`;

  const passwords = visible.filter((s) => {
    // A PIN beside a username is the login. A PIN alone is something else: see detectOtp.
    if (s.signals.type === "password") {
      const idBeside = visible.some((x) => x.signals.type !== "password" && isIdentifier(x));
      // A filled-in box that doesn't call itself a password, with no username beside it, is a
      // setting being shown: an API secret, say. (React mirrors typed values into the attribute,
      // so a value there alone means nothing.)
      const showing = !!s.el.getAttribute("value") && !idBeside && hits(s.signals.label, W.PASSWORD_ONLY) === 0 && hits(s.signals.idOwn, W.PASSWORD_ONLY) === 0;
      // A masked API key, token or signing secret on a settings page, with no account
      // beside it, is configuration. (Beside a username, a "secret key" is the login.)
      const config = !idBeside && saysPassword(s) === false && [s.signals.idOwn, s.signals.label, s.signals.placeholder].some((t) => hits(t, W.SECRET_SETTING) > 0);
      return !showing && !config && (!looksLikePin(s) || idBeside);
    }
    // Some password boxes start as text until focused. Those say so more than once,
    // and hold nothing yet: "password_min" with 12 in it is a setting, and a label
    // with "passport" is a passport.
    if (s.el.tagName !== "INPUT" || (s.el as HTMLInputElement).value) return false;
    const top = topRole(s.scores);
    return top?.[0] === "password" && top[1] >= 6 && !isOtpBox(s.el) && !hitsOtp(s) && hits(s.signals.idOwn, ["passport", "min", "max", "minlength", "maxlength", "length", "policy", "expiry", "expires", "expiration"]) === 0 && !looksLikePin(s);
  });
  const textFields = visible.filter((s) => !passwords.includes(s));

  // Search and newsletter forms: must not trigger.
  if (visible.every((s) => isSearchField(s.signals)) || group.getAttribute("role") === "search") {
    return { ...none, kind: "search" };
  }
  const onlyEmailish = visible.length <= 2 && !passwords.length && visible.some((s) => (topRole(s.scores)?.[0] === "email"));
  if (onlyEmailish && !phrase(text, W.LOGIN_STRONG) && (phrase(allText, W.NEWSLETTER_INTENT) || hits(tokens(own), W.NEWSLETTER) > 0 || visible.some((s) => hits(s.signals.own, W.NEWSLETTER) > 0))) {
    return { ...none, kind: "newsletter" };
  }

  // Card, first: its security code would read as a one-time code otherwise.
  // Card wording, or a box that's plainly a card number, sets the card reading for the rest.
  if (phrase(text, W.CARD_INTENT) || /\b(pay|buy|purchase|payment|checkout|donate|donation|gift)\b/i.test(text) || visible.some((s) => (s.scores.get("card-number") ?? 0) >= 4 || s.signals.autocomplete.includes("cc-number"))) {
    for (const s of visible) {
      if (s.signals.numeric && s.signals.type !== "tel" && !hitsOtp(s) && (s.el as HTMLInputElement).maxLength !== 3 && (s.el as HTMLInputElement).maxLength !== 4 && (/number|digits|\bno\b/i.test(s.signals.labelRaw) || (!s.signals.labelRaw && !(s.el as HTMLInputElement).placeholder && (s.el as HTMLInputElement).inputMode === "numeric" && visible.length >= 3)) && !/gift|phone|mobile|order/i.test(s.signals.labelRaw)) s.scores.set("card-number", Math.max(s.scores.get("card-number") ?? 0, 5));
      // A short box for the code on the back, by its type or by the words beside it.
      const cvvWords = /\b(cvv2?|cvc2?|csc|cid|security code|card code|verification (code|number|value)|digits on the back|back of (your |the )?card)\b/i.test(`${s.signals.labelRaw} ${s.signals.nearRaw} ${s.signals.placeholderRaw}`);
      if ((s.signals.numeric || cvvWords) && (s.el as HTMLInputElement).maxLength >= 3 && (s.el as HTMLInputElement).maxLength <= 4 && (/code|security|back|digits|cvv|cvc/i.test(s.signals.labelRaw) || cvvWords || !s.signals.labelRaw)) {
        s.scores.set("card-cvv", Math.max(s.scores.get("card-cvv") ?? 0, 6));
        // Masked or not, it isn't a password here.
        s.scores.delete("password");
      }
    }
  }
  const giftish = (s: Scored) => /gift|voucher|coupon|loyalty|member/i.test(`${s.signals.rawId} ${[...s.signals.label.words].join(" ")}`);
  const cardFields = visible.filter((s) => topScore(s, CARD_ROLES) && !hitsOtp(s) && !giftish(s));
  const hasCardNumber = cardFields.some((s) => bestOf(s, CARD_ROLES)?.[0] === "card-number");
  const strongCard = cardFields.some((s) => s.signals.autocomplete.split(/\s+/).some((t) => t.startsWith("cc-")));
  // Hosted payment fields: each input in a frame of its own, so a frame may hold just one.
  const framed = doc(group).defaultView !== doc(group).defaultView?.top;
  const hostedHere = !passwords.length && cardFields.length > 0 && !!doc(group).querySelector("iframe");
  const onlyGift = cardFields.length === 1 && /gift|voucher|prepaid|balance/i.test(headingsOf(group));
  if (!onlyGift && (hasCardNumber || hostedHere || (framed && cardFields.length > 0) || (strongCard && cardFields.length >= 1 && !passwords.length))) {
    const named = visible.filter((s) => !cardFields.includes(s) && !giftish(s) && (topRole(s.scores)?.[0] === "full-name" || (s.scores.get("card-name") ?? 0) > 0 || /\bname\b/i.test(s.signals.labelRaw)) && /card|holder|name/i.test(`${s.signals.rawId} ${[...s.signals.label.words].join(" ")}`));
    for (const s of named) s.scores.set("card-name", Math.max(s.scores.get("card-name") ?? 0, 5));
    const fields = assign([...cardFields, ...named], CARD_ROLES);
    return { kind: "card", fields, container: group, submit: submitOf(group, fields.map((f) => f.el), dom) };
  }

  if (phrase(text, W.NOT_LOGIN_INTENT) && !passwords.length && !phrase(text, W.LOGIN_STRONG)) return none;
  const fieldText = visible.map((s) => `${s.signals.rawId} ${[...s.signals.label.words].join(" ")} ${[...s.signals.placeholder.words].join(" ")}`).join(" ");
  if ((phrase(fieldText, W.BACKUP_CODE_INTENT) || /backup|recovery|scratch/i.test(fieldText) || phrase(headingsOf(group), W.BACKUP_CODE_INTENT)) && !passwords.length) return none;
  if (visible.some((s) => s.el.tagName === "TEXTAREA") && !passwords.length && visible.every((s) => topRole(s.scores)?.[0] !== "address1")) return none;

  // OTP: split boxes, or one code box.
  const otpForm = detectOtp(visible, allText, pageText);
  if (otpForm) return { kind: "otp", fields: otpForm, container: group, submit: submitOf(group, otpForm.map((f) => f.el), dom) };

  if (passwords.length) return classifyPasswords(group, visible, passwords, textFields, text, dom);

  // Identity: enough person-and-address fields.
  const idFields = visible.filter((s) => topScore(s, IDENTITY_ROLES) && !/coupon|promo|gift|voucher|comment|message|subject|captcha/i.test(`${s.signals.rawId} ${s.signals.labelRaw}`));
  const addressy = idFields.filter((s) => ["address1", "city", "postcode", "state", "country"].includes(bestOf(s, IDENTITY_ROLES)?.[0] ?? ""));
  const whoish = idFields.filter((s) => ["first-name", "last-name", "full-name", "phone", "email"].includes(bestOf(s, IDENTITY_ROLES)?.[0] ?? ""));
  // An address on its own could be anyone's: a delivery spot, a store search. It takes
  // who it's for as well to be worth offering your details.
  if (whoish.length >= 1 && addressy.length >= 1) {
    const fields = assign(idFields, IDENTITY_ROLES);
    // One name box only: it wants the whole name, however it's labelled.
    const names = fields.filter((f) => ["first-name", "last-name", "full-name"].includes(f.role));
    if (names.length === 1 && !/given-name|family-name/.test(names[0].el.getAttribute("autocomplete") ?? "")) names[0].role = "full-name";
    return { kind: "identity", fields, container: group, submit: submitOf(group, fields.map((f) => f.el), dom) };
  }

  // Password's coming next: one identifier box, on something that reads like a sign-in.
  const phoneLogin = textFields.filter((s) => s.signals.type === "tel" && /code|continue|next|sign ?in|log ?in/i.test(textOf(group)));
  const ids = [...textFields.filter((s) => isIdentifier(s)), ...phoneLogin];
  const inFooter = !!group.closest?.("footer,[role=contentinfo]");
  if (ids.length === 1 && textFields.length <= 2 && !notLoginField(ids[0].signals) && !inFooter) {
    const s = ids[0];
    const sigStrong = (s.scores.get("username") ?? 0) >= 4 || (s.scores.get("email") ?? 0) >= 4 || phoneLogin.includes(s);
    const submit = submitOf(group, [s.el], dom);
    const submitText = submit ? buttonText(submit) : "";
    // Its own heading or button has to say so. The page's title can't speak for a
    // newsletter box in the corner of a sign-in page. A box that calls itself the
    // account's username, or a Forgot password link beside it, says so too.
    const ownsLogin = s.signals.autocomplete.split(/\s+/).some((t) => t === "username" || t === "webauthn") || phrase(allText, W.FORGOT_INTENT);
    const signinWords = phrase(text, W.LOGIN_STRONG) || phrase(submitText, W.LOGIN_INTENT) || phoneLogin.includes(s) || (ownsLogin && phrase(`${text} ${submitText}`, W.LOGIN_INTENT));
    // The button that sends it comes after it. One earlier on the page (a header's Log in,
    // say) belongs to something else.
    const after = !!submit && !!(s.el.compareDocumentPosition(submit) & Node.DOCUMENT_POSITION_FOLLOWING);
    const hasContinue = !!submit && after && !/sign me up|subscribe|join|notify|keep me/i.test(submitText);
    if (sigStrong && signinWords && hasContinue) {
      const role: FieldRole = "username";
      return { kind: "email-first", fields: [{ el: s.el, role, score: s.scores.get("username") ?? 0 }], container: group, submit: submitOf(group, [s.el], dom) };
    }
  }
  return none;
}

function doc(el: Element): Document {
  return el.ownerDocument;
}

function hitsOtp(s: Scored): boolean {
  return s.signals.autocomplete.includes("one-time-code") || hits(s.signals.own, ["otp", "totp", "mfa", "2fa", "verificationcode", "verifycode", "authcode", "smscode"]) > 0;
}

function bestOf(s: Scored, among: FieldRole[]): [FieldRole, number] | null {
  let best: [FieldRole, number] | null = null;
  for (const r of among) {
    const n = s.scores.get(r) ?? 0;
    if (n > 0 && (!best || n > best[1])) best = [r, n];
  }
  return best;
}

function topScore(s: Scored, among: FieldRole[]): boolean {
  const best = bestOf(s, among);
  const overall = topRole(s.scores);
  return !!best && !!overall && best[1] >= overall[1] && best[1] >= 2;
}

/** Each element gets its best role, and each single-use role goes to its best element. */
function assign(list: Scored[], among: FieldRole[]): Field[] {
  const taken = new Map<FieldRole, Field>();
  const ordered = [...list].sort((a, b) => (bestOf(b, among)?.[1] ?? 0) - (bestOf(a, among)?.[1] ?? 0));
  const out: Field[] = [];
  for (const s of ordered) {
    const ranks = among
      .map((r) => [r, s.scores.get(r) ?? 0] as const)
      .filter(([, n]) => n > 0)
      .sort((a, b) => b[1] - a[1]);
    for (const [r, n] of ranks) {
      if (taken.has(r)) continue;
      const f = { el: s.el, role: r, score: n };
      taken.set(r, f);
      out.push(f);
      break;
    }
  }
  const order = list.map((s) => s.el);
  return out.sort((a, b) => order.indexOf(a.el) - order.indexOf(b.el));
}

function isIdentifier(s: Scored): boolean {
  if (s.el.tagName !== "INPUT") return false;
  if (isSearchField(s.signals)) return false;
  const u = s.scores.get("username") ?? 0;
  const e = s.scores.get("email") ?? 0;
  const top = topRole(s.scores);
  if (!top) return false;
  if (u === 0 && e === 0) return false;
  return Math.max(u, e) >= top[1] - 0.5;
}

function detectOtp(visible: Scored[], text: string, pageText: string): Field[] | null {
  const anyPw = visible.some((s) => s.signals.type === "password" && !isOtpLike(s));
  // Split boxes: several short neighbours in a row.
  const boxes = visible.filter((s) => s.el.tagName === "INPUT" && isShortBox(s.el as HTMLInputElement));
  // Digit boxes beside a box for something else are a game code, say, and not a sign-in.
  const besides = visible.filter((s) => !boxes.includes(s) && s.el.tagName === "INPUT");
  if (boxes.length >= 3 && boxes.length <= 12 && !anyPw && !besides.length) {
    const intent = phrase(`${text} ${pageText}`, W.OTP_INTENT) || boxes.some((s) => hitsOtp(s) || s.signals.autocomplete.includes("one-time-code"));
    const singles = boxes.every((s) => (s.el as HTMLInputElement).maxLength === 1 || (s.el as HTMLInputElement).inputMode === "numeric" || (s.el as HTMLInputElement).size === 1);
    if (intent || singles) return boxes.map((s) => ({ el: s.el, role: "otp-digit", score: 5 }));
  }
  if (anyPw) return null;
  // One box.
  // One short number box and a confirm button, whatever it's called: a code.
  const onlyOne = visible.filter((s) => s.el.tagName === "INPUT");
  if (onlyOne.length === 1 && !notLoginField(onlyOne[0].signals) && !isSearchField(onlyOne[0].signals)) {
    const s = onlyOne[0];
    const el = s.el as HTMLInputElement;
    const framedHere = doc(s.el).defaultView !== doc(s.el).defaultView?.top;
    const shortNumber = !framedHere && ((s.signals.numeric && el.maxLength >= 4 && el.maxLength <= 10) || (s.signals.numeric && s.signals.type !== "tel" && el.maxLength < 0 && phrase(`${text} ${pageText}`, W.OTP_INTENT)) || /^\s*\d{2,4}[ -]?\d{2,4}\s*$/.test(s.signals.placeholderRaw));
    const looksElse = /\b(coupon|promo|gift|discount|zip|postal|post ?code|pin ?code|delivery|shipping|tracking|voucher|redeem|invite|referral|order|member|look ?up|find|search|quantity|qty|amount|age|year)\b/i.test(`${s.signals.rawId} ${s.signals.labelRaw} ${s.signals.placeholderRaw}`) || /coupon|promo|gift|discount|voucher|redeem|tracking|postcode|zip code/i.test(text);
    if (shortNumber && !looksElse && (s.scores.get("username") ?? 0) <= 2 && (s.scores.get("email") ?? 0) <= 2 && (s.scores.get("phone") ?? 0) <= 2) return [{ el: s.el, role: "otp", score: 4 }];
  }
  const coded = visible.filter((s) => !notLoginField(s.signals) && (s.signals.autocomplete.includes("one-time-code") || otpScore(s) >= 4));
  if (coded.length === 1) {
    const s = coded[0];
    const strongOwn = s.signals.autocomplete.includes("one-time-code") || hitsOtp(s);
    const verifyWords = phrase(`${text} ${pageText}`, W.OTP_INTENT);
    const others = visible.filter((x) => x !== s && isIdentifier(x));
    if ((strongOwn || verifyWords) && !others.length && !phrase(text, ["coupon", "promo", "gift", "discount", "zip", "postal", "tracking", "voucher", "redeem"])) {
      return [{ el: s.el, role: "otp", score: otpScore(s) }];
    }
  }
  return null;
}

function otpScore(s: Scored): number {
  const n = s.scores.get("otp") ?? 0;
  // "code" alone is weak: a coupon is a code too.
  return n;
}

/** A short numeric box, masked or not: a PIN or a code, not a site's password. */
function looksLikePin(s: Scored): boolean {
  const el = s.el as HTMLInputElement;
  return s.signals.numeric && el.maxLength > 0 && el.maxLength <= 8 && hits(s.signals.label, W.PASSWORD_ONLY) === 0;
}

function isOtpLike(s: Scored): boolean {
  return hitsOtp(s) || (s.signals.type === "password" && (s.el as HTMLInputElement).maxLength > 0 && (s.el as HTMLInputElement).maxLength <= 8);
}

function isShortBox(el: HTMLInputElement): boolean {
  if (el.type !== "text" && el.type !== "tel" && el.type !== "number" && el.type !== "password") return false;
  if (el.maxLength === 1 || el.size === 1) return true;
  const r = el.getBoundingClientRect();
  if (el.type === "number" && r.width > 0 && r.width < 90) return true;
  return el.maxLength > 0 && el.maxLength <= 2 && r.width < 80;
}

function classifyPasswords(group: Element, visible: Scored[], passwords: Scored[], textFields: Scored[], text: string, dom: DomAdapter): FormInfo {
  const sig = (s: Scored) => [s.signals.own, s.signals.label, s.signals.placeholder, s.signals.near];
  const says = (s: Scored, list: readonly string[]) => sig(s).some((t) => hits(t, list) > 0);
  const auto = (s: Scored, v: string) => s.signals.autocomplete.split(/\s+/).includes(v);

  // Not this site's own login: a Wi-Fi password, say. The form names the network it
  // sets (an SSID box, a WPA choice), or says so with no word of signing in.
  const networkForm = visible.some((s) => hits(s.signals.idOwn, W.WIFI_FIELD) > 0 || /\b(ssid|network name|wpa[23]?|wep|psk|pre-?shared key|network key|wireless (password|key))\b/i.test(`${s.signals.labelRaw} ${s.signals.placeholderRaw}`) || (s.el.tagName === "SELECT" && [...(s.el as HTMLSelectElement).options].some((o) => /\b(wpa[23]?|wep)\b/i.test(o.text))));
  // A router's own way in names the router too, and its button says it lets you in, in any language.
  const letsIn = () => phrase(buttonText(submitOf(group, passwords.map((p) => p.el), dom) ?? group.ownerDocument.createElement("i")), W.LOGIN_STRONG);
  if (networkForm || (passwords.every((p) => notLoginField(p.signals)) && !letsIn()) || (phrase(text, ["wi-fi", "wifi", "router", "ssid", "network settings", "wireless"]) && !phrase(text, ["sign in", "log in", "login"]) && !letsIn())) {
    return { kind: "none", fields: [], container: group, submit: null };
  }

  const fields: Field[] = [];
  const hasNew = passwords.some((p) => auto(p, "new-password"));
  // Sites get autocomplete wrong often enough that what the labels say wins.
  const saidConfirm = passwords.some((p) => says(p, W.CONFIRM) && !says(p, W.CURRENT_PASSWORD));
  const hasCurrent = passwords.some((p) => says(p, W.CURRENT_PASSWORD) || (auto(p, "current-password") && !saidConfirm));
  const changeWords = phrase(text, W.CHANGE_INTENT);
  const signupWords = phrase(text, W.SIGNUP_INTENT);
  const loginWords = phrase(text, W.LOGIN_STRONG);

  const newish = (p: Scored) => auto(p, "new-password") || says(p, W.NEW_PASSWORD);
  const confirmish = (p: Scored) => says(p, W.CONFIRM);
  // Of several boxes that could be the confirm box, the one whose words say so beats one
  // whose name merely ends in 2; failing that, the last, since confirm comes last.
  const confirmOf = (list: Scored[]) => {
    const all = list.filter(confirmish);
    const worded = all.filter((p) => [p.signals.label, p.signals.placeholder, p.signals.near].some((t) => hits(t, W.CONFIRM) > 0));
    return worded[worded.length - 1] ?? all[all.length - 1];
  };

  let kind: FormKind;
  const personNamed = textFields.some((s) => topScore(s, ["first-name", "last-name", "full-name"]));
  if (passwords.length >= 3 || (passwords.length === 2 && hasCurrent) || (hasCurrent && (changeWords || hasNew))) {
    kind = "change-password";
  } else if (passwords.length === 2) {
    // Two boxes: new + confirm. Sign-up if it asks who you are, else change/reset.
    const ids = textFields.filter(isIdentifier);
    const identity = textFields.some((s) => topScore(s, ["first-name", "last-name", "full-name"]));
    kind = changeWords && !signupWords && ids.length === 0 && !identity ? "change-password" : ids.length || identity || signupWords ? "signup" : "change-password";
  } else if (hasNew && changeWords) {
    kind = "change-password";
  } else if ((hasNew && (signupWords || personNamed || !textFields.some(isIdentifier))) || (signupWords && !loginWords) || (personNamed && textFields.filter(isIdentifier).length >= 1 && !loginWords)) {
    // A name as well as a login: you're signing up, not in.
    kind = "signup";
  } else if (textFields.filter(isIdentifier).length === 0) {
    // A password box with nothing to send it, like a strength tester, isn't a sign-in.
    // A hosted password box in a frame gets its button from the page around it.
    const inFrame = doc(group).defaultView !== doc(group).defaultView?.top;
    const pwSubmit = submitOf(group, passwords.map((p) => p.el), dom);
    if (!changeWords && !inFrame && !pwSubmit) return { kind: "none", fields: [], container: group, submit: null };
    // A lone password box that a page tests, or that a settings page saves, isn't a way in.
    // Only a button that plainly saves or makes something counts against it: a step's own
    // wording ("Carry on", "Log on", any language) is too varied to require.
    const pwButton = pwSubmit ? buttonText(pwSubmit) : "";
    const savesSomething = !!pwButton && phrase(pwButton, W.SETTINGS_BUTTON) && !phrase(`${text} ${pwButton}`, W.LOGIN_INTENT) && !auto(passwords[0], "current-password");
    const tester = phrase(`${text} ${group.textContent?.slice(0, 600) ?? ""}`, W.PASSWORD_TESTER);
    // One that keeps a new password isn't either, even under a heading that says Login.
    const savesNew = !!pwButton && phrase(pwButton, W.SETTINGS_BUTTON) && !phrase(pwButton, W.LOGIN_STRONG) && says(passwords[0], W.NEW_PASSWORD);
    if (!changeWords && (tester || savesSomething || savesNew)) return { kind: "none", fields: [], container: group, submit: null };
    kind = changeWords ? "change-password" : "password-next";
  } else {
    // Both words about: a tab page or a "no account? sign up" link. Field count decides.
    kind = signupWords && textFields.filter(isIdentifier).length >= 2 ? "signup" : "signin";
  }

  // Passwords in page order.
  if (kind === "change-password" || kind === "signup") {
    const order = [...passwords];
    if (kind === "change-password") {
      // Three boxes in a row are current, new, confirm, whatever they're called.
      const anyLabel = order.some((p) => says(p, W.CURRENT_PASSWORD) || says(p, W.NEW_PASSWORD) || confirmish(p));
      const current = order.find((p) => says(p, W.CURRENT_PASSWORD)) ?? (order.length === 3 && !anyLabel ? order[0] : order.find((p) => auto(p, "current-password") && !confirmish(p))) ?? (order.length === 3 ? order[0] : undefined);
      const rest = order.filter((p) => p !== current);
      if (current) fields.push({ el: current.el, role: "current-password", score: 8 });
      const confirm = confirmOf(rest) ?? (rest.length > 1 ? rest[rest.length - 1] : undefined);
      const nu = rest.find((p) => p !== confirm && (newish(p) || !confirm)) ?? rest.find((p) => p !== confirm);
      if (nu) fields.push({ el: nu.el, role: "new-password", score: 8 });
      if (confirm && confirm !== nu) fields.push({ el: confirm.el, role: "confirm-password", score: 8 });
    } else {
      const confirm = confirmOf(order) ?? (order.length > 1 ? order[order.length - 1] : undefined);
      const nu = order.find((p) => p !== confirm) ?? order[0];
      fields.push({ el: nu.el, role: "new-password", score: 8 });
      if (confirm && confirm !== nu) fields.push({ el: confirm.el, role: "confirm-password", score: 8 });
    }
  } else {
    fields.push({ el: passwords[0].el, role: "password", score: 8 });
  }

  if (kind === "signin" || kind === "password-next" || kind === "signup") {
    const ids = textFields.filter(isIdentifier).filter((s) => !notLoginField(s.signals));
    const before = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    const firstPw = passwords[0].el;
    if (kind === "signup") {
      // An email that's also the login is the username; "email" only means a separate
      // contact address next to a username box.
      const email = ids.find((s) => (s.scores.get("email") ?? 0) > (s.scores.get("username") ?? 0));
      const user = ids.find((s) => s !== email);
      if (email) fields.push({ el: email.el, role: user ? "email" : "username", score: 6 });
      if (user) fields.push({ el: user.el, role: "username", score: 6 });
      if (!email && !user) {
        const phone = textFields.find((s) => s.signals.type === "tel");
        if (phone) fields.push({ el: phone.el, role: "username", score: 4 });
      }
      for (const s of textFields) {
        if (ids.includes(s)) continue;
        const r = bestOf(s, ["first-name", "last-name", "full-name", "phone", "company"]);
        if (r && r[1] >= 2 && topScore(s, ["first-name", "last-name", "full-name", "phone", "company"])) fields.push({ el: s.el, role: r[0], score: r[1] });
      }
    } else {
      // Sign-in: the identifier closest before the password. Any text input just
      // before it counts if nothing named one, since many forms have no good names.
      const prior = ids.filter((s) => before(s.el, firstPw));
      const pick = prior[prior.length - 1] ?? ids[0];
      if (pick) {
        fields.push({ el: pick.el, role: "username", score: 6 });
      } else {
        // Any box right before the password, whatever it's called, unless it says it's a search.
        // Not a box for a web address, a number of things or a date: those are settings.
        const plainBefore = textFields.filter((s) => s.el.tagName === "INPUT" && before(s.el, firstPw) && !notLoginField(s.signals) && !["search", "url", "number", "range", "date", "month"].includes(s.signals.type) && hits(s.signals.placeholder, W.SEARCH) === 0);
        const last = plainBefore[plainBefore.length - 1];
        if (last) fields.push({ el: last.el, role: "username", score: 2 });
      }
      kind = fields.some((f) => f.role === "username") ? "signin" : "password-next";
    }
  } else if (kind === "change-password") {
    // A change form sometimes holds a code or the username too.
    const code = textFields.find((s) => (s.scores.get("otp") ?? 0) >= 4 || s.signals.autocomplete.includes("one-time-code"));
    if (code) fields.push({ el: code.el, role: "otp", score: 5 });
  }

  const order = visible.map((s) => s.el);
  fields.sort((a, b) => order.indexOf(a.el) - order.indexOf(b.el));
  return { kind, fields, container: group, submit: submitOf(group, fields.map((f) => f.el), dom) };
}

/** A sign-in page with no button we'd know: a plain link, a label or a picture that says Log in, or
 *  nothing but the Enter key. Asked only when nothing else on the page can be filled, and it shows
 *  one password box and few others. The page has to say it's a way in, and one that says it saves,
 *  changes or tries out a password isn't. */
function plainSignIn(document: Document, rows: Scored[], dom: DomAdapter): FormInfo | null {
  const shown = rows.filter((s) => s.visible && !s.signals.readonlyFilled);
  const secret = shown.filter((s) => s.signals.type === "password");
  if (secret.length !== 1 || shown.length > 4 || shown.some((s) => s.el.tagName === "TEXTAREA")) return null;
  const [pw] = secret;
  const of = (s: Scored) => [s.signals.idOwn, s.signals.label, s.signals.placeholder];
  if (pw.el.getAttribute("value") || looksLikePin(pw) || notLoginField(pw.signals) || pw.signals.autocomplete.includes("new-password")) return null;
  if (of(pw).some((t) => hits(t, W.SECRET_SETTING) > 0 || hits(t, W.NEW_PASSWORD) > 0 || hits(t, W.CONFIRM) > 0) || shown.some((s) => hits(s.signals.idOwn, W.WIFI_FIELD) > 0)) return null;
  const buttons = [...document.querySelectorAll("button,input[type=submit],input[type=button],[role=button]")].slice(0, 30);
  if (buttons.some((b) => phrase(buttonText(b), W.SETTINGS_BUTTON) && isVisible(b, dom))) return null;
  const titles = `${document.title} | ${[...document.querySelectorAll("h1,h2,h3,h4,legend,[role=heading]")].slice(0, 6).map((h) => (h.textContent ?? "").slice(0, 120)).join(" | ")}`;
  if ([W.CHANGE_INTENT, W.PASSWORD_TESTER, W.SIGNUP_INTENT].some((list) => phrase(titles, list))) return null;
  const after = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  // What someone would press, after the box: short, and with nothing in it but its words.
  const press = [...document.querySelectorAll("a,label,img[alt],button,input[type=button],[role=button],[onclick],div,span")]
    .filter((b) => after(pw.el, b))
    .slice(0, 80)
    .find((b) => {
      if (b.childElementCount > 2 || b.contains(pw.el) || b.querySelector("input,select,textarea")) return false;
      const text = b.getAttribute("alt") ?? buttonText(b);
      return text.length <= 30 && phrase(text, W.LOGIN_STRONG) && isVisible(b, dom);
    });
  if (!press && (phrase(titles, W.NOT_LOGIN_INTENT) || !phrase(`${titles} | ${document.location?.pathname ?? ""}`, W.LOGIN_STRONG))) return null;
  const user = shown.filter((s) => s.el.tagName === "INPUT" && after(s.el, pw.el) && !isSearchField(s.signals) && !notLoginField(s.signals) && !["search", "url", "number", "range", "date", "month"].includes(s.signals.type)).pop();
  const fields: Field[] = [...(user ? [{ el: user.el, role: "username" as const, score: 4 }] : []), { el: pw.el, role: "password", score: 6 }];
  let container: Element | null = pw.el.parentElement;
  while (container && user && !container.contains(user.el)) container = container.parentElement;
  return { kind: user ? "signin" : "password-next", fields, container, submit: (press as HTMLElement | undefined) ?? null };
}

/** Whether a form says for itself that it's a way in. Asked before filling with nobody there:
 *  a mail server's settings and "Add user" have a username and a password box too. ``button``:
 *  only its own button's word counts. */
export function saysSignIn(form: FormInfo, doc: Document, button = false): boolean {
  const pressed = form.submit ? buttonText(form.submit) : "";
  if (phrase(pressed, W.LOGIN_STRONG)) return !form.container || countInputs(form.container) <= 4;
  if (button || phrase(pressed, W.SETTINGS_BUTTON) || (form.container && countInputs(form.container) > 4)) return false;
  if (form.fields.some((f) => f.el.getAttribute("autocomplete")?.includes("current-password"))) return true;
  const c = form.container;
  const own = c ? `${textOf(c)} | ${headingAbove(c)} | ${["action", "id", "name", "class", "aria-label"].map((a) => c.getAttribute(a) ?? "").join(" ")}` : "";
  return phrase(`${own} | ${doc.title} | ${doc.location?.pathname ?? ""}`, W.LOGIN_STRONG);
}

/** Boxes on the whole page that take text or a choice. */
export const inputsOnPage = (doc: Document) => (doc.body ? countInputs(doc.body) : 0);

const PRIORITY: Record<FormKind, number> = {
  signin: 9,
  "change-password": 8,
  signup: 7,
  "password-next": 8,
  otp: 7,
  "email-first": 6,
  card: 5,
  identity: 4,
  search: 1,
  newsletter: 1,
  none: 0,
};

/** Everything fillable on this document (one frame). Frames are analysed by their own
 *  content script, and the extension compares origins before filling across them. */
/** The boxes for a name, an address, an email or a phone, whatever the form is for. Only for a
 *  person who has just said that this page is to get them: a contact form has them too, and
 *  is otherwise left alone. */
export function detailForm(doc: Document, dom: DomAdapter = {}): FormInfo | null {
  const groups = new Map<Element, Scored[]>();
  let seen = 0;
  for (const el of walk(doc, dom)) {
    if (!isField(el)) continue;
    if (++seen > MAX_INPUTS) break;
    const signals = signalsOf(el);
    const box = el as HTMLInputElement;
    if (box.type === "password" || isSearchField(signals) || box.disabled || !isVisible(el, dom) || looksHoneypot(el, signals.rawOwn)) continue;
    const row: Scored = { el, scores: scoreRoles(signals), signals, visible: true };
    if (!topScore(row, IDENTITY_ROLES) || /coupon|promo|gift|voucher|comment|message|subject|captcha/i.test(`${signals.rawId} ${signals.labelRaw}`)) continue;
    const key = groupKey(el);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const [group, rows] = [...groups].sort((a, b) => b[1].length - a[1].length)[0] ?? [];
  if (!group || !rows) return null;
  const fields = assign(rows, IDENTITY_ROLES);
  // One email box alone is a newsletter or a sign-in as often as not.
  if (fields.every((f) => f.role === "email")) return null;
  const names = fields.filter((f) => ["first-name", "last-name", "full-name"].includes(f.role));
  if (names.length === 1 && !/given-name|family-name/.test(names[0].el.getAttribute("autocomplete") ?? "")) names[0].role = "full-name";
  return { kind: "identity", fields, container: group, submit: null };
}

export function analyzePage(doc: Document, dom: DomAdapter = {}): PageInfo {
  headings = new Map();
  try {
    return lookAt(doc, dom);
  } finally {
    headings = null;
  }
}

function lookAt(doc: Document, dom: DomAdapter): PageInfo {
  const fields: FillableElement[] = [];
  for (const el of walk(doc, dom)) {
    if (isField(el)) {
      fields.push(el);
      if (fields.length >= MAX_INPUTS) break;
    }
  }
  const groups = new Map<Element, Scored[]>();
  for (const el of fields) {
    const signals = signalsOf(el);
    const key = groupKey(el);
    const visible = isVisible(el, dom) && !looksHoneypot(el, signals.rawOwn) && !(el as HTMLInputElement).disabled;
    const row: Scored = { el, scores: scoreRoles(signals), signals, visible };
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const pageText = `${doc.title} ${doc.querySelector("h1")?.textContent ?? ""} ${location?.pathname ?? ""}`;
  let forms = [...groups].map(([group, scored]) => classifyGroup(group, scored, dom, pageText)).filter((f) => f.kind !== "none" && f.kind !== "search" && f.kind !== "newsletter" ? f.fields.length > 0 : true);
  // A page with a real password form: any lone email box elsewhere on it is for
  // something else (a newsletter, a guest checkout), not the start of a sign-in.
  if (forms.some((f) => ["signin", "password-next", "signup", "change-password"].includes(f.kind))) {
    forms = forms.filter((f) => f.kind !== "email-first");
  }
  const lone = forms.filter((f) => f.kind === "email-first");
  if (lone.length > 1) {
    const says = (f: FormInfo) => !!f.container && phrase(`${textOf(f.container)} ${headingsOf(f.container)}`, W.LOGIN_STRONG);
    const keep = lone.find(says) ?? lone[0];
    forms = forms.filter((f) => f.kind !== "email-first" || f === keep);
  }
  const fillable = forms.filter((f) => f.fields.length > 0);
  const best = fillable.sort((a, b) => PRIORITY[b.kind] - PRIORITY[a.kind] || b.fields.length - a.fields.length)[0] ?? null;
  if (!best) {
    const plain = plainSignIn(doc, [...groups.values()].flat(), dom);
    if (plain) return { forms: [plain, ...forms], best: plain };
  }
  return { forms, best };
}
