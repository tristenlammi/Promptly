import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { currentProjectForNewThread } from "@/app/actions";
import { Toaster, TooltipProvider } from "@/components/ui";
import { PROJECT_IDS } from "@/lib/engine/mock";
import { archiveProject, getOrganising, pinProject, readOrganising, showTab, updateSettings, updateUiSettings, upsertThread, useProjectsStore, useSettingsStore, useThreadsStore } from "@/stores";
import { setupMockEngine } from "@/test/mockEngine";
import { AppDialogs, Sidebar } from "./index";
import { addProject, removeProject } from "./ops";

let env: Awaited<ReturnType<typeof setupMockEngine>>;
const { acme, billing, notes } = PROJECT_IDS;

beforeEach(async () => {
  window.location.hash = "";
  env = await setupMockEngine();
});
afterEach(() => {
  env.stop();
  window.location.hash = "";
});

async function renderSidebar() {
  const user = userEvent.setup();
  render(
    <TooltipProvider>
      <Sidebar />
      <AppDialogs />
      <Toaster />
    </TooltipProvider>,
  );
  await screen.findByRole("link", { name: /^acme-web/ });
  await waitFor(() => expect(Object.keys(useThreadsStore.getState().byId).length).toBeGreaterThan(5));
  await waitFor(() => expect(useSettingsStore.getState().settings).not.toBeNull());
  return user;
}
type User = Awaited<ReturnType<typeof renderSidebar>>;

const listed = () => Array.from(document.querySelectorAll<HTMLElement>("[data-row-key]")).map((e) => e.dataset.rowKey);
const only = (...ids: string[]) => ids.map((id) => `p:${id}`);
const saved = () => readOrganising((env.engine.data.settings.ui as { projects?: unknown } | null)?.projects);
/** Two tabs: Work (acme, billing) and Personal (notes). */
const twoTabs = () =>
  act(() => updateSettings({ ui: { projects: { tabs: [{ id: "w", name: "Work" }, { id: "p", name: "Personal" }], tabOf: { [acme]: "w", [billing]: "w", [notes]: "p" } } } }));
const quiet = (project: string) =>
  act(() => {
    for (const t of Object.values(useThreadsStore.getState().byId)) if (t.project_id === project) upsertThread({ ...t, status: "idle" });
  });
const menu = async (user: User, project: string, item: string | RegExp) => {
  await user.click(screen.getByRole("button", { name: `Actions for ${project}` }));
  await user.click(await screen.findByRole("menuitem", { name: item }));
};

