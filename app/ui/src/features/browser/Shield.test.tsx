import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import type { PpShield, PpShieldCall, PpWebArgs, PpWebTab } from "@/lib/shell";
import { ShieldButton, told } from "./Shield";
import { ShieldSettings } from "../settings/browser/Shield";

const w = window as unknown as { __PP_SHELL__?: unknown };
const here: PpShield = { host: "example.org", on: true, stage: "ready", level: 2, home: false, windows: [], cookies: false };
const tab = { id: 7, url: "https://example.org/", title: "", loading: false } as PpWebTab;

/** A shell that keeps the choices, as `web/shield` does. */
function shell(page = { count: 0, from: [] as string[] }) {
  let now = { on: true, stage: "ready", version: "1.2", sites: { "example.net": 0 } as Record<string, number>, home: ["nas"], windows: [] as string[], lists: ["easylist"] };
  const calls: PpShieldCall[] = [];
  const web = vi.fn(async (op: string, a: PpWebArgs = {}) => {
    const c = a.call as PpShieldCall;
    if (op !== "shield") return null;
    calls.push(c);
    if (c.do === "page") return page;
    if (c.do === "all") now = { ...now, on: c.on };
    if (c.do === "list") now = { ...now, lists: [...now.lists.filter((l) => !c.ids.includes(l)), ...(c.on ? c.ids : [])] };
    if (c.do === "site") {
      if (c.site === "nonsense") throw new Error("That is not a site's address, such as example.com.");
      const { [c.site]: _, ...rest } = now.sites;
      now = { ...now, sites: c.level === 2 ? rest : { ...rest, [c.site]: c.level } };
    }
    return now;
  });
  w.__PP_SHELL__ = { web };
  return { web, calls };
}

const show = (state: PpShield) => render(<TooltipProvider><ShieldButton tab={tab} state={state} /></TooltipProvider>);
const open = () => act(async () => void fireEvent.click(screen.getByRole("button")));

afterEach(() => void delete w.__PP_SHELL__);

it("says in words how it stands", () => {
  expect(told(here)).toBe("Ads and trackers are blocked");
  expect(told({ ...here, level: 0 })).toBe("Ads and trackers are not blocked here");
  expect(told({ ...here, level: 0, home: true })).toBe("Not used on your home network");
  expect(told({ ...here, stage: "starting" })).toContain("Getting ready");
  expect(told({ ...here, stage: "failed" })).toContain("did not start");
  expect(told({ ...here, on: false })).toBe("Ads and trackers are not blocked");
});

it("says in a private window that ads are not blocked there, and offers only the windows", async () => {
  const { web } = shell();
  const state: PpShield = { ...here, on: false, private: true, windows: ["https://pop.example/"] };
  expect(told(state)).toBe("Ads and trackers are not blocked in a private window");
  show(state);
  await open();
  expect(screen.queryByRole("switch")).toBeNull();
  expect(screen.queryByRole("button", { name: "Settings" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Turn it on" })).toBeNull();
  expect(web).not.toHaveBeenCalledWith("shield", expect.objectContaining({ call: { do: "page" } }));
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Allow on this site in this window" })));
  expect(web).toHaveBeenCalledWith("shield", { call: { do: "windows", site: "example.org", on: true }, id: 7 });
});

it("turns it off for the site in front, and loads the page again", async () => {
  const { web } = shell();
  show(here);
  await open();
  await act(async () => void fireEvent.click(screen.getByRole("switch", { name: "Block ads and trackers on this site" })));
  expect(web).toHaveBeenCalledWith("shield", { call: { do: "site", site: "example.org", level: 0, reload: true }, id: 7 });
});

it("gives a number only when there is one", async () => {
  shell();
  const none = show(here);
  await open();
  expect(screen.queryByText(/stopped on this page/)).toBeNull();
  none.unmount();
  shell({ count: 3, from: ["ads.example.net"] });
  show(here);
  await open();
  await act(async () => void fireEvent.click(await screen.findByRole("button", { name: /At least 3 stopped on this page/ })));
  expect(screen.getByText("ads.example.net")).toBeTruthy();
});

it("offers the windows it stopped, and to allow them", async () => {
  const { calls } = shell();
  show({ ...here, windows: ["https://www.example.net/a"] });
  expect(screen.getByRole("button").getAttribute("aria-label")).toContain("A window was stopped");
  await open();
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Always allow on this site" })));
  expect(calls).toContainEqual({ do: "windows", site: "example.org", on: true });
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Open https://www.example.net/a" })));
  expect(calls).toContainEqual({ do: "window", at: 0 });
});

it("keeps what is chosen in the settings, and says when that is no site", async () => {
  const { calls } = shell();
  render(<TooltipProvider><ShieldSettings /></TooltipProvider>);
  const cookies = await screen.findByRole("switch", { name: "Cookie notices" });
  expect(cookies.getAttribute("aria-checked")).toBe("false");
  await act(async () => void fireEvent.click(cookies));
  expect(calls).toContainEqual({ do: "list", ids: ["annoyances-cookies"], on: true });
  await waitFor(() => expect(screen.getByRole("switch", { name: "Cookie notices" }).getAttribute("aria-checked")).toBe("true"));

  const box = screen.getByLabelText("Site to turn blocking off for");
  fireEvent.change(box, { target: { value: "nonsense" } });
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Turn off here" })));
  expect(screen.getByRole("alert").textContent).toContain("not a site's address");

  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Remove example.net" })));
  await waitFor(() => expect(screen.queryByText("example.net")).toBeNull());
  await act(async () => void fireEvent.click(screen.getByRole("switch", { name: "Block ads and trackers" })));
  await waitFor(() => expect(screen.getByRole("switch", { name: "Cookie notices" }).hasAttribute("disabled")).toBe(true));
});
