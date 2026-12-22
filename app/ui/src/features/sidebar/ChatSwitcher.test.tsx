import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { PROJECT_IDS } from "@/lib/engine/mock";
import { upsertThread, useProjectsStore, useSettingsStore, useThreadsStore } from "@/stores";
import { setupMockEngine } from "@/test/mockEngine";
import { ChatSwitcher } from "./ChatSwitcher";
import { AppDialogs } from "./AppDialogs";
import { closeNewThread } from "./NewThreadDialog";

let env: Awaited<ReturnType<typeof setupMockEngine>>;
const MAIN = "t-notes-main";

beforeEach(async () => {
  window.location.hash = "";
  env = await setupMockEngine();
});
afterEach(() => {
  closeNewThread();
  env.stop();
  window.location.hash = "";
});

async function openIt() {
  const user = userEvent.setup();
  render(
    <TooltipProvider>
      <ChatSwitcher projectId={PROJECT_IDS.notes} threadId={MAIN} title="Main" />
      <AppDialogs />
    </TooltipProvider>,
  );
  await waitFor(() => expect(useProjectsStore.getState().projects.length).toBeGreaterThan(0));
  await waitFor(() => expect(useThreadsStore.getState().byId[MAIN]).toBeDefined());
  return user;
}
const names = () => screen.getAllByRole("menuitem").map((e) => e.textContent);

describe("the chat switcher", () => {
  it("lists the project's own chats, Main first, without helpers or other projects' chats, and opens one", async () => {
    const user = await openIt();
    await user.click(screen.getByRole("button", { name: /Main/ }));
    expect(names()[0]).toBe("Main");
    expect(names()).toContain("Brainstorm names for the digest");
    expect(names()).not.toContain("Tidy up the README");
    expect(names().some((n) => n?.includes("Collect last week"))).toBe(false);
    await user.click(screen.getByRole("menuitem", { name: /Brainstorm names/ }));
    expect(window.location.hash).toBe("#/t/t-names");
  });

  it("leaves a long list to the sidebar, opened up at the project", async () => {
    const user = await openIt();
    act(() => {
      const base = useThreadsStore.getState().byId[MAIN]!;
      for (let i = 0; i < 20; i++) upsertThread({ ...base, id: `x-${i}`, title: `Extra ${i}` });
    });
    await user.click(screen.getByRole("button", { name: /Main/ }));
    await user.click(screen.getByRole("menuitem", { name: /^Show all \d+ in the sidebar$/ }));
    expect(useSettingsStore.getState().settings?.ui).toMatchObject({ sidebar: { open: { [PROJECT_IDS.notes]: true } }, layout: { sidebarOpen: true } });
  });

  it("asks about a second chat, as the sidebar does, before starting one", async () => {
    const user = await openIt();
    await user.click(screen.getByRole("button", { name: /Main/ }));
    await user.click(screen.getByRole("menuitem", { name: /New thread/ }));
    expect(await screen.findByRole("dialog", { name: "This project already has a main chat" })).toBeInTheDocument();
  });
});
