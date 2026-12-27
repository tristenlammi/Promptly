import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { useWebStore } from "@/features/browser/store";
import { usePromptlyStore } from "@/features/promptly/store";
import { SettingsPage } from "@/features/settings";
import type { PpPromptlyState, PpWebState } from "@/lib/shell";
import { setupMockEngine } from "@/test/mockEngine";
import { navigate } from "./router";
import { ThemeController } from "./ThemeController";

let env: Awaited<ReturnType<typeof setupMockEngine>>;
const css = () => document.getElementById("look")?.textContent ?? "";
const said = (look: PpPromptlyState["look"], showing: boolean) => ({ showing, status: "ready", server: "home.example", signing_in_at: null, unread: 0, projects_on: true, look }) as PpPromptlyState;

beforeEach(async () => {
  env = await setupMockEngine();
});
afterEach(() => {
  env.stop();
  useWebStore.setState((s) => ({ state: null, look: { ...s.look, colours: { name: "promptly" }, mode: "app" } }));
  usePromptlyStore.setState({ state: null });
  localStorage.clear();
  document.getElementById("look")?.remove();
  act(() => navigate({ name: "home" }));
});

it("wears the look of the side that shows", () => {
  useWebStore.setState((s) => ({ look: { ...s.look, colours: { name: "ocean" }, mode: "dark" } }));
  render(<ThemeController />);
  expect(css()).toBe("");
  act(() => useWebStore.setState({ state: { showing: true } as PpWebState }));
  const ocean = css();
  expect(ocean).toContain('html[data-theme="dark"]{--canvas:');
  expect(document.documentElement.dataset.theme).toBe("dark");
  // Promptly's page said what it wears; the row above it follows.
  act(() => {
    useWebStore.setState({ state: { showing: false } as PpWebState });
    usePromptlyStore.setState({ state: said({ dark: false, colours: { name: "rose" } }, true) });
  });
  expect(css()).not.toBe(ocean);
  expect(css()).not.toBe("");
  expect(document.documentElement.dataset.theme).toBe("light");
  // And an odd answer is no colour.
  act(() => usePromptlyStore.setState({ state: said({ dark: true, colours: { name: "own", own: { accent: "red;}*{display:none" } } }, true) }));
  expect(css()).not.toContain("display");
});

it("lets the person pick their own colours for Projects", async () => {
  act(() => navigate({ name: "settings", section: "projects-look" }));
  render(<TooltipProvider><ThemeController /><SettingsPage section="projects-look" /></TooltipProvider>);
  fireEvent.click(await screen.findByRole("radio", { name: "Your own" }));
  fireEvent.change(await screen.findByLabelText("Accent"), { target: { value: "#118855" } });
  await waitFor(() => expect(css()).toContain("#118855"));
  // Another one is tried, and one's own are still there.
  fireEvent.click(screen.getByRole("radio", { name: "Forest" }));
  await waitFor(() => expect(css()).not.toContain("#118855"));
  fireEvent.click(screen.getByRole("radio", { name: "Your own" }));
  await waitFor(() => expect(css()).toContain("#118855"));
});
