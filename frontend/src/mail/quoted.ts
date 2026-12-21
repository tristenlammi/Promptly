/**
 * Finding the quoted tail of an email: the copy of the earlier messages that
 * mail apps put under a reply. In a conversation those messages are already
 * on the page, so the copy is folded away behind a "…" button.
 *
 * Only what is shown changes. The stored email and what gets sent are whole:
 * other people's mail apps expect the quote to be there.
 *
 * Cautious on purpose. When it isn't clear where the quote starts, or nothing
 * would be left above it, the whole email is shown as before.
 */

/** "On Fri 18 Dec 2026 at 05:19, Someone <a@b.c> wrote:" and its cousins. */
const WROTE = /^(On\b[\s\S]{4,300}\bwrote\s*:|Le\b[\s\S]{4,300}\ba écrit\s*:|Am\b[\s\S]{4,300}\bschrieb\b[^:]{0,80}:|El\b[\s\S]{4,300}\bescribió\s*:|Em\b[\s\S]{4,300}\bescreveu\s*:)$/i;
/** Outlook's header block above the earlier message. */
const OUTLOOK = /^From:\s[\s\S]{1,300}?(Sent|Date):\s[\s\S]{1,300}?Subject:\s/i;
const DASHES = /^-{2,}\s*Original Message\s*-{2,}/i;
const FORWARD = /^\s*(fw|fwd)\s*:/i;
const FORWARD_MARK = /-{3,}\s*Forwarded message\s*-{3,}|Begin forwarded message:/i;

const squash = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

/** A forward's quote is the point of the email: never fold it. */
export function isForward(subject: string | null | undefined): boolean {
  return FORWARD.test(subject ?? "");
}

function hasContent(node: Node): boolean {
  if (node.nodeType === 3) return squash(node.textContent) !== "";
  if (node.nodeType !== 1) return false;
  const el = node as Element;
  return squash(el.textContent) !== "" || el.tagName === "IMG" || el.querySelector("img") !== null;
}

/** Removes ``from`` and everything after it in the document. */
function cutFrom(from: Node, body: Element): void {
  let node: Node | null = from;
  while (node && node !== body) {
    const parent: Node | null = node.parentNode;
    while (node.nextSibling) node.nextSibling.remove();
    if (node === from) (node as ChildNode).remove();
    node = parent;
  }
}

/** The next thing with something in it after ``el``, in reading order. */
function nextWithContent(el: Element, body: Element): Node | null {
  let node: Node | null = el;
  while (node && node !== body) {
    for (let sib = node.nextSibling; sib; sib = sib.nextSibling) if (hasContent(sib)) return sib;
    node = node.parentNode;
  }
  return null;
}

function startsQuote(node: Node | null): boolean {
  if (!node) return false;
  if (node.nodeType === 3) return squash(node.textContent).startsWith(">");
  const el = node as Element;
  if (el.tagName === "BLOCKQUOTE") return true;
  const text = squash(el.textContent);
  if (text.startsWith(">")) return true;
  // The quote may be wrapped (a div around Gmail's blockquote).
  const first = el.querySelector("blockquote");
  return first !== null && squash(el.textContent).startsWith(squash(first.textContent).slice(0, 40));
}

