import { describe, expect, it } from "vitest";
import { keepMiddleClick, wheelSteps } from "./keys";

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

describe("Ctrl and the wheel over the browser's rows", () => {
  const all = (moves: number[], deltaMode = 0) => {
    let [steps, rest] = [0, 0];
    for (const deltaY of moves) {
      const [by, left] = wheelSteps(rest, { deltaY, deltaMode });
      steps += by;
      rest = left;
    }
    return steps;
  };

  it("is a step for each notch, up and down", () => {
    expect(all([-100])).toBe(1);
    expect(all([100, 100])).toBe(-2);
    // Three lines a notch, and a page.
    expect(all([-3], 1)).toBe(1);
    expect(all([1], 2)).toBe(-1);
  });

  it("does not race with a touchpad, and turns round at once", () => {
    expect(all(Array<number>(30).fill(-4))).toBe(1);
    expect(all([-900])).toBe(1);
    expect(all([-90, 50, 50])).toBe(-1);
  });
});
