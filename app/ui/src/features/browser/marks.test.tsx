import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import type { PpWebArgs } from "@/lib/shell";
import { openFolder, useFolders } from "./markdrag";
import { Folders, Marks } from "./Marks";
import { useWebStore } from "./store";

const w = window as unknown as { __PP_SHELL__?: unknown };
const web = vi.fn(async (_op: string, _args?: PpWebArgs): Promise<unknown> => null);

beforeEach(() => {
  web.mockClear();
  w.__PP_SHELL__ = { web };
  const page = (n: number) => ({ id: `b${n}`, title: `Page ${n}`, url: `https://example.org/${n}` });
  act(() => {
    useWebStore.setState({ marks: [{ id: "bar", title: "Bar", children: [{ id: "f", title: "Coding", children: [page(1), page(2)] }] }] });
    openFolder("f");
  });
  render(
    <TooltipProvider>
      <Marks />
      <Folders />
    </TooltipProvider>,
  );
});

afterEach(() => {
  delete w.__PP_SHELL__;
  act(() => useWebStore.setState({ marks: [] }));
});

const row = (n: number) => screen.getByRole("button", { name: `Page ${n}` });

describe("a folder on the bookmarks bar", () => {
  it("stays open while its pages are opened behind", () => {
    fireEvent(row(1), new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    fireEvent.click(row(2), { ctrlKey: true });
    expect(web.mock.calls.filter((c) => c[0] === "new").map((c) => c[1])).toEqual([
      { text: "https://example.org/1", back: true },
      { text: "https://example.org/2", back: true },
    ]);
    expect(useFolders.getState().open).toEqual(["f"]);
  });

  it("closes once a page is opened in front", () => {
    fireEvent.click(row(1));
    expect(useFolders.getState().open).toEqual([]);
  });
});
