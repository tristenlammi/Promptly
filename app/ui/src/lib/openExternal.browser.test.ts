import { expect, it, vi } from "vitest";
import { openLink } from "./openExternal";
import type { PpWebState } from "./shell";

it("opens a link beside the tabs of the chat it was in, only while the browser shows", () => {
  const web = vi.fn();
  const state = { showing: true, active: 2, tabs: [{ id: 1 }, { id: 2, place: "t1" }] } as unknown as PpWebState;
  expect(openLink({ ...state, showing: false }, "https://a.example", web)).toBe(false);
  expect(openLink(null, "https://a.example", web)).toBe(false);
  expect(web).not.toHaveBeenCalled();
  expect(openLink(state, "https://a.example", web)).toBe(true);
  expect(web).toHaveBeenCalledWith("new", { text: "https://a.example", chat: "t1" });
});
