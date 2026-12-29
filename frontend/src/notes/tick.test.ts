// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { describe, expect, it } from "vitest";

import { TickBlock } from "./components/tickNode";

const editor = (text: string, checked = false) =>
  new Editor({ element: document.createElement("div"), extensions: [StarterKit, TickBlock], content: { type: "doc", content: [{ type: "tick", attrs: { id: "x", checked }, content: text ? [{ type: "text", text }] : [] }] } });
// (The editor keeps an empty line of words at the end.)
const lines = (e: Editor) => e.getJSON().content?.slice(0, 2).map((b) => `${b.type}${b.attrs?.checked ? "+" : ""}:${b.content?.map((t) => ("text" in t ? t.text : "")).join("") ?? ""}`);

describe("a line to tick, typed", () => {
  it("Enter at its end makes the next one, not ticked", () => {
    const e = editor("Haircut", true);
    e.commands.setTextSelection(8);
    e.commands.keyboardShortcut("Enter");
    e.commands.insertContent("Shoes");
    expect(lines(e)).toEqual(["tick+:Haircut", "tick:Shoes"]);
  });
  it("Enter in the middle splits it", () => {
    const e = editor("Haircut");
    e.commands.setTextSelection(5);
    e.commands.keyboardShortcut("Enter");
    expect(lines(e)).toEqual(["tick:Hair", "tick:cut"]);
  });
  it("Enter or Backspace on an empty one makes it words again", () => {
    for (const key of ["Enter", "Backspace"]) {
      const e = editor("");
      e.commands.setTextSelection(1);
      e.commands.keyboardShortcut(key);
      expect(lines(e)?.[0]).toBe("paragraph:");
    }
  });
});
