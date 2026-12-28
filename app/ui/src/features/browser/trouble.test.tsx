import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PpTrouble, PpWebTab } from "@/lib/shell";
import { safety } from "./Site";
import { told, Trouble } from "./Trouble";

const web = vi.fn();
const tab = (t: Partial<PpWebTab> = {}) => ({ id: 4, url: "https://example.org/", title: "", loading: false, back: false, forward: false, ...t }) as PpWebTab;
const online = (yes: boolean) => vi.spyOn(navigator, "onLine", "get").mockReturnValue(yes);

beforeEach(() => {
  web.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(window, "__PP_SHELL__", { configurable: true, value: { web } });
  online(true);
});
afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, "__PP_SHELL__");
});

const show = (t: PpTrouble, at?: Partial<PpWebTab>) => render(<Trouble tab={tab(at)} trouble={t} />);

it("says it is offline and loads the page by itself afterwards", () => {
  online(false);
  show({ kind: "name", url: "https://example.org/" });
  expect(screen.getByRole("heading", { name: "You're offline" })).toBeInTheDocument();
  expect(web).not.toHaveBeenCalled();
  online(true);
  act(() => void window.dispatchEvent(new Event("online")));
  expect(web).toHaveBeenCalledWith("reload", { id: 4 });
});

it("asks twice before a stranger's site is opened without its certificate", () => {
  show({ kind: "unsafe", why: "expired", url: "https://example.org/" }, { back: true });
  expect(screen.getByRole("button", { name: "Go back" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Open it anyway" }));
  expect(web).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Open example.org" }));
  expect(web).toHaveBeenCalledWith("trust", { id: 4, on: true });
});

it("opens a machine at home at once, and one with a stolen certificate never", () => {
  const { unmount } = show({ kind: "unsafe", why: "invalid", url: "https://192.168.1.4:8443/" });
  fireEvent.click(screen.getByRole("button", { name: "Open it, it's mine" }));
  expect(web).toHaveBeenCalledWith("trust", { id: 4, on: true });
  unmount();
  show({ kind: "unsafe", why: "revoked", url: "https://example.org/" });
  expect(screen.queryByRole("button", { name: /anyway/ })).toBeNull();
});

it("speaks of the machine when the address is one at home", () => {
  expect(told({ kind: "refused", url: "http://nas:81/" }, false).text).toMatch(/machine may be off/);
  expect(told({ kind: "refused", url: "https://example.org/" }, true).text).toMatch(/site may be down/);
});

it("closes the lock only when the page is private on the way", () => {
  expect(safety(tab())).toBe("closed");
  expect(safety(tab({ url: "http://example.org/" }))).toBe("open");
  expect(safety(tab({ exposed: true }))).toBe("exposed");
  expect(safety(tab({ trouble: { kind: "unsafe", url: "https://example.org/" } }))).toBe("exposed");
});

it("says that a tab opened for a download has no page, and closes it", () => {
  show({ kind: "saved", url: "https://example.org/a.zip" });
  expect(screen.getByRole("heading").textContent).toBe("This is a download");
  expect(screen.queryByText("Try again")).toBeNull();
  fireEvent.click(screen.getByText("Close this tab"));
  expect(web).toHaveBeenCalledWith("close", { id: 4 });
});
