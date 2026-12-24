import { describe, expect, it } from "vitest";
import { keepMiddleClick } from "./keys";

function press(html: string, button: number): boolean {
  document.body.innerHTML = html;
  const on = document.querySelector("i")!;
  document.addEventListener("mousedown", keepMiddleClick, { capture: true, once: true });
  const e = new MouseEvent("mousedown", { button, bubbles: true, cancelable: true });
  on.dispatchEvent(e);
  return e.defaultPrevented;
}

describe("the middle button", () => {
  it("stays a click on bookmarks, tabs and shortcuts, also where the list scrolls", () => {
    expect(press('<div class="folder"><button data-mark="1"><i></i></button></div>', 1)).toBe(true);
    expect(press('<div class="folder"><button><i></i></button></div>', 1)).toBe(true);
    expect(press('<div data-tab="3"><button><i></i></button></div>', 1)).toBe(true);
    expect(press('<div class="nt"><div class="qs"><button><i></i></button></div></div>', 1)).toBe(true);
  });

  it("is left alone elsewhere, and so are the other buttons", () => {
    expect(press("<div><button><i></i></button></div>", 1)).toBe(false);
    expect(press('<button data-mark="1"><i></i></button>', 0)).toBe(false);
  });
});
