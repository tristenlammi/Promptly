import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { leaveAppSettings, openAppSettings, usePromptlyStore } from "@/features/promptly/store";
import type { PpSites, PpWebArgs } from "@/lib/shell";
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
  return web;
}

const show = () => render(<TooltipProvider><SettingsPage section="browser" /></TooltipProvider>);
const chosen = (group: string) => screen.getByRole("radiogroup", { name: group }).querySelector('[aria-checked="true"]')?.textContent;

afterEach(() => {
  delete w.__PP_SHELL__;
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
  show();
  expect(screen.queryByRole("link", { name: "Browser" })).toBeNull();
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