function findCut(body: Element): Element | null {
  // 1. A "… wrote:" line with the quote right after it. The first one in
  //    reading order: later ones are inside the quote.
  for (const el of Array.from(body.querySelectorAll("div,p,span,font,td,li,b,i"))) {
    const text = squash(el.textContent);
    if (text.length > 400 || text.length < 10) continue;
    if (el.closest("blockquote")) break; // already inside a quote: stop looking
    if (WROTE.test(text) && startsQuote(nextWithContent(el, body))) return el;
    if (DASHES.test(text)) return el;
  }
  // 2. Outlook: a rule, then "From: … Sent: … Subject: …".
  for (const el of Array.from(body.querySelectorAll("div,p,td"))) {
    if (el.closest("blockquote")) break;
    const text = squash(el.textContent);
    if (!OUTLOOK.test(text.slice(0, 700))) continue;
    // The smallest block that still starts with the header.
    const inner = Array.from(el.querySelectorAll("div,p,td")).find((c) => OUTLOOK.test(squash(c.textContent).slice(0, 700)));
    if (inner) continue;
    // The rule above it goes too. It may sit beside a block wrapped around the header.
    let top: Element = el;
    for (;;) {
      let prev = top.previousElementSibling;
      while (prev && !hasContent(prev) && prev.tagName !== "HR") prev = prev.previousElementSibling;
      if (prev?.tagName === "HR") return prev;
      if (prev || !top.parentElement || top.parentElement === body) return el;
      if (Array.from(top.parentElement.childNodes).some((n) => n !== top && !top.contains(n) && (top.compareDocumentPosition(n) & 2) !== 0 && hasContent(n))) return el;
      top = top.parentElement;
    }
  }
  // 3. Nothing announced it, but the email ends with a quote block.
  let last: Element | null = body;
  while (last) {
    const kids: Element[] = Array.from(last.children).filter(hasContent);
    const tail: Element | undefined = kids[kids.length - 1];
    if (!tail) return null;
    if (tail.tagName === "BLOCKQUOTE") {
      // Text after the block in the same parent is part of the reply.
      for (let sib = tail.nextSibling; sib; sib = sib.nextSibling) if (hasContent(sib)) return null;
      return tail;
    }
    last = tail;
  }
  return null;
}

/**
 * The email's HTML without its quoted tail, or null when there is nothing
 * to fold (no quote found, a forward, or nothing would be left).
 */
export function withoutQuoted(html: string, subject?: string | null): string | null {
  if (!html || isForward(subject) || typeof DOMParser === "undefined") return null;
  if (!/<blockquote|wrote\s*:|a écrit|schrieb|escribió|escreveu|Original Message|From:/i.test(html)) return null;
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(`<!doctype html><html><body>${html}</body></html>`, "text/html");
  } catch {
    return null;
  }
  const body = doc.body;
  if (!body) return null;
  const cut = findCut(body);
  if (!cut) return null;
  // A forward sent with another subject.
  let before = "";
  const walker = doc.createTreeWalker(body, 4 /* text */);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (cut.contains(n) || (cut.compareDocumentPosition(n) & 4) /* following */) break;
    before += n.textContent;
  }
  if (FORWARD_MARK.test(before) || FORWARD_MARK.test(squash(cut.textContent).slice(0, 200))) return null;
  cutFrom(cut, body);
  // Line breaks and empty blocks left dangling above the cut.
  const trim = (el: Element) => {
    for (let last = el.lastChild; last; last = el.lastChild) {
      if (last.nodeType === 1 && (last as Element).tagName !== "IMG" && hasContent(last)) {
        trim(last as Element);
        return;
      }
      if (hasContent(last)) return;
      last.remove();
    }
  };
  trim(body);
  if (!hasContent(body)) return null;
  return body.innerHTML;
}

/** The same for an email that is plain text. */
export function withoutQuotedText(text: string, subject?: string | null): string | null {
  if (!text || isForward(subject)) return null;
  const lines = text.split(/\r?\n/);
  let cut = lines.findIndex((l) => l.startsWith(">") || DASHES.test(l.trim()));
  // "… wrote:" with nothing marked after it still starts the quote.
  const wrote = lines.findIndex((l, i) => WROTE.test(squash(l)) || (/\bwrote:\s*$/.test(l) && i > 0 && WROTE.test(squash(`${lines[i - 1]} ${l}`))));
  if (cut === -1 && wrote === -1) return null;
  if (cut === -1) cut = wrote;
  else {
    // Back over the blank lines and the "… wrote:" line (it may be wrapped
    // onto two lines) that announce the quote.
    let i = cut - 1;
    while (i >= 0 && lines[i].trim() === "") i--;
    if (i >= 0 && /:\s*$/.test(lines[i])) {
      if (WROTE.test(squash(lines[i]))) cut = i;
      else if (i > 0 && WROTE.test(squash(`${lines[i - 1]} ${lines[i]}`))) cut = i - 1;
    }
    // Answers written between the quoted lines: leave the email alone.
    if (!DASHES.test(lines[cut].trim()) && lines.slice(cut + 1).some((l) => l.trim() !== "" && !l.startsWith(">") && !WROTE.test(squash(l)) && !/\bwrote:\s*$/.test(l))) return null;
  }
  const kept = lines.slice(0, cut).join("\n").replace(/\s+$/, "");
  if (!kept.trim() || FORWARD_MARK.test(kept)) return null;
  return kept;
}
