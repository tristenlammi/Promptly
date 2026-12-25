import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import type { PpImported, PpWebArgs, PpWebState } from "@/lib/shell";
import { ImportDialog } from "./Import";
import { leftOut, openImport, summary, useImport } from "./importing";
import { ImportOffer } from "./ImportOffer";
import { useWebStore } from "./store";

const w = window as unknown as { __PP_SHELL__?: unknown };
const RESULT: PpImported = {
  from: "Chrome (Robin)",
  bookmarks: { added: 312, skipped: { already: 1, scripts: 2, other: 0, long: 0 }, failed: 0, in_vault: true },
  history: { pages: 4810, visits: 12000, older: false },
  problems: [],
  stopped: false,
};
const calls = () => web.mock.calls.filter(([op]) => op === "import").map(([, a]) => a!.call);
let web: ReturnType<typeof vi.fn<(op: string, a?: PpWebArgs) => Promise<unknown>>>;

const state = (s: Partial<PpWebState>) => ({ showing: true, extension: true, unlocked: true, panel: null, tabs: [], ...s }) as PpWebState;
function Shown() {
  const s = useWebStore((x) => x.state);
  return <TooltipProvider>{s ? <ImportDialog state={s} /> : null}<ImportOffer /></TooltipProvider>;
}
const put = (s: Partial<PpWebState>) => act(async () => void useWebStore.setState({ state: state(s) }));
const press = async (name: string) => act(async () => void fireEvent.click(await screen.findByRole("button", { name })));

beforeEach(() => {
  web = vi.fn(async (op: string, a?: PpWebArgs) => {
    if (op === "bookmarks") return [];
    if (op !== "import") return null;
    const call = a!.call as { do: string };
    if (call.do === "find") return [{ id: "chrome/Default", browser: "Chrome", profile: "Robin" }, { id: "firefox/x", browser: "Firefox", profile: null }];
    if (call.do === "undo") return { gone: 320, left: 0 };
    return RESULT;
  });
  w.__PP_SHELL__ = { web };
});
afterEach(() => {
  delete w.__PP_SHELL__;
  useWebStore.setState({ state: null });
  useImport.setState({ open: false, stage: "choose", waiting: false, undoing: false });
});

it("reads nothing before Import is pressed, says what came, and undoes it", async () => {
  await put({});
  render(<Shown />);
  await act(async () => openImport());
  fireEvent.keyDown(await screen.findByRole("radiogroup", { name: /Nothing is read/ }), { key: "ArrowDown" });
  expect(calls()).toEqual([{ do: "find" }]);
  await press("Import");
  expect(calls()[1]).toEqual({ do: "start", from: "firefox/x", bookmarks: true, history: true, place: "folder" });
  expect(await screen.findByText("4,810 pages of history")).toBeTruthy();
  expect(screen.getByText(/2 bookmarks are small programs/)).toBeTruthy();
  await press("Undo the bookmarks");
  expect(calls()[2]).toEqual({ do: "undo" });
  await waitFor(() => expect(screen.getByRole("heading", { name: "The bookmarks are gone again" })).toBeTruthy());
  expect(screen.queryByRole("button", { name: "Undo the bookmarks" })).toBeNull();
});

it("asks for the vault first, and goes on by itself once it is open", async () => {
  await put({ unlocked: false });
  render(<Shown />);
  await act(async () => openImport());
  await press("Import");
  await press("Open the vault");
  expect(calls()).toHaveLength(1);
  expect(screen.queryByRole("dialog")).toBeNull();
  // Closed again without unlocking: the question is back.
  await put({ unlocked: false, panel: "vault" });
  await put({ unlocked: false });
  await press("Open the vault");
  await put({ unlocked: false, panel: "vault" });
  await put({ unlocked: true, panel: "vault" });
  await screen.findByText("4,810 pages of history");
  expect(calls().filter((c) => (c as { do: string }).do === "start")).toHaveLength(1);
});

it("history alone needs no vault", async () => {
  await put({ unlocked: false });
  render(<Shown />);
  await act(async () => openImport());
  fireEvent.click(await screen.findByRole("checkbox", { name: /Bookmarks/ }));
  await press("Import");
  expect(calls()[1]).toMatchObject({ do: "start", bookmarks: false, history: true });
});

it("the offer on the start page goes for good with one click", async () => {
  await put({});
  // It went after the imports above.
  const { useOffer } = await import("./importing");
  useOffer.setState({ gone: false });
  localStorage.removeItem("pp.browser.import-offer");
  render(<Shown />);
  await press("Don't show this again");
  expect(screen.queryByRole("button", { name: /Bring your bookmarks/ })).toBeNull();
  expect(localStorage.getItem("pp.browser.import-offer")).toBe("gone");
});

it("counts in words", () => {
  expect(summary(RESULT)).toBe("312 bookmarks and 4,810 pages of history");
  expect(summary({ ...RESULT, bookmarks: null, history: null })).toBe("Nothing new to bring over");
  expect(leftOut(RESULT)[0]).toBe("1 bookmark was here already.");
});
