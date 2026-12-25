import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Toaster, TooltipProvider } from "@/components/ui";
import { InStep } from "@/features/settings/browser/InStep";
import type { PpDevice, PpSync, PpSyncCall, PpWebArgs, PpWebState, PpWebTab } from "@/lib/shell";
import { devicesMenu, sendEntry, useFollowSync, useSync } from "./devices";
import { Elsewhere, since } from "./Elsewhere";
import { setLook, useWebStore } from "./store";

const w = window as unknown as { __PP_SHELL__?: unknown; __PP_PRIVATE__?: boolean };
const profiles = (now: number) => ({ tabs: [], private: false, profile: { now, list: [{ no: 0, name: "Personal", colour: 1, icon: "user" }, { no: 1, name: "Work", colour: 2, icon: "work" }] } }) as unknown as PpWebState;
const device = (id: string, name: string, more: Partial<PpDevice> = {}): PpDevice => ({ id, name, kind: "computer", ready: true, last_seen_at: null, current: false, ...more });
const plain: PpSync = { ready: true, tabs: false, settings: false, devices: [device("a", "STUDY", { current: true }), device("b", "Phone", { kind: "phone" })], problem: null, waiting: 0 };
const tab = (id: number, url: string) => ({ id, url, title: "" }) as PpWebTab;

function shell(answer: (call: PpSyncCall) => unknown = () => plain) {
  const web = vi.fn(async (op: string, a: PpWebArgs = {}) => (op === "sync" ? answer(a.call as PpSyncCall) : null));
  w.__PP_SHELL__ = { web };
  return web;
}

afterEach(() => {
  delete w.__PP_SHELL__;
  delete w.__PP_PRIVATE__;
  useWebStore.setState({ state: null });
  useSync.setState({ now: null, elsewhere: false });
});

it("offers the other devices, and only for pages of the web", async () => {
  const web = shell(() => ({ sent: 1 }));
  const menu = devicesMenu(plain, { tabs: [tab(4, "https://example.org/")] });
  expect(menu.map((m) => m.label)).toEqual(["Phone", undefined, "Your devices"]);
  menu[0]!.onSelect!();
  await waitFor(() => expect(web).toHaveBeenCalledWith("sync", { call: { do: "send", target: "b", tabs: [4] } }));
  expect(sendEntry(plain, { tabs: [tab(4, "")] })[0]!.disabled).toBe(true);
  expect(sendEntry(plain, { group: 2 })[0]!.items).toHaveLength(3);
  expect(devicesMenu({ ...plain, ready: false }, { group: 2 })[0]!.label).toBe("Open Passwords first");
});

it("sends nothing from a private window", () => {
  w.__PP_PRIVATE__ = true;
  expect(sendEntry(plain, { tabs: [tab(4, "https://example.org/")] })).toEqual([]);
  expect(sendEntry(plain, { group: 2 })).toEqual([]);
});

