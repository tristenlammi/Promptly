import { describe, expect, it } from "vitest";
import { OTHER_MODELS_SHOWN, shownModels } from "./Pickers";

const m = (id: string, is_default = false) => ({ id, is_default });

describe("another agent's models in the picker", () => {
  it("lists a short list whole", () => {
    const few = [m("a"), m("b", true), m("c"), m("d")];
    expect(shownModels(few, false)).toEqual(few);
  });
  it("lists the default first and the next few of a long one, and all of them when asked", () => {
    const many = [m("a"), m("b"), m("c", true), m("d"), m("e"), m("f")];
    expect(shownModels(many, false).map((x) => x.id)).toEqual(["c", "a", "b"]);
    expect(shownModels(many, false)).toHaveLength(OTHER_MODELS_SHOWN);
    expect(shownModels(many, true)).toEqual(many);
  });
});
