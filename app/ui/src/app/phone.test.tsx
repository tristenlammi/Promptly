import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setAway, setPlace } from "@/lib/away";
import { setupMockEngine } from "@/test/mockEngine";
import { App } from "./App";

const LONG = { timeout: 10_000 };
let env: Awaited<ReturnType<typeof setupMockEngine>>;
const wide = window.innerWidth;

beforeEach(async () => {
  window.innerWidth = 390;
  env = await setupMockEngine();
});
afterEach(() => {
  env.stop();
  setAway(false);
  setPlace(false, null);
  window.innerWidth = wide;
  window.location.hash = "";
});

const bar = () => screen.queryByRole("navigation", { name: "Dock" });

describe("the bar of a phone", () => {
  it("has the start page, the box and everything else, and leads to a project", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("region", { name: "Needs you" }, LONG);
    expect(within(bar()!).getByRole("link", { name: "Start" })).toHaveAttribute("aria-current", "page");
    expect(document.documentElement.style.getPropertyValue("--dock-room")).toBe("82px");
    await user.click(within(bar()!).getByRole("button", { name: "Ask or find" }));
    expect(await screen.findByRole("dialog", { name: "Command palette" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.click(within(bar()!).getByRole("button", { name: /^Everything else, 3 waiting/ }));
    const all = await screen.findByRole("dialog", { name: "Everything else" });
    for (const name of ["New chat", "Add project", "Plugins", "Settings"]) expect(within(all).getByRole("button", { name })).toBeInTheDocument();
    await user.click(within(all).getByRole("button", { name: /^billing-service/ }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/t\//), LONG);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Everything else" })).not.toBeInTheDocument());
  }, 30_000);

  it("makes room for a chat's message box, with the way back at the top", async () => {
    window.location.hash = "#/t/t-showcase";
    const user = userEvent.setup();
    render(<App />);
    expect(await screen.findByRole("textbox", { name: "Message" }, LONG)).toBeInTheDocument();
    expect(bar()).toBeNull();
    expect(document.documentElement.style.getPropertyValue("--dock-room")).toBe("");
    await user.click(screen.getByRole("button", { name: "Back to Start" }));
    expect(await screen.findByRole("region", { name: "Needs you" }, LONG)).toBeInTheDocument();
    expect(bar()).not.toBeNull();
  }, 30_000);

  it("is not there on another device, where the page around this one has it", async () => {
    setAway(true);
    setPlace(true, "Desk");
    window.location.hash = "#/t/t-showcase";
    render(<App />);
    expect(await screen.findByRole("button", { name: "Back to your projects" }, LONG)).toBeInTheDocument();
    act(() => void (window.location.hash = "#/settings/general"));
    expect(bar()).toBeNull();
  }, 30_000);

  it("keeps the parts of the settings behind the name of the open one", async () => {
    window.location.hash = "#/settings/general";
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "App, General" }, LONG));
    await user.click(await screen.findByRole("menuitem", { name: "Privacy" }));
    expect(window.location.hash).toBe("#/settings/privacy");
    expect(bar()).not.toBeNull();
  }, 30_000);
});
