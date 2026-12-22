import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { call } from "@/lib/engine";
import { setupMockEngine } from "@/test/mockEngine";
import { commandLine, Connectors, Playbooks, Preferences, Shelf, Skills, splitCommand } from "./BriefCards";

let env: Awaited<ReturnType<typeof setupMockEngine>>;
let projectId: string;

beforeEach(async () => {
  env = await setupMockEngine();
  projectId = env.engine.data.projects[0]!.id;
});
afterEach(() => env.stop());

const show = (node: React.ReactNode) => {
  const user = userEvent.setup();
  render(<TooltipProvider>{node}</TooltipProvider>);
  return user;
};

describe("what the team goes by", () => {
  it("keeps a preference the person adds, and forgets one they remove", async () => {
    const user = show(<Preferences projectId={projectId} />);
    const list = await screen.findByRole("region", { name: "Preferences" });
    // The one for every project is there from the start.
    await within(list).findByText(/Keep answers short/);
    await user.type(within(list).getByLabelText("A new preference"), "Use pnpm, never npm{Enter}");
    await within(list).findByText("Use pnpm, never npm");
    expect(within(list).getByLabelText("A new preference")).toHaveValue("");
    expect((await call("brief.get", { project_id: projectId })).preferences.map((p) => p.text)).toContain("Use pnpm, never npm");

    const row = within(list).getByText("Use pnpm, never npm").closest("li")!;
    await user.click(within(row).getByRole("button", { name: "Forget this preference" }));
    await waitFor(() => expect(within(list).queryByText("Use pnpm, never npm")).toBeNull());
  });

  it("puts a file or folder on the shelf, and says why one cannot go there", async () => {
    const user = show(<Shelf projectId={projectId} />);
    const shelf = await screen.findByRole("region", { name: "Shelf" });
    await user.type(within(shelf).getByLabelText("File or folder to add to the shelf"), "specs");
    await user.click(within(shelf).getByRole("button", { name: "Add" }));
    expect(await within(shelf).findByRole("alert")).toHaveTextContent("not a full path");

    const path = within(shelf).getByLabelText("File or folder to add to the shelf");
    await user.clear(path);
    await user.type(path, "/work/specs/api.md");
    await user.type(within(shelf).getByLabelText("What it is"), "The API spec");
    await user.click(within(shelf).getByRole("button", { name: "Add" }));
    await within(shelf).findByText("/work/specs/api.md");
    expect(within(shelf).getByText(/The API spec/)).toBeInTheDocument();
    expect(within(shelf).queryByRole("alert")).toBeNull();

    await user.click(within(shelf).getByRole("button", { name: "Take /work/specs/api.md off the shelf" }));
    await waitFor(() => expect(within(shelf).queryByText("/work/specs/api.md")).toBeNull());
  });

  it("writes a playbook, changes it and removes it", async () => {
    const user = show(<Playbooks projectId={projectId} />);
    const books = await screen.findByRole("region", { name: "Playbooks" });
    await user.click(within(books).getByRole("button", { name: "New playbook" }));
    await user.type(within(books).getByLabelText("Playbook name"), "Review");
    await user.type(within(books).getByLabelText("When to use it"), "Before work is merged");
    await user.type(within(books).getByLabelText("What to do"), "Read the whole diff.");
    await user.click(within(books).getByRole("button", { name: "Keep" }));
    expect(await within(books).findByRole("alert")).toHaveTextContent("lower-case");

    const name = within(books).getByLabelText("Playbook name");
    await user.clear(name);
    await user.type(name, "review-checklist");
    await user.click(within(books).getByRole("button", { name: "Keep" }));
    await within(books).findByText("review-checklist");
    expect((await call("brief.get", { project_id: projectId })).playbooks).toEqual([{ name: "review-checklist", when: "Before work is merged", text: "Read the whole diff." }]);

    await user.click(within(books).getByRole("button", { name: "Change the playbook review-checklist" }));
    await user.type(within(books).getByLabelText("What to do"), " Run the tests.");
    await user.click(within(books).getByRole("button", { name: "Keep" }));
    await waitFor(async () => expect((await call("brief.get", { project_id: projectId })).playbooks[0]!.text).toBe("Read the whole diff. Run the tests."));

    await user.click(await within(books).findByRole("button", { name: "Remove the playbook review-checklist" }));
    await waitFor(() => expect(within(books).queryByText("review-checklist")).toBeNull());
  });

  it("lists the skills found and turns one off for the project", async () => {
    const user = show(<Skills projectId={projectId} />);
    const skills = await screen.findByRole("region", { name: "Skills" });
    await within(skills).findByText("pdf-forms");
    expect(within(skills).getByText("release")).toBeInTheDocument();
    expect(within(skills).getByText("This project")).toBeInTheDocument();
    const toggle = within(skills).getByRole("switch", { name: "Offer the skill release to this project's helpers" });
    expect(toggle).toBeChecked();
    await user.click(toggle);
    await waitFor(() => expect(toggle).not.toBeChecked());
    const kept = (await call("brief.get", { project_id: projectId })).skills;
    expect(kept.find((s) => s.name === "release")!.on).toBe(false);
    expect(kept.find((s) => s.name === "pdf-forms")!.on).toBe(true);
  });

  it("splits a command line into the program and what it is given", () => {
    expect(splitCommand("npx -y @scope/server --stdio")).toEqual({ command: "npx", args: ["-y", "@scope/server", "--stdio"] });
    expect(splitCommand(`node "C:\\My Tools\\server.js" --name 'two words' ""`)).toEqual({ command: "node", args: ["C:\\My Tools\\server.js", "--name", "two words", ""] });
    expect(splitCommand("   ")).toEqual({ command: "", args: [] });
    expect(commandLine({ command: "node", args: ["C:\\My Tools\\server.js", "-v"] })).toBe(`node "C:\\My Tools\\server.js" -v`);
  });

  it("adds a connector by name, command and the names of what it needs, and refuses a value", async () => {
    const user = show(<Connectors projectId={projectId} />);
    const box = await screen.findByRole("region", { name: "Connectors" });
    await user.type(within(box).getByLabelText("Connector name"), "tracker");
    await user.type(within(box).getByLabelText("Connector command"), "node tracker.js --stdio");
    await user.type(within(box).getByLabelText("Environment variables it needs, by name"), "sk-live=123");
    await user.click(within(box).getByRole("button", { name: "Add" }));
    expect(await within(box).findByRole("alert")).toHaveTextContent("not its value");

    const env = within(box).getByLabelText("Environment variables it needs, by name");
    await user.clear(env);
    await user.type(env, "TRACKER_TOKEN, TRACKER_URL");
    await user.click(within(box).getByRole("button", { name: "Add" }));
    await within(box).findByText("tracker");
    expect((await call("brief.get", { project_id: projectId })).connectors).toEqual([{ name: "tracker", command: "node", args: ["tracker.js", "--stdio"], env: ["TRACKER_TOKEN", "TRACKER_URL"], on: true }]);

    await user.click(within(box).getByRole("switch", { name: "Hand the connector tracker to this project's agents" }));
    await waitFor(async () => expect((await call("brief.get", { project_id: projectId })).connectors[0]!.on).toBe(false));
    await user.click(within(box).getByRole("button", { name: "Remove the connector tracker" }));
    await waitFor(() => expect(within(box).queryByText("tracker")).toBeNull());
  });
});