describe("project tabs", () => {
  it("makes a tab with the projects ticked, shows it, and remembers it", async () => {
    const user = await renderSidebar();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["All"]);
    await user.click(screen.getByRole("button", { name: "New tab" }));
    const dialog = await screen.findByRole("dialog", { name: "New tab" });
    expect(within(dialog).getByRole("button", { name: "Create tab" })).toBeDisabled();
    await user.click(within(dialog).getByRole("checkbox", { name: /notes/ }));
    await user.type(within(dialog).getByRole("textbox", { name: "Name" }), "Personal{Enter}");
    await waitFor(() => expect(screen.getByRole("tab", { name: /Personal/ })).toHaveAttribute("aria-selected", "true"));
    expect(listed()).toEqual(only(notes));
    await waitFor(() => expect(saved().tabs.map((t) => t.name)).toEqual(["Personal"]));
    expect(saved().tabOf[notes]).toBe(saved().tabs[0]!.id);

    await user.click(screen.getByRole("tab", { name: "All" }));
    expect(listed()).toEqual(only(acme, billing, notes));
  });

  it("refuses a name that is taken", async () => {
    const user = await renderSidebar();
    await twoTabs();
    await user.click(screen.getByRole("button", { name: "New tab" }));
    const dialog = await screen.findByRole("dialog", { name: "New tab" });
    await user.type(within(dialog).getByRole("textbox", { name: "Name" }), "work{Enter}");
    expect(within(dialog).getByText("There is already a tab with that name.")).toBeInTheDocument();
    expect(getOrganising().tabs).toHaveLength(2);
  });

  it("moves a project from its menu, into a tab there is, a new one, or none", async () => {
    const user = await renderSidebar();
    await twoTabs();
    const to = async (item: string) => {
      await user.click(screen.getByRole("button", { name: "Actions for billing-service" }));
      (await screen.findByRole("menuitem", { name: /Move to tab/ })).focus();
      await user.keyboard("{ArrowRight}");
      (await screen.findByRole("menuitem", { name: item })).focus();
      await user.keyboard("{Enter}");
    };
    await to("Personal");
    await waitFor(() => expect(saved().tabOf[billing]).toBe("p"));
    await to("No tab");
    await waitFor(() => expect(saved().tabOf[billing]).toBeUndefined());
    await to("New tab…");
    const dialog = await screen.findByRole("dialog", { name: "New tab" });
    expect(within(dialog).getByRole("checkbox", { name: /billing-service/ })).toBeChecked();
  });

  it("says on each tab how much waits behind it", async () => {
    await renderSidebar();
    await twoTabs();
    expect(screen.getByRole("tab", { name: "Work, 2 need you" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Personal, 1 needs you" })).toBeInTheDocument();
  });

  it("brings up the tab of a project gone to from elsewhere, but stays on a tab the person picks", async () => {
    const user = await renderSidebar();
    await twoTabs();
    await user.click(screen.getByRole("tab", { name: /^Work/ }));
    act(() => {
      window.location.hash = "#/t/t-notes-main";
    });
    await waitFor(() => expect(screen.getByRole("tab", { name: /^Personal/ })).toHaveAttribute("aria-selected", "true"));
    await user.click(screen.getByRole("tab", { name: /^Work/ }));
    expect(listed()).toEqual(only(acme, billing));
    expect(screen.getByRole("tab", { name: /^Work/ })).toHaveAttribute("aria-selected", "true");
  });

  it("searches through every tab", async () => {
    const user = await renderSidebar();
    await twoTabs();
    await user.click(screen.getByRole("tab", { name: /^Work/ }));
    await user.type(screen.getByRole("textbox", { name: "Search projects and threads" }), "notes");
    expect(listed()).toContain(`p:${notes}`);
  });

  it("deletes a tab without touching its projects, and puts it back on Undo", async () => {
    const user = await renderSidebar();
    await twoTabs();
    await user.click(screen.getByRole("tab", { name: /^Work/ }));
    await user.click(screen.getByRole("button", { name: "Actions for the tab Work" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete tab" }));
    expect(screen.queryByRole("tab", { name: /^Work/ })).not.toBeInTheDocument();
    expect(listed()).toEqual(only(acme, billing, notes));
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(getOrganising().tabs.map((t) => t.name)).toEqual(["Work", "Personal"]));
    expect(getOrganising().tabOf).toMatchObject({ [acme]: "w", [billing]: "w" });
  });

  it("edits a tab: its name, and which projects are in it", async () => {
    const user = await renderSidebar();
    await twoTabs();
    await user.click(screen.getByRole("tab", { name: /^Personal/ }));
    await user.click(screen.getByRole("button", { name: "Actions for the tab Personal" }));
    await user.click(await screen.findByRole("menuitem", { name: /Rename or choose/ }));
    const dialog = await screen.findByRole("dialog", { name: "Edit tab" });
    await user.click(within(dialog).getByRole("checkbox", { name: /notes/ }));
    await user.click(within(dialog).getByRole("checkbox", { name: /billing-service/ }));
    expect(within(dialog).getByText("Moves here from Work")).toBeInTheDocument();
    const name = within(dialog).getByRole("textbox", { name: "Name" });
    await user.clear(name);
    await user.type(name, "Home");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(listed()).toEqual(only(billing)));
    expect(screen.getByRole("tab", { name: "Home" })).toBeInTheDocument();
    expect(getOrganising().tabOf).toEqual({ [acme]: "w", [billing]: "p" });
  });

  it("puts a project added while a tab shows into that tab", async () => {
    await renderSidebar();
    await twoTabs();
    await act(() => showTab("p"));
    let id = "";
    await act(async () => {
      id = (await addProject("/home/sam/code/fresh")).id;
    });
    expect(getOrganising().tabOf[id]).toBe("p");
    await waitFor(() => expect(listed()).toContain(`p:${id}`));
  });

  it("moves between tabs with the arrow keys", async () => {
    const user = await renderSidebar();
    await twoTabs();
    screen.getByRole("tab", { name: "All" }).focus();
    await user.keyboard("{ArrowRight}");
    await waitFor(() => expect(screen.getByRole("tab", { name: /^Work/ })).toHaveAttribute("aria-selected", "true"));
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: /^Work/ }));
  });
});

