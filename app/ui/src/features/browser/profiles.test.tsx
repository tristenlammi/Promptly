import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import type { PpWebArgs, PpWebProfiles, PpWebState } from "@/lib/shell";
import { Profiles } from "@/features/settings/browser/Profiles";
import { useHistory } from "./history/open";
import { useBrowserKeys } from "./keys";
import { NewTab } from "./NewTab";
import { ProfileButton } from "./Profiles";
import { useWebStore } from "./store";

const w = window as unknown as { __PP_SHELL__?: unknown; __PP_PRIVATE__?: boolean };
const two: PpWebProfiles = {
  on: true,
  now: 0,
  most: 12,
  list: [
    { no: 0, name: "Personal", colour: 1, icon: "user", offers: null, saves: null, sound: false },
    { no: 4, name: "Work", colour: 5, icon: "work", offers: null, saves: null, sound: false },
  ],
};
const state = (more: Partial<PpWebState> = {}) => ({ tabs: [], active: null, private: false, profile: { now: 0, list: two.list }, ...more }) as unknown as PpWebState;

function shell(first: PpWebProfiles, vaults: unknown[] = []) {
  let now = first;
  const web = vi.fn(async (op: string, a: PpWebArgs = {}): Promise<unknown> => {
    if (op === "profile-vaults") return vaults;
    if (op === "profile-holds") return { tabs: 3, chats: 1 };
    if (op === "profile-remove") {
      now = { ...now, list: now.list.filter((p) => p.no !== a.id) };
      return { chats: [], left: false };
    }
    if (op === "profiles-on") now = { ...now, on: a.on === true };
    return now;
  });
  w.__PP_SHELL__ = { web };
  return web;
}
const Keys = () => (useBrowserKeys(), null);
const press = (key: string, more: KeyboardEventInit = {}) => fireEvent.keyDown(document.body, { key, ctrlKey: true, ...more });

afterEach(() => {
  delete w.__PP_SHELL__;
  delete w.__PP_PRIVATE__;
  useWebStore.setState({ state: null, profiles: false, marks: [] });
  useHistory.setState({ open: false, clearing: false });
});

it("says nothing of profiles while they are off, and its keys do nothing", () => {
  const web = shell({ ...two, on: false });
  const off = state({ profile: null } as Partial<PpWebState>);
  useWebStore.setState({ state: off });
  const { container } = render(<TooltipProvider><ProfileButton state={off} rail={false} /><Keys /></TooltipProvider>);
  expect(container.textContent).toBe("");
  press("@", { shiftKey: true, code: "Digit2" });
  press("m", { shiftKey: true, code: "KeyM" });
  expect(web).not.toHaveBeenCalled();
  expect(useWebStore.getState().profiles).toBe(false);
});

it("goes to a profile by its place, whatever sign the key has with Shift", () => {
  const web = shell(two);
  useWebStore.setState({ state: state() });
  render(<Keys />);
  press("\"", { shiftKey: true, code: "Digit2" });
  expect(web).toHaveBeenLastCalledWith("profile", { at: 1 });
  web.mockClear();
  press("(", { shiftKey: true, code: "Digit9" });
  expect(web).not.toHaveBeenCalled();
});

it("a private window has no history, no chat and no offer to import", () => {
  const web = shell(two);
  w.__PP_PRIVATE__ = true;
  useWebStore.setState({ state: state({ private: true, profile: null } as Partial<PpWebState>) });
  render(<TooltipProvider><Keys /><NewTab id={1} narrow={false} /></TooltipProvider>);
  press("h");
  press("Delete", { shiftKey: true });
  expect(useHistory.getState()).toMatchObject({ open: false, clearing: false });
  expect(screen.getByText("This window is private")).toBeTruthy();
  expect(screen.queryByText(/from another browser/)).toBeNull();
  press("n", { shiftKey: true });
  expect(web).toHaveBeenCalledWith("private", { kind: "right" });
});

it("shows only the switch until it is on", async () => {
  const web = shell({ ...two, on: false, list: two.list.slice(0, 1) });
  render(<TooltipProvider><Profiles /></TooltipProvider>);
  await waitFor(() => expect(web).toHaveBeenCalled());
  expect(screen.queryByRole("list", { name: "Profiles" })).toBeNull();
  await act(async () => void fireEvent.click(screen.getByRole("switch")));
  expect(web).toHaveBeenCalledWith("profiles-on", { on: true });
  expect(await screen.findByRole("list", { name: "Profiles" })).toBeTruthy();
});

it("says what goes with a profile before it is deleted, and never offers that for the first", async () => {
  const web = shell(two);
  render(<TooltipProvider><Profiles /></TooltipProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "Delete Work" }));
  expect(screen.queryByRole("button", { name: "Delete Personal" })).toBeNull();
  const dialog = await screen.findByRole("alertdialog").catch(() => screen.getByRole("dialog"));
  expect(dialog.textContent).toContain("3 open tabs");
  expect(dialog.textContent).toContain("your passwords");
  expect(web).not.toHaveBeenCalledWith("profile-remove", expect.anything());
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Delete the profile" })));
  expect(web).toHaveBeenCalledWith("profile-remove", { id: 4 });
});

it("lets a profile offer some vaults, and all again is all", async () => {
  const web = shell({ ...two, list: [two.list[0]!, { ...two.list[1]!, offers: ["a"] }] }, [
    { id: "a", name: "Own", mine: true, own: true, writes: true },
    { id: "b", name: "Family", mine: false, writes: true },
  ]);
  render(<TooltipProvider><Profiles /></TooltipProvider>);
  const boxes = await screen.findByRole("group", { name: "Passwords offered in Work" });
  const family = [...boxes.querySelectorAll<HTMLElement>('[role="checkbox"], input[type="checkbox"]')][1]!;
  await act(async () => void fireEvent.click(family));
  expect(web).toHaveBeenCalledWith("profile-set", { id: 4, call: { offers: null } });
});

it("shows on its button that tabs came to the first one while another is shown", () => {
  const at = (now: number) => state({ profile: { now, list: two.list, came: 2 } });
  const { rerender } = render(<TooltipProvider><ProfileButton state={at(4)} rail={false} /></TooltipProvider>);
  expect(screen.getByRole("button", { name: "Profile: Work. Change it. Personal has 2 new tabs from another device" })).toBeTruthy();
  rerender(<TooltipProvider><ProfileButton state={at(0)} rail={false} /></TooltipProvider>);
  expect(screen.getByRole("button", { name: "Profile: Personal. Change it" })).toBeTruthy();
});
