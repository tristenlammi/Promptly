import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Toaster, TooltipProvider } from "@/components/ui";
import { call } from "@/lib/engine";
import { PROJECT_IDS } from "@/lib/engine/mock";
import { EngineError } from "@/lib/engine/types";
import type { MethodName, WorkspaceRef } from "@/protocol";
import { setupMockEngine } from "@/test/mockEngine";
import { GitPanel } from "./index";
import { groupFiles, splitRefusal } from "./lib";

let env: Awaited<ReturnType<typeof setupMockEngine>>;
const acme: WorkspaceRef = { kind: "project", project_id: PROJECT_IDS.acme };
const notes: WorkspaceRef = { kind: "project", project_id: PROJECT_IDS.notes };

const ws = () => {
  const w = env.engine.data.projectWorkspaces.get(PROJECT_IDS.acme);
  if (!w) throw new Error("no workspace");
  return w;
};

function show(workspace: WorkspaceRef | null = acme) {
  return render(
    <TooltipProvider>
      <GitPanel workspace={workspace} />
      <Toaster />
    </TooltipProvider>,
  );
}

/** Makes the next calls of `method` fail the way the engine would. */
function failWith(method: MethodName, code: string, message: string) {
  const real = env.engine.call.bind(env.engine) as (m: string, p: unknown, o?: unknown) => Promise<unknown>;
  vi.spyOn(env.engine, "call").mockImplementation(((m: string, p: unknown, o?: unknown) =>
    m === method ? Promise.reject(new EngineError({ code, message })) : real(m, p, o)) as never);
}

/** Records the params of calls to `method` while letting them through. */
function spyOn(method: MethodName) {
  const seen: unknown[] = [];
  const real = env.engine.call.bind(env.engine) as (m: string, p: unknown, o?: unknown) => Promise<unknown>;
  vi.spyOn(env.engine, "call").mockImplementation(((m: string, p: unknown, o?: unknown) => {
    if (m === method) seen.push(p);
    return real(m, p, o);
  }) as never);
  return seen;
}

const option = (path: string) => screen.getByRole("option", { name: new RegExp(`^${path.replace(/[.]/g, "\\.")},`) });

beforeEach(async () => {
  env = await setupMockEngine();
});
afterEach(() => {
  vi.restoreAllMocks();
  env.stop();
});

describe("lib", () => {
  it("splits a refusal into a sentence and output", () => {
    expect(splitRefusal("git_commit_failed", "The commit didn't go through: hook failed\nlint error on line 3")).toEqual({
      sentence: "The commit didn't go through:",
      output: "hook failed\nlint error on line 3",
    });
    expect(splitRefusal("conflict", "There is nothing to commit.")).toEqual({ sentence: "There is nothing to commit.", output: "" });
  });
  it("puts a partly staged file in both groups", () => {
    const g = groupFiles([{ path: "a", staged: "modified", unstaged: "modified", untracked: false, conflicted: false, added: 1, removed: 0 }]);
    expect([g.staged.length, g.changes.length]).toEqual([1, 1]);
  });
});

describe("states", () => {
  it("has an empty state without a workspace", () => {
    show(null);
    expect(screen.getByText("No project open")).toBeInTheDocument();
  });

  it("offers to initialise a folder that is not a repository", async () => {
    show(notes);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Initialise a repository" }));
    expect(await screen.findByRole("button", { name: /Branch: main/ })).toBeInTheDocument();
  });

  it("says in one sentence that git is not installed", async () => {
    failWith("git.status", "git_not_installed", "Git isn't installed on this computer, or it can't be found.");
    show();
    expect(await screen.findByText("Git isn't installed")).toBeInTheDocument();
  });
});

