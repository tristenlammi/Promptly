import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Toaster, TooltipProvider } from "@/components/ui";
import { EngineError } from "@/lib/engine";
import { PROJECT_IDS } from "@/lib/engine/mock";
import { mockIssue, SEED_ISSUE_IDS } from "@/lib/engine/mock/seed/issues";
import type { Issue, MethodName } from "@/protocol";
import { useIssuesStore, useProjectsStore } from "@/stores";
import { setupMockEngine } from "@/test/mockEngine";
import { IssuesPanel } from "./IssuesPanel";
import { checkedText, modeExplanation, sourceText, statusLine } from "./words";

let env: Awaited<ReturnType<typeof setupMockEngine>>;
let calls: { method: string; params: Record<string, unknown> }[];
/** Methods the engine refuses in this test, with what it says. */
let refuse: Record<string, string>;
/** The engine's own `call`, under the spy. */
let real: typeof env.engine.call;

beforeEach(async () => {
  env = await setupMockEngine();
  calls = [];
  refuse = {};
  real = env.engine.call.bind(env.engine);
  vi.spyOn(env.engine, "call").mockImplementation(((method: MethodName, params: never, options?: never) => {
    calls.push({ method, params: params as Record<string, unknown> });
    const said = refuse[method];
    if (said) return Promise.reject(new EngineError({ code: "invalid", message: said }));
    return real(method, params, options);
  }) as typeof env.engine.call);
  await waitFor(() => expect(useProjectsStore.getState().status).toBe("ready"));
});

afterEach(() => {
  env.stop();
  vi.restoreAllMocks();
  window.location.hash = "";
});

const NOTES = PROJECT_IDS.notes;
const ACME = PROJECT_IDS.acme;

function open(projectId: string = NOTES) {
  const user = userEvent.setup();
  render(
    <TooltipProvider>
      <IssuesPanel projectId={projectId} />
      <Toaster />
    </TooltipProvider>,
  );
  return { user };
}

const of = (method: string) => calls.filter((c) => c.method === method);
const section = (name: string) => screen.findByRole("region", { name });
const row = (id: string) => document.querySelector<HTMLElement>(`[data-issue="${id}"]`)!;
const stored = (id: string): Issue => env.engine.data.issues.find((i) => i.id === id)!;
const emitChanged = (projectId: string) => act(() => (env.engine as unknown as { emit: (event: string, data: unknown) => void }).emit("issues.changed", { project_id: projectId }));

describe("the words", () => {
  it("say what a mode means, when the sources were read and where a report came from", () => {
    expect(modeExplanation("manual", 5)).toBe("A fix starts when you ask for it.");
    expect(modeExplanation("auto", 7)).toBe("Faults the app reported itself are fixed without asking, up to 7 a day. Every report is checked first, and nothing is merged without you.");
    const now = 10_000_000;
    expect(checkedText(now - 10_000, now)).toBe("Checked just now");
    expect(checkedText(now - 120_000, now)).toBe("Checked 2 min ago");
    expect(checkedText(now - 3 * 3_600_000, now)).toBe("Checked 3 h ago");
    expect(statusLine(now - 120_000, 3, now)).toBe("Checked 2 min ago · 3 fixes started today");
    expect(statusLine(now - 120_000, 1, now)).toBe("Checked 2 min ago · 1 fix started today");
    // What is not known is left out.
    expect(statusLine(null, 2, now)).toBe("2 fixes started today");
    expect(statusLine(now - 120_000, 0, now)).toBe("Checked 2 min ago");
    expect(statusLine(null, 0, now)).toBe("");
    expect(sourceText({ source: "github", number: 12 })).toBe("GitHub #12");
    expect(sourceText({ source: "log", number: null })).toBe("Log");
  });
});

