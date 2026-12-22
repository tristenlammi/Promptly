import { describe, expect, it } from "vitest";
import { pickedLabel, pickedText, readPicked } from "./elements";
import { buildParts } from "./parts";

const raw = {
  page: "/cart",
  title: "Shop",
  selector: "ul.cart > li:nth-of-type(2) > button.remove",
  tag: "BUTTON",
  text: "Remove",
  html: '<button class="remove">Remove</button>',
  attributes: { "aria-label": "Remove socks" },
  styles: { color: "rgb(255, 0, 0)", "font-size": "14px" },
  rect: { x: 312, y: 208, width: 84, height: 32 },
  viewport: { width: 1280, height: 720 },
  component: { name: "CartItem", file: "src/CartItem.jsx", line: 14 },
};

describe("an element picked in the preview", () => {
  it("is read from the page's word, capped and typed", () => {
    const e = readPicked({ ...raw, text: "x".repeat(5000), rect: { x: "1", y: NaN, width: 2.6, height: 3 }, extra: { deep: true } }, "http://localhost:5173")!;
    expect(e.tag).toBe("button");
    expect(e.text).toHaveLength(400);
    expect(e.rect).toEqual({ x: 0, y: 0, width: 3, height: 3 });
    expect(e.url).toBe("http://localhost:5173/cart");
    expect(Object.keys(e)).not.toContain("extra");
    expect(readPicked(null, "http://localhost:5173")).toBeNull();
    expect(readPicked({ ...raw, selector: "" }, "http://localhost:5173")).toBeNull();
    expect(readPicked({ ...raw, page: "//evil.test/x" }, "http://localhost:5173")!.url).toBe("http://localhost:5173//evil.test/x");
    expect(readPicked({ ...raw, component: { name: "", file: "" } }, "http://localhost:5173")!.component).toBeNull();
  });

  it("is named in a few words, and written out for the agent", () => {
    const e = readPicked(raw, "http://localhost:5173")!;
    expect(pickedLabel(e)).toBe('CartItem button "Remove"');
    expect(pickedLabel({ ...e, component: null })).toBe('button.remove "Remove"');
    expect(pickedText(e)).toBe(
      [
        "[Element picked in the preview of the running app: http://localhost:5173/cart]",
        "Selector: ul.cart > li:nth-of-type(2) > button.remove",
        "Component: CartItem",
        "Source: src/CartItem.jsx:14",
        "Text: Remove",
        'Attributes: aria-label="Remove socks"',
        'HTML: <button class="remove">Remove</button>',
        "Size: 84 × 32 at (312, 208) in a 1280 × 720 view",
        "Styles: color: rgb(255, 0, 0); font-size: 14px",
      ].join("\n"),
    );
  });

  it("goes with the message as text of its own, after what the person wrote", () => {
    const e = readPicked(raw, "http://localhost:5173")!;
    const parts = buildParts("make this red", [], [], [e]);
    expect(parts).toEqual([
      { type: "text", text: "make this red" },
      { type: "text", text: pickedText(e) },
    ]);
    expect(buildParts("", [], [], [e])).toHaveLength(1);
  });
});
