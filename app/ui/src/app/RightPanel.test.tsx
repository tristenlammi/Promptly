import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { getCommands } from "@/lib/commands";
import { APP_ACTIONS, getActions } from "@/lib/keys";
import { loadThreadDetail, useProvidersStore } from "@/stores";
import { updateSettings } from "@/stores/settings";
import { setupMockEngine } from "@/test/mockEngine";
import { AppCommands } from "./AppCommands";
import { RightPanel } from "./RightPanel";
import { TopBar } from "./TopBar";

let env: Awaited<ReturnType<typeof setupMockEngine>>;

beforeEach(async () => {
  env = await setupMockEngine();
});
afterEach(() => {
  env.stop();
  window.location.hash = "";
});

const THREAD = "t-readme";

async function open() {
  window.location.hash = `#/t/${THREAD}`;
  await loadThreadDetail(THREAD);
  await waitFor(() => expect(useProvidersStore.getState().status).toBe("ready"));
  const user = userEvent.setup();
  render(
    <TooltipProvider>
      <AppCommands />
      <RightPanel />
    </TooltipProvider>,
  );
  return user;
}

const tabs = () => within(screen.getByRole("tablist", { name: "Side panel" })).getAllByRole("tab").map((t) => t.textContent);

describe("the Ask tab", () => {
  it("is what the side chat is called, in the panel, the palette and the shortcuts", async () => {
    const user = await open();
    expect(tabs()).toEqual(["Overview", "Changes", "Files", "Git", "Preview", "Issues", "Jobs", "Ask"]);
    expect(screen.queryByRole("tab", { name: "Side chat" })).not.toBeInTheDocument();
    await waitFor(() => expect(getCommands().find((c) => c.id === "view.side")?.title).toBe("Show Ask"));
    expect(getCommands().some((c) => /side chat/i.test(c.title))).toBe(false);
    expect(getActions().find((a) => a.id === APP_ACTIONS.showSide)?.title).toBe("Show Ask");

    await user.click(screen.getByRole("tab", { name: "Ask" }));
    expect(await screen.findByText("Ask about the project")).toBeInTheDocument();
    expect(screen.getByText("Questions here don't steer the work or reach the orchestrator.")).toBeInTheDocument();
    // Its id is still `side`, so a layout saved before the new name opens it.
    await waitFor(() => expect((env.engine.data.settings.ui as { layout?: { rightTab?: string } }).layout?.rightTab).toBe("side"));
  });

  it("is there beside an orchestrator too", async () => {
    await updateSettings({ team: [{ name: "reader", provider_id: "codex", model: null, effort: null, description: "Reads code.", instructions: "", own_copy: false }] });
    const user = await open();
    await waitFor(() => expect(tabs()).toEqual(["Overview", "Changes", "Files", "Git", "Preview", "Team", "Issues", "Jobs", "Ask"]));
    await waitFor(() => expect(getCommands().some((c) => c.id === "thread.sideChat")).toBe(true));
    await user.click(screen.getByRole("tab", { name: "Ask" }));
    expect(await screen.findByRole("button", { name: "Ask a question" })).toBeInTheDocument();
  });
});

describe("the Issues tab", () => {
  it("is there for a project in view, in the panel, the palette and the shortcuts", async () => {
    const user = await open();
    expect(screen.getByRole("tab", { name: "Issues" })).toBeInTheDocument();
    await waitFor(() => expect(getCommands().find((c) => c.id === "view.issues")?.title).toBe("Show issues"));
    expect(getActions().find((a) => a.id === APP_ACTIONS.showIssues)).toMatchObject({ title: "Show issues", defaultChord: "mod+shift+7" });

    await user.click(screen.getByRole("tab", { name: "Issues" }));
    // Issues are off for this project: the panel says what they are and offers to turn them on.
    expect(await screen.findByRole("button", { name: "Turn on" })).toBeInTheDocument();
    await waitFor(() => expect((env.engine.data.settings.ui as { layout?: { rightTab?: string } }).layout?.rightTab).toBe("issues"));
  });

  it("is not there without a project", async () => {
    window.location.hash = "#/settings/general";
    render(
      <TooltipProvider>
        <RightPanel />
      </TooltipProvider>,
    );
    expect(tabs()).toEqual(["Changes", "Files", "Git", "Preview", "Ask"]);
  });

  it("has a button in the top bar that counts the fixes ready", async () => {
    window.location.hash = "#/t/t-notes-main";
    await loadThreadDetail("t-notes-main");
    const user = userEvent.setup();
    render(
      <TooltipProvider>
        <TopBar />
      </TooltipProvider>,
    );
    const button = await screen.findByRole("button", { name: "Issues, 1 fix ready" });
    expect(button.parentElement!.querySelector("[data-fixes-ready]")).toHaveTextContent("1");
    await user.click(button);
    await waitFor(() => expect((env.engine.data.settings.ui as { layout?: { rightTab?: string; rightOpen?: boolean } }).layout).toMatchObject({ rightTab: "issues", rightOpen: true }));

    // Once it is merged there is nothing to count.
    await env.engine.call("issues.merge", { issue_id: "iss-notes-export" });
    expect(await screen.findByRole("button", { name: "Issues" })).toBeInTheDocument();
    expect(document.querySelector("[data-fixes-ready]")).toBeNull();
  });
});