describe("changes", () => {
  it("shows the staged and the unstaged groups with letters and counts", async () => {
    show();
    const staged = await screen.findByRole("region", { name: "Staged changes" });
    expect(within(staged).getByRole("option", { name: /README\.md, modified, staged/ })).toBeInTheDocument();
    const changes = screen.getByRole("region", { name: "Unstaged changes" });
    expect(within(changes).getByRole("option", { name: /InvoiceTable\.tsx, modified/ })).toBeInTheDocument();
    const fresh = within(changes).getByRole("option", { name: /pagination\.ts, new/ });
    expect(within(fresh).getByText("U")).toBeInTheDocument();
    expect(within(fresh).getByText(/\+3/)).toBeInTheDocument();
  });

  it("stages and unstages a file", async () => {
    show();
    const user = userEvent.setup();
    await screen.findByRole("region", { name: "Staged changes" });
    await user.click(screen.getByRole("button", { name: "Stage src/lib/pagination.ts" }));
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Staged changes" })).getByRole("option", { name: /pagination\.ts/ })).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Unstage src/lib/pagination.ts" }));
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Unstaged changes" })).getByRole("option", { name: /pagination\.ts/ })).toBeInTheDocument());
  });

  it("stages a whole group with an explicit list", async () => {
    show();
    const seen = spyOn("git.stage");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Stage all" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Unstaged changes" })).toBeNull());
    expect(seen).toHaveLength(1);
    expect((seen[0] as { paths: string[] }).paths.sort()).toEqual(["src/components/InvoiceTable.tsx", "src/lib/pagination.ts"]);
  });

  it("asks before discarding, names the file, and never sends an empty list", async () => {
    show();
    const seen = spyOn("git.discard");
    const user = userEvent.setup();
    await screen.findByRole("region", { name: "Staged changes" });
    await user.click(screen.getByRole("button", { name: "Discard changes to src/components/InvoiceTable.tsx" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("src/components/InvoiceTable.tsx")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(seen).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Discard changes to src/components/InvoiceTable.tsx" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("option", { name: /InvoiceTable/ })).toBeNull());
    expect(seen).toEqual([{ workspace: acme, paths: ["src/components/InvoiceTable.tsx"] }]);
  });

  it("'Discard all' says how many files and passes the explicit list", async () => {
    show();
    const seen = spyOn("git.discard");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Discard all…" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Discard changes to 2 files?")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Discard 2 files" }));
    await waitFor(() => expect(seen).toHaveLength(1));
    expect((seen[0] as { paths: string[] }).paths).toHaveLength(2);
  });

  it("opens a file's diff on click", async () => {
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("option", { name: /README\.md/ }));
    const diff = await screen.findByRole("group", { name: "Diff of README.md" });
    await waitFor(() => expect(within(diff).getByText(/Deploying/)).toBeInTheDocument());
  });

  it("follows the keyboard: arrows, space stages, enter opens", async () => {
    show();
    const user = userEvent.setup();
    await screen.findByRole("region", { name: "Staged changes" });
    option("README.md").focus();
    await user.keyboard("{ArrowDown}");
    expect(option("src/components/InvoiceTable.tsx")).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("group", { name: "Diff of src/components/InvoiceTable.tsx" })).toBeInTheDocument();
    await user.keyboard(" ");
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Staged changes" })).getByRole("option", { name: /InvoiceTable/ })).toBeInTheDocument());
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement?.getAttribute("role")).toBe("option");
  });

  it("refreshes when the engine says git changed", async () => {
    show();
    await screen.findByRole("region", { name: "Staged changes" });
    await call("git.stage", { workspace: acme, paths: ["src/lib/pagination.ts"] });
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Staged changes" })).getByRole("option", { name: /pagination\.ts/ })).toBeInTheDocument());
  });
});

