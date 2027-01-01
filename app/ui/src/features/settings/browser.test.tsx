import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { leaveAppSettings, openAppSettings, usePromptlyStore } from "@/features/promptly/store";
import { useWebStore } from "@/features/browser/store";
import type { PpSites, PpWebArgs, PpWebState } from "@/lib/shell";
import { SettingsPage } from ".";

const w = window as unknown as { __PP_SHELL__?: unknown };

/** A shell that keeps the answers, as `web/sites.rs` does. */
function shell(first: PpSites) {
  let now = first;
  const web = vi.fn(async (op: string, a: PpWebArgs = {}) => {
    if (op === "sites-ask") now = { ...now, never: [...now.never.filter((k) => k !== a.kind), ...(a.on ? [] : [a.kind!])] };
    if (op === "sites-answer") {
      if (a.text === "nonsense") throw new Error("That is not a site's address, such as example.com.");
      const rest = (now.sites ?? []).filter((s) => !(s.site === a.text && s.kind === a.kind));
      now = { ...now, sites: a.on === undefined ? rest : [...rest, { site: a.text!, kind: a.kind!, allow: a.on }] };
    }
    return now;
  });
  w.__PP_SHELL__ = { web };
  useWebStore.setState({ state: { tabs: [] } as unknown as PpWebState });
  return web;
}

const show = (section = "browser-sites") => render(<TooltipProvider><SettingsPage section={section} /></TooltipProvider>);
const chosen = (group: string) => screen.getByRole("radiogroup", { name: group }).querySelector('[aria-checked="true"]')?.textContent;

afterEach(() => {
  delete w.__PP_SHELL__;
  useWebStore.setState({ state: null });
  usePromptlyStore.setState({ state: null, alone: null });
  location.hash = "";
});

it("says what no site may ask for, and changes it", async () => {
  const web = shell({ never: ["location", "notifications"], sites: [] });
  show();
  await waitFor(() => expect(chosen("Your location")).toBe("Never"));
  expect(chosen("Notifications")).toBe("Never");
  expect(chosen("Camera")).toBe("Can ask");
  await act(async () => void fireEvent.click(screen.getByRole("radiogroup", { name: "Camera" }).querySelectorAll("button")[1]!));
  expect(web).toHaveBeenLastCalledWith("sites-ask", { kind: "camera", on: false });
  await waitFor(() => expect(chosen("Camera")).toBe("Never"));
});

it("allows one site, takes it back, and says when that is no site", async () => {
  const web = shell({ never: ["location"], sites: [] });
  show();
  const box = await screen.findByLabelText("Site to allow");
  fireEvent.change(box, { target: { value: "nonsense" } });
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Allow" })));
  expect((await screen.findByRole("alert")).textContent).toContain("not a site's address");
  fireEvent.change(box, { target: { value: "https://maps.example.org" } });
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Allow" })));
  expect(web).toHaveBeenLastCalledWith("sites-answer", { text: "https://maps.example.org", kind: "location", on: true });
  expect(await screen.findByText("maps.example.org")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Remove maps.example.org, Location" })));
  await waitFor(() => expect(screen.queryByText("maps.example.org")).toBeNull());
});

it("is not there without a browser", () => {
  // A Mac's shell answers too, for the height of the row at the top.
  w.__PP_SHELL__ = { web: vi.fn(async () => null) };
  show();
  expect(screen.queryByRole("region", { name: "Browser" })).toBeNull();
});

it("has a part of the menu for the app, one for the browser and one for Projects", () => {
  shell({ never: [], sites: [] });
  show("browser");
  const names = (area: string) => within(screen.getByRole("region", { name: area })).getAllByRole("link").map((a) => a.textContent);
  expect(names("App")).toEqual(["General", "Appearance", "Providers", "Privacy", "About"]);
  expect(names("Browser")).toEqual(["General", "Appearance", "Ads and trackers", "Site permissions", "History", "Profiles and devices"]);
  expect(names("Projects")).toContain("Team");
  // Only the one you are on, though others have the same name.
  expect(document.querySelectorAll('nav [aria-current="page"]')).toHaveLength(1);
});

it("changes the layout by its picture", () => {
  shell({ never: [], sites: [] });
  show("browser-look");
  fireEvent.click(screen.getByRole("radio", { name: "Full height" }));
  expect(useWebStore.getState().look.layout).toBe("tall");
  expect(screen.getByRole("radio", { name: "Full height" })).toHaveAttribute("aria-checked", "true");
  fireEvent.click(screen.getByRole("radio", { name: "One row" }));
  expect(useWebStore.getState().look.layout).toBe("row");
});

it("opened from the browser stands by itself, and Projects gets its place back", () => {
  location.hash = "#/t/one";
  openAppSettings("browser");
  expect(location.hash).toBe("#/settings/browser");
  expect(usePromptlyStore.getState().alone).toEqual({ back: "#/t/one" });
  // From one section to another it is still the same visit.
  openAppSettings("about");
  leaveAppSettings();
  expect(location.hash).toBe("#/t/one");
  expect(usePromptlyStore.getState().alone).toBeNull();
});