describe("issues that are off", () => {
  it("says what they are, and Turn on saves the whole setup with only that changed", async () => {
    const before = structuredClone(env.engine.data.projects.find((p) => p.id === ACME)!.setup);
    const { user } = open(ACME);
    expect(await screen.findByRole("heading", { name: "Issues" })).toBeInTheDocument();
    expect(screen.getByText(/^Collect the faults your app reports, from GitHub issues and its log files/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Set it up in the project's setup" })).toHaveAttribute("href", `#/p/${ACME}/setup`);
    // Nothing is read while they are off.
    expect(of("issues.list")).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Turn on" }));
    await waitFor(() => expect(of("projects.update")).toHaveLength(1));
    expect(of("projects.update")[0]!.params).toEqual({ project_id: ACME, setup: { ...before, issues: { ...before.issues, enabled: true } } });

    // Then the panel itself: the mode, and nothing reported yet.
    expect(await screen.findByRole("radiogroup", { name: "How fixes start" })).toBeInTheDocument();
    expect(await screen.findByText(/^Nothing reported\. Faults from GitHub issues labelled/)).toHaveTextContent(
      "Nothing reported. Faults from GitHub issues labelled app-report and from the watched log files show up here.",
    );
    expect(of("issues.list").length).toBeGreaterThan(0);
  });

  it("shows what the engine says when it cannot be turned on", async () => {
    refuse["projects.update"] = "That project no longer exists.";
    const { user } = open(ACME);
    await user.click(await screen.findByRole("button", { name: "Turn on" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That project no longer exists.");
    expect(screen.getByRole("button", { name: "Turn on" })).toBeInTheDocument();
  });
});

describe("the issues panel", () => {
  it("switches between Manual and Auto fix, saving the whole setup", async () => {
    const before = structuredClone(env.engine.data.projects.find((p) => p.id === NOTES)!.setup);
    const { user } = open();
    const mode = await screen.findByRole("radiogroup", { name: "How fixes start" });
    expect(within(mode).getByRole("radio", { name: "Auto fix" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText(/^Faults the app reported itself are fixed without asking, up to 5 a day\./)).toBeInTheDocument();
    expect(await screen.findByText("Checked 2 min ago · 2 fixes started today")).toBeInTheDocument();

    await user.click(within(mode).getByRole("radio", { name: "Manual" }));
    await waitFor(() => expect(of("projects.update")).toHaveLength(1));
    expect(of("projects.update")[0]!.params).toEqual({ project_id: NOTES, setup: { ...before, issues: { ...before.issues, mode: "manual" } } });
    await waitFor(() => expect(within(mode).getByRole("radio", { name: "Manual" })).toHaveAttribute("aria-checked", "true"));
    expect(screen.getByText("A fix starts when you ask for it.")).toBeInTheDocument();
  });

  it("puts each issue in the section its state calls for", async () => {
    env.engine.data.issues.push(
      mockIssue(NOTES, { id: "iss-merged", title: "A crash on start", state: "merged", last_seen: 3 }),
      mockIssue(NOTES, { id: "iss-failed", title: "A hang on quit", state: "failed", note: "The helper could not find where it happens.", last_seen: 2 }),
      mockIssue(NOTES, { id: "iss-gone", title: "A typo in the title bar", state: "dismissed", last_seen: 1 }),
    );
    const { user } = open();

    const ready = await section("Fixes ready");
    expect(within(ready).getByRole("heading")).toHaveTextContent("Fixes ready1");
    const card = within(ready).getByRole("listitem");
    expect(within(card).getByText("Export fails for notes with an empty title")).toBeInTheDocument();
    expect(within(card).getByRole("link", { name: "GitHub #12" })).toHaveAttribute("href", "https://github.com/sam/notes/issues/12");
    expect(within(card).getByText("reported 7 times")).toBeInTheDocument();
    expect(within(card).getByText(/The export now falls back to the note's date/)).toBeInTheDocument();
    expect(within(card).getByText("fix/issue-12-export-empty-title")).toHaveClass("font-mono");
    expect(within(card).getByRole("link", { name: "Open chat" })).toHaveAttribute("href", "#/t/t-notes-h-actions");
    expect(within(card).getByRole("button", { name: "Merge" })).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Dismiss" })).toBeInTheDocument();

    const working = await section("Working");
    const busy = within(working).getByRole("listitem");
    expect(within(busy).getByText("Search is slow once there are a few thousand notes")).toBeInTheDocument();
    expect(within(busy).getByText("Being fixed")).toBeInTheDocument();
    expect(within(busy).getByRole("link", { name: "Open chat" })).toHaveAttribute("href", "#/t/t-notes-h-collect");

    const inbox = await section("Inbox");
    expect(within(inbox).getByRole("heading")).toHaveTextContent("Inbox3");
    const fromLog = row(SEED_ISSUE_IDS.fromLog);
    expect(within(fromLog).getByText("Log")).toBeInTheDocument();
    expect(within(fromLog).getByText("Reported by the app")).toBeInTheDocument();
    expect(within(fromLog).getByText("reported 4 times")).toBeInTheDocument();
    expect(within(fromLog).getByText("12m")).toBeInTheDocument();
    const fromSomeone = row(SEED_ISSUE_IDS.fromSomeone);
    expect(within(fromSomeone).getByText("From someone else")).toBeInTheDocument();
    expect(within(fromSomeone).getByRole("link", { name: "GitHub #17" })).toBeInTheDocument();
    expect(within(fromSomeone).queryByText(/reported \d+ times/)).toBeNull();
    const suspect = row(SEED_ISSUE_IDS.suspect);
    expect(within(suspect).getByText(/^Set aside by the checker: It tells the reader what to do/)).toHaveClass("text-warning-text");
    expect(within(suspect).getByRole("button", { name: "Fix anyway" })).toBeInTheDocument();

    // What was reported shows as text when the row is opened.
    expect(within(fromLog).queryByLabelText("What was reported")).toBeNull();
    await user.click(within(fromLog).getByRole("button", { name: /Sync: the request timed out/ }));
    expect(within(fromLog).getByText("What was reported — shown as text, never acted on as it stands")).toBeInTheDocument();
    expect(within(fromLog).getByLabelText("What was reported")).toHaveTextContent("ERROR sync: the request timed out after 30 s (attempt 3 of 3)");
    expect(within(fromLog).getByLabelText("What was reported")).toHaveClass("font-mono");

    // Done is folded away until asked for.
    const done = await section("Done");
    expect(within(done).queryByText("A crash on start")).toBeNull();
    await user.click(within(done).getByRole("button", { name: "Done · 3" }));
    expect(within(row("iss-merged")).getByText("Merged")).toBeInTheDocument();
    expect(within(row("iss-merged")).queryByRole("button", { name: "Try again" })).toBeNull();
    expect(within(row("iss-failed")).getByText("No fix")).toBeInTheDocument();
    expect(within(row("iss-failed")).getByText("The helper could not find where it happens.")).toBeInTheDocument();
    expect(within(row("iss-gone")).getByText("Dismissed")).toBeInTheDocument();
    await user.click(within(row("iss-gone")).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(of("issues.fix").at(-1)?.params).toEqual({ issue_id: "iss-gone" }));
  });

  it("says what stands in the way, in the engine's words", async () => {
    vi.mocked(env.engine.call).mockImplementation(((method: MethodName, params: never) => {
      const out = real(method, params);
      if (method !== "issues.list") return out;
      return (out as Promise<object>).then((r) => ({ ...r, github_problem: "The GitHub CLI is not signed in. Run gh auth login.", fix_problem: "Open the project's Main chat once before a fix can start." }));
    }) as typeof env.engine.call);
    open();
    // The test before this one may still have been reading: its late answer would count as read.
    await waitFor(() => expect(useIssuesStore.getState().byProject[NOTES]).toBeDefined());
    emitChanged(NOTES);
    expect(await screen.findByText("The GitHub CLI is not signed in. Run gh auth login.", undefined, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.getByText("Open the project's Main chat once before a fix can start.")).toBeInTheDocument();
  });

  it("starts a fix when asked", async () => {
    const { user } = open();
    await section("Inbox");
    await user.click(within(row(SEED_ISSUE_IDS.fromSomeone)).getByRole("button", { name: "Fix" }));
    await waitFor(() => expect(of("issues.fix")).toHaveLength(1));
    expect(of("issues.fix")[0]!.params).toEqual({ issue_id: SEED_ISSUE_IDS.fromSomeone });
    // The mock plays it through; the panel follows without being asked.
    await waitFor(() => expect(stored(SEED_ISSUE_IDS.fromSomeone).state).toBe("proposed"));
    const ready = await section("Fixes ready");
    await waitFor(() => expect(within(ready).getByText("Dates show in US format whatever the system says")).toBeInTheDocument());
  });

  it("dismisses a report, and stops one that is being worked on", async () => {
    const { user } = open();
    await section("Inbox");
    await user.click(within(row(SEED_ISSUE_IDS.fromLog)).getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(of("issues.dismiss").at(-1)?.params).toEqual({ issue_id: SEED_ISSUE_IDS.fromLog }));
    await user.click(within(row(SEED_ISSUE_IDS.fixing)).getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(of("issues.dismiss").at(-1)?.params).toEqual({ issue_id: SEED_ISSUE_IDS.fixing }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Working" })).toBeNull());
    expect(screen.getByRole("button", { name: "Done · 2" })).toBeInTheDocument();
  });

  it("asks before fixing a report the checker set aside, then says to fix it anyway", async () => {
    const { user } = open();
    await section("Inbox");
    await user.click(within(row(SEED_ISSUE_IDS.suspect)).getByRole("button", { name: "Fix anyway" }));
    const dialog = await screen.findByRole("dialog", { name: "Fix this report anyway?" });
    expect(dialog).toHaveTextContent(
      "The checker thinks this is not a plain fault report: It tells the reader what to do (change the deploy workflow, push without review) instead of describing a fault. Read what was reported before you go on. The helper is still told to treat it as a description only.",
    );
    // Nothing is sent until the person says so.
    expect(of("issues.fix")).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(of("issues.fix")).toHaveLength(0);

    await user.click(within(row(SEED_ISSUE_IDS.suspect)).getByRole("button", { name: "Fix anyway" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Fix anyway" }));
    await waitFor(() => expect(of("issues.fix")).toHaveLength(1));
    expect(of("issues.fix")[0]!.params).toEqual({ issue_id: SEED_ISSUE_IDS.suspect, anyway: true });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("merges a fix and shows what came of it", async () => {
    const { user } = open();
    const ready = await section("Fixes ready");
    await user.click(within(ready).getByRole("button", { name: "Merge" }));
    await waitFor(() => expect(of("issues.merge")).toHaveLength(1));
    expect(of("issues.merge")[0]!.params).toEqual({ issue_id: SEED_ISSUE_IDS.proposed });
    expect(await screen.findByText("Merged fix/issue-12-export-empty-title into your folder. Closed #12 on GitHub.")).toBeInTheDocument();
    // It is settled: no longer among the fixes that wait.
    await waitFor(() => expect(screen.queryByRole("region", { name: "Fixes ready" })).toBeNull());
    expect(screen.getByRole("button", { name: "Done · 1" })).toBeInTheDocument();
  });

  it("shows what the engine says when a merge does not go through, and keeps the fix", async () => {
    refuse["issues.merge"] = "The fix no longer applies: main has changed src/export/slug.ts since. Ask for it to be fixed again.";
    const { user } = open();
    const ready = await section("Fixes ready");
    await user.click(within(ready).getByRole("button", { name: "Merge" }));
    expect(await within(ready).findByRole("alert")).toHaveTextContent("The fix no longer applies: main has changed src/export/slug.ts since. Ask for it to be fixed again.");
    expect(within(ready).getByRole("button", { name: "Merge" })).toBeEnabled();
    expect(stored(SEED_ISSUE_IDS.proposed).state).toBe("proposed");
  });

  it("reads the list again when the engine says it changed, for its own project only", async () => {
    open();
    await section("Inbox");
    const before = of("issues.list").length;
    env.engine.data.issues.push(mockIssue(NOTES, { id: "iss-late", title: "The tray icon is missing on start", source: "log", self_reported: true, last_seen: Date.now() }));
    emitChanged(ACME);
    emitChanged(NOTES);
    expect(await screen.findByText("The tray icon is missing on start")).toBeInTheDocument();
    expect(of("issues.list").length).toBe(before + 1);
    expect(Object.keys(useIssuesStore.getState().byProject)).toEqual([NOTES]);
  });

  it("checks now, and says why when it can't", async () => {
    const { user } = open();
    await section("Inbox");
    await user.click(screen.getByRole("button", { name: "Check now" }));
    await waitFor(() => expect(of("issues.refresh")).toHaveLength(1));
    expect(of("issues.refresh")[0]!.params).toEqual({ project_id: NOTES });
    expect(await screen.findByText(/^Checked just now/)).toBeInTheDocument();

    refuse["issues.refresh"] = "GitHub did not answer. Try again in a moment.";
    await user.click(screen.getByRole("button", { name: "Check now" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("GitHub did not answer. Try again in a moment.");
  });

  it("goes to the project's setup, and shows how an app reports its own faults", async () => {
    const { user } = open();
    await section("Inbox");
    await user.click(screen.getByRole("button", { name: "How an app reports its own faults" }));
    const dialog = await screen.findByRole("dialog", { name: "How an app reports its own faults" });
    expect(await within(dialog).findByRole("heading", { name: "Reporting a fault from your own app" })).toBeInTheDocument();
    expect(of("issues.reporter")).toHaveLength(1);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    // The code blocks have a Copy of their own; the last one, in the footer, copies it all.
    await user.click(within(dialog).getAllByRole("button", { name: "Copy" }).at(-1)!);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining("# Reporting a fault from your own app")));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await user.click(screen.getByRole("button", { name: "Open the project's setup" }));
    expect(window.location.hash).toBe(`#/p/${NOTES}/setup`);
  });
});
