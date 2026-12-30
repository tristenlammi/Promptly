// For the scripts the desktop app runs in web pages. jsdom has no layout: here what is shown is what
// is not hidden, a block has lines of its own, and `width`, `height` and `data-top` say where
// something lies.
import { vi } from "vitest";

const BLOCK = /^(p|div|section|form|h\d|li|ul|ol|dl|dt|dd|header|footer|main|label|fieldset|legend|article|body|br|tr|table)$/;
function innerText(e: Element): string {
  let out = "";
  for (const n of e.childNodes) {
    if (n.nodeType === 3) out += n.textContent;
    else if (n instanceof HTMLElement && !["SCRIPT", "STYLE", "OPTION"].includes(n.tagName) && getComputedStyle(n).display !== "none") out += BLOCK.test(n.localName) ? `\n${innerText(n)}\n` : innerText(n);
  }
  return out;
}

const real = { PointerEvent, MouseEvent, KeyboardEvent, InputEvent, Event };
/** Undone by `vi.unstubAllGlobals()`, as far as anybody notices. */
export function layout() {
  Object.defineProperty(HTMLElement.prototype, "innerText", { configurable: true, get: function (this: HTMLElement) { return innerText(this); } });
  const shown = (e: Element) => {
    for (let x: Element | null = e; x; x = x.parentElement) if (getComputedStyle(x).display === "none" || getComputedStyle(x).visibility === "hidden") return false;
    return true;
  };
  Element.prototype.getBoundingClientRect = function () {
    const [w, h] = [Number(this.getAttribute("width")) || 100, Number(this.getAttribute("height")) || 20];
    return new DOMRect(0, Number(this.getAttribute("data-top")) || 0, w, h);
  };
  Element.prototype.getClientRects = function () { return (shown(this) ? [1] : []) as unknown as DOMRectList; };
  Element.prototype.checkVisibility = function () { return shown(this); };
  Element.prototype.scrollIntoView = () => {};
  // Here the page's window is not the one these take.
  for (const name of ["PointerEvent", "MouseEvent", "KeyboardEvent", "InputEvent", "Event"] as const) {
    const Real = real[name] as unknown as new (type: string, init: object) => Event;
    vi.stubGlobal(name, function (type: string, init: object) { return new Real(type, { ...init, view: null }); });
  }
}