describe("commit", () => {
  const subject = () => screen.getByRole("textbox", { name: "Commit subject" });

  it("commits what is staged, clears the message and refreshes", async () => {
    show();
    const user = userEvent.setup();
    await screen.findByRole("region", { name: "Staged changes" });
    await user.type(subject(), "Document deploys");
    await user.click(screen.getByRole("button", { name: /^Commit \(1\)/ }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Staged changes" })).toBeNull());
    expect(subject()).toHaveValue("");
    expect(screen.getByRole("region", { name: "Unstaged changes" })).toBeInTheDocument();
  });

  it("'Commit all' stages everything first", async () => {
    show();
    const seen = spyOn("git.commit");
    const user = userEvent.setup();
    await screen.findByRole("region", { name: "Staged changes" });
    await user.type(subject(), "Everything");
    await user.click(screen.getByRole("button", { name: "Commit all" }));
    await waitFor(() => expect(screen.getByText("No changes. Everything is committed.")).toBeInTheDocument());
    expect(seen).toEqual([{ workspace: acme, message: "Everything", all: true }]);
  });

  it("commits with Ctrl+Enter and joins subject and body", async () => {
    show();
    const seen = spyOn("git.commit");
    const user = userEvent.setup();
    await screen.findByRole("region", { name: "Staged changes" });
    await user.type(subject(), "Fix");
    await user.click(screen.getByRole("textbox", { name: "Commit description" }));
    await user.keyboard("Because.{Control>}{Enter}{/Control}");
    await waitFor(() => expect(seen).toHaveLength(1));
    expect((seen[0] as { message: string }).message).toBe("Fix\n\nBecause.");
  });

  it("shows the engine's refusal for an empty message", async () => {
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^Commit \(1\)/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Write a message describing the commit first.");
  });

  it("shows 'nothing to commit' and keeps the message", async () => {
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Unstage all" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Staged changes" })).toBeNull());
    await user.type(subject(), "Nothing");
    await user.click(screen.getByRole("button", { name: "Commit" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("There is nothing to commit.");
    expect(subject()).toHaveValue("Nothing");
  });

  it("puts a failed hook's output in a collapsible block", async () => {
    failWith("git.commit", "git_commit_failed", "The commit didn't go through: pre-commit hook failed\nlint: 3 errors in src/a.ts");
    show();
    const user = userEvent.setup();
    await screen.findByRole("region", { name: "Staged changes" });
    await user.type(subject(), "Try");
    await user.click(screen.getByRole("button", { name: /^Commit \(1\)/ }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("The commit didn't go through:");
    expect(within(alert).getByText("Show output")).toBeInTheDocument();
    expect(within(alert).getByText(/lint: 3 errors/)).toBeInTheDocument();
    expect(subject()).toHaveValue("Try");
  });

  it("marks a subject longer than 72 characters without refusing it", async () => {
    show();
    const user = userEvent.setup();
    await screen.findByRole("region", { name: "Staged changes" });
    await user.click(subject());
    await user.paste("x".repeat(80));
    expect(screen.getByText("80/72")).toBeInTheDocument();
  });
});

describe("branches", () => {
  const openPicker = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole("button", { name: /^Branch: main/ }));
    return screen.findByRole("list", { name: "Branches" });
  };

  it("switches branch", async () => {
    show();
    const user = userEvent.setup();
    const list = await openPicker(user);
    await user.click(within(list).getByRole("button", { name: /feature\/filters/ }));
    expect(await screen.findByRole("button", { name: /^Branch: feature\/filters/ })).toBeInTheDocument();
  });

  it("filters the list", async () => {
    show();
    const user = userEvent.setup();
    const list = await openPicker(user);
    await user.type(screen.getByRole("textbox", { name: "Search branches" }), "date");
    expect(within(list).getByRole("button", { name: /fix\/date-utc/ })).toBeInTheDocument();
    expect(within(list).queryByRole("button", { name: /feature\/filters/ })).toBeNull();
  });

  it("creates a branch from the current one", async () => {
    show();
    const seen = spyOn("git.checkout");
    const user = userEvent.setup();
    await openPicker(user);
    await user.click(screen.getByRole("button", { name: /New branch/ }));
    await user.type(screen.getByRole("textbox", { name: /New branch name/ }), "feature/new-thing");
    await user.click(screen.getByRole("button", { name: "Create and switch" }));
    expect(await screen.findByRole("button", { name: /^Branch: feature\/new-thing/ })).toBeInTheDocument();
    expect(seen).toEqual([{ workspace: acme, branch: "feature/new-thing", create: true, from: "main" }]);
  });

  it("shows a branch checked out in another worktree as disabled, with why", async () => {
    const b = ws().branches.find((x) => x.name === "fix/date-utc");
    if (b) b.worktree_path = "/home/sam/code/acme-web-wt";
    show();
    const user = userEvent.setup();
    const list = await openPicker(user);
    const row = within(list).getByRole("button", { name: /fix\/date-utc/ });
    expect(row).toBeDisabled();
    expect(row).toHaveTextContent("Checked out in another worktree: /home/sam/code/acme-web-wt");
  });

  it("shows the engine's refusal inside the picker", async () => {
    failWith("git.checkout", "git_failed", "Your changes to README.md would be overwritten by switching branches.");
    show();
    const user = userEvent.setup();
    const list = await openPicker(user);
    await user.click(within(list).getByRole("button", { name: /feature\/filters/ }));
    expect(await screen.findByText(/would be overwritten/)).toBeInTheDocument();
  });
});

describe("remote", () => {
  it("shows ahead and behind and pulls", async () => {
    show();
    const user = userEvent.setup();
    expect(await screen.findByLabelText("1 commit ahead")).toBeInTheDocument();
    expect(screen.getByLabelText("2 commits behind")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Pull" }));
    await waitFor(() => expect(screen.queryByLabelText("2 commits behind")).toBeNull());
    expect(await screen.findByText("Pulled")).toBeInTheDocument();
  });

  it("pushes", async () => {
    show();
    const user = userEvent.setup();
    await screen.findByLabelText("1 commit ahead");
    await user.click(screen.getByRole("button", { name: "Push" }));
    await waitFor(() => expect(screen.queryByLabelText("1 commit ahead")).toBeNull());
    expect(await screen.findByText("Pushed")).toBeInTheDocument();
  });

  it("says 'Publish branch' when there is no upstream", async () => {
    const w = ws();
    w.upstream = null;
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Publish branch" }));
    expect(await screen.findByText("Branch published")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Push" })).toBeInTheDocument();
  });

  it("fetches, and reports a failure with the engine's sentence", async () => {
    failWith("git.fetch", "git_fetch_failed", "Couldn't reach the remote: the network looks down.");
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Fetch" }));
    expect(await screen.findByText("Couldn't fetch")).toBeInTheDocument();
    expect(screen.getByText("Couldn't reach the remote: the network looks down.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Fetch" })).toBeEnabled();
  });

  it("fetches", async () => {
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Fetch" }));
    expect(await screen.findByText("Fetched")).toBeInTheDocument();
  });

  it("disables push, pull and fetch with a reason when there is no remote", async () => {
    ws().hasRemote = false;
    show();
    expect(await screen.findByRole("button", { name: "Push" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Pull" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Fetch" })).toBeDisabled();
    expect(screen.getByText(/Add one with/)).toBeInTheDocument();
    expect(screen.getByText(/nowhere to open a pull request/)).toBeInTheDocument();
  });

  it("says what to do about a merge in progress", async () => {
    const real = env.engine.call.bind(env.engine) as (m: string, p: unknown, o?: unknown) => Promise<{ busy?: string | null }>;
    vi.spyOn(env.engine, "call").mockImplementation((async (m: string, p: unknown, o?: unknown) => {
      const r = await real(m, p, o);
      return m === "git.status" ? { ...r, busy: "merge" } : r;
    }) as never);
    show();
    expect(await screen.findByText("A merge is in progress")).toBeInTheDocument();
    expect(screen.getByText(/git merge --abort/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pull" })).toBeDisabled();
  });
});

describe("pull request", () => {
  it("shows the branch's pull request with its link", async () => {
    ws().pullRequest = { url: "https://github.com/sam/acme-web/pull/7", number: 7, state: "open", title: "Add filters" };
    show();
    expect(await screen.findByText("Add filters")).toBeInTheDocument();
    expect(screen.getByText("open")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Open #7/ })).toHaveAttribute("href", "https://github.com/sam/acme-web/pull/7");
  });

  it("creates one from a feature branch", async () => {
    const w = ws();
    w.branch = "feature/filters";
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Create pull request" }));
    await user.type(screen.getByRole("textbox", { name: "Pull request title" }), "Add filters");
    await user.click(screen.getByRole("switch", { name: "Draft" }));
    await user.click(within(screen.getByRole("region", { name: "Pull request" })).getAllByRole("button", { name: "Create pull request" })[0]!);
    expect(await screen.findByRole("link", { name: /Open #42/ })).toBeInTheDocument();
    expect(screen.getByText("draft")).toBeInTheDocument();
  });

  it("shows the last commit's subject and prefills the pull request's title with it", async () => {
    const w = ws();
    w.branch = "feature/filters";
    w.lastSubject = "Add filter chips to the invoice list";
    const seen = spyOn("git.create_pull_request");
    show();
    const user = userEvent.setup();
    expect(await screen.findByText("Add filter chips to the invoice list")).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "Create pull request" }));
    expect(screen.getByRole("textbox", { name: "Pull request title" })).toHaveValue("Add filter chips to the invoice list");
    await user.click(within(screen.getByRole("region", { name: "Pull request" })).getAllByRole("button", { name: "Create pull request" })[0]!);
    await screen.findByRole("link", { name: /Open #42/ });
    expect(seen[0]).toMatchObject({ title: "Add filter chips to the invoice list" });
  });

  it("shows the engine's refusal when the branch is the base", async () => {
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Create pull request" }));
    await user.type(screen.getByRole("textbox", { name: "Pull request title" }), "Nope");
    await user.click(screen.getAllByRole("button", { name: "Create pull request" }).at(-1)!);
    expect(await screen.findByText(/Switch to a feature branch first/)).toBeInTheDocument();
  });

  it("shows why pull requests are unavailable instead of the form", async () => {
    const real = env.engine.call.bind(env.engine) as (m: string, p: unknown, o?: unknown) => Promise<unknown>;
    vi.spyOn(env.engine, "call").mockImplementation(((m: string, p: unknown, o?: unknown) =>
      m === "git.pull_request" ? Promise.resolve({ pull_request: null, unavailable: "The gh program isn't installed, so pull requests can't be opened." }) : real(m, p, o)) as never);
    show();
    expect(await screen.findByText(/gh program isn't installed/)).toBeInTheDocument();
    expect(screen.getByText(/gh auth login/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create pull request" })).toBeNull();
  });
});
