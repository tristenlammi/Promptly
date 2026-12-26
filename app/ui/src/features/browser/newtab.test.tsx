import { act, fireEvent, render as plain, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toast, Toaster, TooltipProvider } from "@/components/ui";
import type { PpWebArgs, PpWebState, PpWebTab } from "@/lib/shell";
import { NewTab } from "./NewTab";
import { setLook, tidyUp, untidy, useWebStore } from "./store";

const w = window as unknown as { __PP_SHELL__?: unknown; __PP_PRIVATE__?: boolean };
const web = vi.fn(async (_op: string, _args?: PpWebArgs): Promise<unknown> => null);
const tab = (id: number, url = "", more: Partial<PpWebTab> = {}) => ({ id, url, title: "", pinned: false, group: null, ...more }) as PpWebTab;
const be = (more: Partial<PpWebState>) => act(() => useWebStore.setState({ state: { tabs: [tab(1)], active: 1, splits: [], groups: [], server: "https://home.example", ...more } as unknown as PpWebState }));
const render = (el: React.ReactElement) =>
  plain(el, {
    wrapper: ({ children }) => (
      <TooltipProvider>
        {children}
        <Toaster />
      </TooltipProvider>
    ),
  });
const asked = (op: string) => web.mock.calls.filter((c) => c[0] === op).map((c) => c[1]);

beforeEach(() => {
  web.mockReset().mockResolvedValue(null);
  w.__PP_SHELL__ = { web };
  useWebStore.setState({ marks: [{ id: "a", url: "https://films.example/", title: "Films" }] });
  setLook({ today: true, sites: "marks" });
  be({});
});
afterEach(() => {
  delete w.__PP_SHELL__;
  delete w.__PP_PRIVATE__;
  vi.restoreAllMocks();
  useWebStore.setState({ state: null, marks: [] });
});

it("has a place for Today, once it is there", async () => {
  const { container } = render(<NewTab id={1} narrow={false} />);
  await waitFor(() => expect(asked("start").length).toBeGreaterThan(0));
  expect(container.querySelector("[data-start]")).toBeNull();
  be({ start: "there" });
  await waitFor(() => expect(container.querySelector("[data-start]")).not.toBeNull());
});

it("has no Today in a private window, beside another one, without a server, or when it is turned off", () => {
  const none = (el: React.ReactElement) => {
    const { container, unmount } = render(el);
    expect(container.querySelector(".under")).toBeNull();
    unmount();
  };
  be({ start: "there" });
  none(<NewTab id={1} narrow={false} first={false} />);
  w.__PP_PRIVATE__ = true;
  none(<NewTab id={1} narrow={false} />);
  delete w.__PP_PRIVATE__;
  act(() => setLook({ today: false }));
  none(<NewTab id={1} narrow={false} />);
  act(() => setLook({ today: true }));
  be({ server: null });
  none(<NewTab id={1} narrow={false} />);
});

it("shows the sites that were chosen", async () => {
  web.mockImplementation(async (op) => (op === "history" ? { typed: null, starts: [], pages: [{ page: 1, url: "https://often.example/", title: "Often", score: 1 }] } : null));
  render(<NewTab id={1} narrow={false} />);
  expect(screen.getByRole("button", { name: /Films/ })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "What the start page shows" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "The ones you use most" }));
  expect(await screen.findByRole("button", { name: /Often/ })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Films/ })).toBeNull();
  act(() => setLook({ sites: "none" }));
  expect(screen.queryByRole("button", { name: /Often/ })).toBeNull();
});

it("offers the tab that has a bookmark open already", async () => {
  be({ tabs: [tab(1), tab(2, "https://films.example")] });
  render(<NewTab id={1} narrow={false} />);
  fireEvent.click(screen.getByRole("button", { name: /Films/ }));
  await waitFor(() => expect(asked("go")).toEqual([{ id: 1, text: "https://films.example/" }]));
  fireEvent.click(await screen.findByRole("button", { name: "Switch to it" }));
  expect(asked("select")).toEqual([{ id: 2 }]);
  // The new tab it was opened in is not needed any more.
  await waitFor(() => expect(asked("close")).toEqual([{ id: 1 }]));
});

it("knows when there is something to tidy", () => {
  const six = [1, 2, 3, 4, 5, 6].map((n) => tab(n, `https://s${n}.example/`));
  const s = (tabs: PpWebTab[]) => untidy({ tabs, splits: [], active: 1 } as unknown as PpWebState);
  expect(s(six)).toBe(false);
  expect(s([...six, tab(7, "https://www.s1.example/b")])).toBe(true);
  expect(s([...six.slice(0, 4), tab(7, "https://s1.example/b")])).toBe(false);
  // What is open twice counts also when the other one is pinned.
  expect(s([...six, tab(8, "https://s3.example/", { pinned: true })])).toBe(true);
});

it("says what tidying did, and takes it back", async () => {
  const said = vi.spyOn(toast, "success").mockImplementation(() => "");
  web.mockImplementation(async (op) => (op === "tidy" ? { closed: 3, groups: 1 } : null));
  await tidyUp();
  expect(said.mock.calls[0]![0]).toBe("Closed 3 you didn't need and put the others in a group");
  (said.mock.calls[0]![1] as { action: { onClick: () => void } }).action.onClick();
  expect(asked("untidy")).toHaveLength(1);
});
