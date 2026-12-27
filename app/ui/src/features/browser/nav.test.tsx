import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PpWebArgs, PpWebTab } from "@/lib/shell";
import { Nav } from "./TopBar";

const w = window as unknown as { __PP_SHELL__?: unknown };
const web = vi.fn(async (_op: string, _args?: PpWebArgs): Promise<unknown> => null);
beforeEach(() => {
  web.mockClear();
  w.__PP_SHELL__ = { web };
  render(<Nav tab={{ id: 3, url: "https://example.org/2", title: "Two", back: true, forward: true, loading: false } as PpWebTab} />);
});
afterEach(() => void delete w.__PP_SHELL__);

describe("Back, Forward and Load again", () => {
  for (const [name, op] of [["Back", "back"], ["Forward", "forward"], ["Load again", "reload"]] as const) {
    it(`${name}: here with a click, in a tab behind with the middle button or Ctrl`, () => {
      const it = screen.getByRole("button", { name });
      fireEvent.click(it);
      fireEvent(it, new MouseEvent("auxclick", { bubbles: true, button: 1 }));
      fireEvent(it, new MouseEvent("auxclick", { bubbles: true, button: 2 }));
      fireEvent.click(it, { ctrlKey: true });
      expect(web.mock.calls.filter((c) => c[0] === op).map((c) => c[1])).toEqual([undefined, { back: true }, { back: true }]);
    });
  }
});
