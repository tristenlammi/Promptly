// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { plainSums, splitFractions } from "./fractions";
import { Md } from "./Md";

const page = (text: string) => {
  const div = document.createElement("div");
  div.innerHTML = renderToStaticMarkup(<Md text={text} />);
  return div;
};
const drawn = (text: string) => splitFractions(text).filter((n) => n.type === "element").length;

describe("fractions in the teacher's words", () => {
  it("sets them one above the other and still reads 3/4", () => {
    const container = page("You have **1/2** and 1/4, so 3/4.");
    expect(container.querySelectorAll(".sf-fr")).toHaveLength(3);
    expect([...container.querySelectorAll(".sr-only")].map((x) => x.textContent)).toEqual(["1/2", "1/4", "3/4"]);
    expect(container.querySelectorAll('.sf-fr[aria-hidden="true"]')).toHaveLength(3);
  });

  it("sets a plain sum the same way, and leaves real maths to KaTeX", () => {
    expect(plainSums(String.raw`What is $\frac{1}{2} + \frac{1}{4}$?`)).toBe("What is 1/2 + 1/4?");
    expect(plainSums(String.raw`$1\frac{3}{4} - \dfrac12$`)).toBe(String.raw`$1\frac{3}{4} - \dfrac12$`);
    expect(plainSums(String.raw`$1\frac{3}{4} \times 2$`)).toBe("1 3/4 × 2");
    for (const x of ["$5 and $6", String.raw`$\frac{a}{2}$`, "$x + 1$"]) expect(plainSums(x)).toBe(x);
  });

  it("leaves dates, paths, opening hours, code and links alone", () => {
    for (const x of ["12/05/2026", "open 24/7", "and/or", "a/1/2", "50/50", "1/1.5", "3/a"]) expect(drawn(x), x).toBe(0);
    const container = page("`1/2` and [1/2](https://example.org)");
    expect(container.querySelector(".sf-fr")).toBeNull();
  });
});
