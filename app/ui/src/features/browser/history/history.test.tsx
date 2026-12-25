import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { HistorySettings } from "@/features/settings/browser/History";
import type { PpHistoryCall, PpWebArgs, PpWebState } from "@/lib/shell";
import type { Line } from "./api";
import { ClearData } from "./ClearData";
import { byDay } from "./days";
import { HistoryPage } from "./HistoryPage";
import { useHistory } from "./open";

const w = window as unknown as { __PP_SHELL__?: unknown };
const at = (day: number, hour: number) => new Date(2026, 4, day, hour).getTime();
const line = (page: number, when: number, url: string, title = ""): Line => ({ page, at: when, url, title });

describe("the days", () => {
  it("have each page once, with how often, and go by this computer's clock", () => {
    const days = byDay([line(1, at(5, 9), "https://a.example/"), line(2, at(5, 8), "https://b.example/"), line(1, at(5, 0), "https://a.example/"), line(1, at(4, 23), "https://a.example/")], at(5, 12));
    expect(days.map((d) => d.visits.map((v) => [v.page, v.times]))).toEqual([[[1, 2], [2, 1]], [[1, 1]]]);
    expect(days[0]!.name).toMatch(/^Today, /);
    expect(days[1]!.name).toMatch(/^Yesterday, /);
    expect(days[1]!.visits[0]!.span).toEqual({ page: 1, from: at(4, 0), to: at(5, 0) });
  });
});

const calls: PpHistoryCall[] = [];
let web: ReturnType<typeof vi.fn>;
beforeEach(() => {
  let keep = "90";
  web = vi.fn(async (op: string, a: PpWebArgs = {}) => {
    if (op !== "history") return null;
    const c = a.call as PpHistoryCall;
    calls.push(c);
    if (c.do === "keep") return { keep: (keep = c.keep ?? keep) };
    if (c.do !== "list") return null;
    const all = [line(1, Date.now(), "https://www.garden.example/plan", "Garden plan"), line(2, Date.now() - 1, "http://192.168.1.10:7878/", "Films"), line(3, Date.now() - 2, "http://192.168.1.10:8989/", "Series")];
    return { more: false, lines: all.filter((l) => (l.url + l.title).toLowerCase().includes(c.text)) };
  });
  w.__PP_SHELL__ = { web };
});
afterEach(() => {
  delete w.__PP_SHELL__;
  calls.length = 0;
  useHistory.setState({ open: false, clearing: false, cleared: 0 });
});

const state = (active: number) => ({ active, panel: null, tabs: [] }) as unknown as PpWebState;
const page = (active = 1) => (
  <TooltipProvider>
    <HistoryPage state={state(active)} />
  </TooltipProvider>
);

describe("the page", () => {
  it("lists and searches, and closes when another tab is chosen", async () => {
    useHistory.setState({ open: true });
    const { rerender } = render(page());
    expect(await screen.findByText("Garden plan")).toBeTruthy();
    await userEvent.click(screen.getByLabelText("Select Garden plan"));
    await userEvent.type(screen.getByLabelText("Search your history"), "7878");
    expect(screen.queryByRole("status")).toBeNull();
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(1));
    rerender(page(2));
    expect(screen.queryByRole("region", { name: "History" })).toBeNull();
  });

  it("removes several, and opens behind with the wheel", async () => {
    useHistory.setState({ open: true });
    render(page());
    await userEvent.click(await screen.findByLabelText("Select Films"));
    await userEvent.click(screen.getByLabelText("Select Garden plan"));
    await userEvent.click(within(screen.getByRole("status")).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(1));
    const c = calls.find((x) => x.do === "remove");
    expect(c?.do === "remove" && c.spans.map((s) => s.page).sort()).toEqual([1, 2]);
    fireEvent(screen.getByText("Series"), new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    expect(web).toHaveBeenCalledWith("new", { text: "http://192.168.1.10:8989/", back: true });
    expect(screen.getByRole("region", { name: "History" })).toBeTruthy();
  });

  it("removes one port of a home server and not the other", async () => {
    useHistory.setState({ open: true });
    render(page());
    fireEvent.click(await screen.findByLabelText("More for Films"));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Remove everything from 192.168.1.10:7878" }));
    await userEvent.click(await screen.findByRole("button", { name: "Remove" }));
    await waitFor(() => expect(screen.queryByText("Films")).toBeNull());
    expect(calls).toContainEqual({ do: "remove-site", site: "192.168.1.10:7878" });
    expect(screen.getByText("Series")).toBeTruthy();
  });
});

describe("clearing", () => {
  it("clears what is ticked since then, and says what that does", async () => {
    render(<ClearData />);
    act(() => useHistory.setState({ clearing: true }));
    expect(screen.getByText("Can sign you out of websites you used in that time.")).toBeTruthy();
    await userEvent.click(screen.getByLabelText(/^Cookies and site data/));
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const c = calls.find((x) => x.do === "clear");
    expect(c).toMatchObject({ history: true, cookies: true, cache: true, downloads: false });
    expect(c?.do === "clear" && Math.round((Date.now() - c.since) / 60_000)).toBe(60);
  });

  it("stays open with what went wrong", async () => {
    web.mockRejectedValue("Open the browser first, then try again.");
    render(<ClearData />);
    act(() => useHistory.setState({ clearing: true }));
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Open the browser first");
  });
});

describe("the setting", () => {
  const choose = async (name: string) => {
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });
    await userEvent.click(await screen.findByRole("option", { name }));
  };
  it("asks before older history goes, and not when more is kept", async () => {
    render(<HistorySettings />);
    await waitFor(() => expect(screen.getByRole("combobox").textContent).toBe("90 days"));
    await choose("A year");
    await waitFor(() => expect(calls).toContainEqual({ do: "keep", keep: "365" }));
    await choose("Don't keep any");
    expect(calls).not.toContainEqual({ do: "keep", keep: "never" });
    await userEvent.click(await screen.findByRole("button", { name: "Remove" }));
    await waitFor(() => expect(calls).toContainEqual({ do: "keep", keep: "never" }));
  });
});