describe("pinned projects", () => {
  it("stay at the top, in the order they were pinned, until unpinned", async () => {
    const user = await renderSidebar();
    await menu(user, "notes", "Pin to the top");
    await waitFor(() => expect(listed()).toEqual(only(notes, acme, billing)));
    expect(within(document.querySelector<HTMLElement>(`[data-project-id="${notes}"]`)!).getByRole("img", { name: "Pinned" })).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 5));
    await act(() => pinProject(billing, true));
    expect(listed()).toEqual(only(notes, billing, acme));
    await menu(user, "notes", "Unpin");
    await waitFor(() => expect(listed()).toEqual(only(billing, acme, notes)));
  });
});

describe("archived projects", () => {
  it("leave the list for a row at its foot, and come back with their tab and pin", async () => {
    const user = await renderSidebar();
    await twoTabs();
    await act(() => pinProject(billing, true));
    quiet(billing);
    await menu(user, "billing-service", "Archive project");
    await waitFor(() => expect(listed()).toEqual([...only(acme, notes), "archived"]));
    await user.click(screen.getByRole("button", { name: "Archived projects, 1" }));
    expect(listed()).toEqual([...only(acme, notes), "archived", ...only(billing)]);
    await menu(user, "billing-service", "Bring back from the archive");
    await waitFor(() => expect(listed()).toEqual(only(billing, acme, notes)));
    expect(getOrganising().tabOf[billing]).toBe("w");
  });

  it("can be undone from the message", async () => {
    const user = await renderSidebar();
    quiet(billing);
    await menu(user, "billing-service", "Archive project");
    await screen.findAllByText("Archived billing-service");
    // Messages of the tests before may still be up; the newest is last.
    await user.click(screen.getAllByRole("button", { name: "Undo" }).at(-1)!);
    await waitFor(() => expect(listed()).toEqual(only(acme, billing, notes)));
  });

  it("are not made of a project where something runs or waits", async () => {
    const user = await renderSidebar();
    await menu(user, "acme-web", "Archive project");
    expect(await screen.findByText("acme-web can't be archived yet")).toBeInTheDocument();
    expect(getOrganising().archived).toEqual({});
  });

  it("show again in the list for as long as something in them needs the person", async () => {
    await renderSidebar();
    quiet(billing);
    await act(() => archiveProject(billing, true));
    expect(listed()).not.toContain(`p:${billing}`);
    const t = Object.values(useThreadsStore.getState().byId).find((x) => x.project_id === billing && !x.archived && !x.helper)!;
    act(() => upsertThread({ ...t, status: "needs_you" }));
    expect(listed()).toContain(`p:${billing}`);
    expect(listed()).not.toContain("archived");
  });

  it("are found by a search, and are not where a new thread goes by itself", async () => {
    const user = await renderSidebar();
    expect(currentProjectForNewThread()).toBe(acme);
    quiet(acme);
    await act(() => archiveProject(acme, true));
    expect(currentProjectForNewThread()).toBe(billing);
    await user.type(screen.getByRole("textbox", { name: "Search projects and threads" }), "acme");
    expect(listed()).toEqual(only(acme));
  });

  it("come back when their folder is added again", async () => {
    await renderSidebar();
    await act(() => archiveProject(billing, true));
    await act(async () => {
      await addProject(useProjectsStore.getState().projects.find((p) => p.id === billing)!.path);
    });
    await waitFor(() => expect(getOrganising().archived).toEqual({}));
  });
});

describe("what is remembered", () => {
  it("goes with a project that is removed", async () => {
    await renderSidebar();
    await twoTabs();
    await act(() => pinProject(notes, true));
    await act(async () => {
      await removeProject(notes);
    });
    await waitFor(() => expect(saved().pinned).toEqual({}));
    expect(saved().tabOf).toEqual({ [acme]: "w", [billing]: "w" });
  });

  it("survives settings that are not as they should be", () => {
    expect(readOrganising("x")).toEqual({ tabs: [], tabOf: {}, pinned: {}, archived: {} });
    expect(readOrganising({ tabs: [{ id: "a", name: "A" }, { id: 3 }, null], tabOf: { p: "a", q: "gone", r: 1 }, pinned: { p: "no", q: 5 }, archived: [] })).toEqual({
      tabs: [{ id: "a", name: "A" }],
      tabOf: { p: "a" },
      pinned: { q: 5 },
      archived: {},
    });
  });

  it("is not undone by an answer that has not heard of what is still to be sent", async () => {
    await renderSidebar();
    act(() => updateUiSettings({ sidebar: { open: { [notes]: true } } }));
    await act(() => pinProject(notes, true));
    expect(listed().length).toBeGreaterThan(3);
  });
});