it("keeps only the first profile in step, and says so in each", async () => {
  const web = shell(() => ({ ...plain, tabs: true }));
  useSync.setState({ now: { ...plain, tabs: true } });
  useWebStore.setState({ state: profiles(1) });
  render(<TooltipProvider><InStep /></TooltipProvider>);
  await act(async () => undefined);
  expect(screen.getByText(/^Only "Personal", your first profile, can be kept in step\./)).toBeTruthy();
  expect(screen.getByRole("switch", { name: "Tabs" }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByRole("switch", { name: "Browser settings" }).hasAttribute("disabled")).toBe(true);
  act(() => useWebStore.setState({ state: profiles(0) }));
  expect(screen.getByText(/Your other profiles stay on this computer\./)).toBeTruthy();
  expect(screen.getByRole("switch", { name: "Tabs" }).hasAttribute("disabled")).toBe(false);
  // With one profile nobody hears of profiles.
  act(() => useWebStore.setState({ state: { ...profiles(0), profile: null } }));
  expect(screen.queryByText(/profile/)).toBeNull();
  expect(web).not.toHaveBeenCalledWith("sync", { call: expect.objectContaining({ do: "set" }) });
});

it("says that a tab came, and follows the look of the other computers without telling it back", async () => {
  const web = shell();
  const Follow = () => (useFollowSync(), (<Toaster />));
  render(<TooltipProvider><Follow /></TooltipProvider>);
  await waitFor(() => expect(useSync.getState().now).toEqual(plain));
  act(() => void window.dispatchEvent(new CustomEvent("pp-shell:web-sent", { detail: { from: "Phone", tabs: 1, id: 9 } })));
  expect(await screen.findByText("A tab from Phone")).toBeTruthy();
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Show" })));
  expect(web).toHaveBeenLastCalledWith("select", { id: 9 });
  // Another profile is shown than the one it came to.
  act(() => void window.dispatchEvent(new CustomEvent("pp-shell:web-sent", { detail: { from: "Phone", tabs: 2, id: 9, place: "Personal" } })));
  expect(await screen.findByText("2 tabs from Phone, in Personal")).toBeTruthy();
  act(() => void window.dispatchEvent(new CustomEvent("pp-shell:web-look", { detail: { side: "left", layout: "nonsense" } })));
  expect(useWebStore.getState().look).toMatchObject({ side: "left", layout: "row" });
  const looks = () => web.mock.calls.filter(([, a]) => (a?.call as PpSyncCall | undefined)?.do === "look").length;
  const had = looks();
  act(() => setLook({ chatWidth: 400 }));
  expect(looks()).toBe(had);
});

it("asks what is to become of the copy before it is turned off", async () => {
  const on = { ...plain, tabs: true };
  const web = shell((c) => (c.do === "set" ? { ...plain, tabs: c.tabs } : on));
  useSync.setState({ now: on });
  render(<TooltipProvider><InStep /></TooltipProvider>);
  await act(async () => void fireEvent.click(screen.getByRole("switch", { name: "Tabs" })));
  expect(web).not.toHaveBeenCalledWith("sync", { call: expect.objectContaining({ do: "set" }) });
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Turn off and remove" })));
  expect(web).toHaveBeenCalledWith("sync", { call: { do: "set", tabs: false, settings: false, forget: true } });
  await waitFor(() => expect(screen.getByRole("switch", { name: "Tabs" }).getAttribute("aria-checked")).toBe("false"));
  // Turning on asks nothing.
  await act(async () => void fireEvent.click(screen.getByRole("switch", { name: "Browser settings" })));
  expect(web).toHaveBeenLastCalledWith("sync", { call: { do: "set", tabs: false, settings: true, forget: false } });
});

it("lists what is open elsewhere, without the pins and groups that are here too", async () => {
  const web = shell(() => [
    { device: "c", name: "Laptop", at: Date.now(), groups: [{ name: "Trip", colour: "1" }], tabs: [
      { url: "https://a.example/", title: "A page" }, { url: "https://b.example/", title: "Pinned", pinned: true }, { url: "https://c.example/", title: "Grouped", group: 0 },
    ] },
  ]);
  useSync.setState({ now: { ...plain, tabs: true }, elsewhere: true });
  render(<TooltipProvider><Elsewhere /></TooltipProvider>);
  const page = await screen.findByText("A page");
  expect(screen.queryByText("Pinned")).toBeNull();
  expect(screen.queryByText("Grouped")).toBeNull();
  await act(async () => void fireEvent.click(page));
  expect(web).toHaveBeenLastCalledWith("new", { text: "https://a.example/", back: false });
  expect(useSync.getState().elsewhere).toBe(false);
});

it("says how long ago in words", () => {
  const now = 1_800_000_000_000;
  expect([since(now - 5_000, now), since(now - 600_000, now), since(now - 86_400_000, now)]).toEqual(["now", "10 minutes ago", "yesterday"]);
});
