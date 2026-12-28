import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { setAway } from "@/lib/away";
import { PROJECT_IDS } from "@/lib/engine/mock";
import type { JobRun } from "@/protocol";
import { useProjectsStore } from "@/stores";
import { ProjectTile } from "@/features/sidebar/ProjectTile";
import { setupMockEngine } from "@/test/mockEngine";
import { JobsPanel } from "./JobsPanel";
import { ASLEEP, ASLEEP_RESET, fromTimeField, nextText, refusedSites, siteOf, timeField, whenText } from "./words";

let env: Awaited<ReturnType<typeof setupMockEngine>>;
const NOTES = PROJECT_IDS.notes;

beforeEach(async () => {
  env = await setupMockEngine();
  await waitFor(() => expect(useProjectsStore.getState().status).toBe("ready"));
});
afterEach(() => {
  setAway(false);
  env.stop();
});

function open() {
  const user = userEvent.setup();
  render(
    <TooltipProvider>
      <JobsPanel projectId={NOTES} />
    </TooltipProvider>,
  );
  return user;
}

const audit = { project_id: NOTES, name: "Audit", task: "Look.", days: [0, 1, 2, 3, 4, 5, 6], at_minute: 120, enabled: true, web: false, packages: false, review: true, sites: [], report: false };

function aRun(patch: Partial<JobRun>): JobRun {
  return { id: "r1", job_id: "j", project_id: NOTES, name: "Audit", state: "proposed", started_at: Date.now() - 600_000, ended_at: Date.now() - 60_000, late: false, refused: [], rounds: 0, used: [], limits: [], ...patch };
}

describe("the Jobs panel", () => {
  it("sets up a nightly security audit in two clicks, does it, and merges only when told", async () => {
    const user = open();
    await user.click(await screen.findByRole("button", { name: "Nightly security audit" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Name")).toHaveValue("Nightly security audit");
    expect(within(dialog).getByRole("checkbox", { name: /Look things up/ })).toBeChecked();
    expect(within(dialog).getByRole("checkbox", { name: /Install and update packages/ })).toBeChecked();
    expect(within(dialog).getByText(ASLEEP)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Sun" }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(env.engine.data.jobs).toHaveLength(1));
    const job = env.engine.data.jobs[0]!;
    expect(job).toMatchObject({ days: [0, 1, 2, 3, 4, 5], at_minute: 120, web: true, packages: true, review: true });
    expect(await screen.findByText(/Next: /)).toBeInTheDocument();
    expect(screen.getByText(ASLEEP)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Nightly security audit" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Do it now" }));
    const ready = await screen.findByRole("region", { name: "Ready for you" });
    expect(within(ready).getByText("Checked by a second agent")).toBeInTheDocument();
    expect(env.engine.data.jobRuns[0]!.state).toBe("proposed");
    await user.click(within(ready).getByRole("button", { name: "Merge" }));
    expect(await screen.findByText(/^Merged jobs\/nightly/)).toBeInTheDocument();
    expect(env.engine.data.jobRuns[0]!.state).toBe("merged");
  });

  it("is done with the subscription and model the person picks, and says what it used", async () => {
    const user = open();
    await user.click(await screen.findByRole("button", { name: "Nightly security audit" }));
    const dialog = await screen.findByRole("dialog");
    const pick = async (field: string, option: RegExp) => {
      await user.click(within(dialog).getByRole("combobox", { name: field }));
      await user.click(await screen.findByRole("option", { name: option }));
    };
    expect(within(dialog).queryByRole("combobox", { name: "Work: model" })).not.toBeInTheDocument();
    await pick("Work: subscription", /^Claude/);
    await pick("Work: model", /Haiku/);
    await pick("Check: subscription", /^Claude/);
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(env.engine.data.jobs).toHaveLength(1));
    const job = env.engine.data.jobs[0]!;
    expect(job.agent).toMatchObject({ provider_id: "claude", model: expect.stringMatching(/haiku/i) });
    expect(job.reviewer).toMatchObject({ provider_id: "claude", model: null });
    expect(await screen.findByText(/^With Claude.*Haiku/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Do it now" }));
    const ready = await screen.findByRole("region", { name: "Ready for you" });
    expect(within(ready).getByText(/^Used about 3% of the 5-hour limit and under 1% of the weekly limit \(Claude/)).toBeInTheDocument();
    expect(within(ready).getByText(/^Work: Claude.*Haiku.*k in/)).toBeInTheDocument();
    expect(screen.getByText(/^Last time it used about 3%/)).toBeInTheDocument();
  });

  it("is done just before the limit of its model resets, when the person wants that", async () => {
    const user = open();
    await user.click(await screen.findByRole("button", { name: "Nightly security audit" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("radio", { name: "Just before the limit resets" }));
    expect(await within(dialog).findByText(/^Claude Code's weekly limit resets .*27% used now\. The job starts /)).toBeInTheDocument();
    expect(within(dialog).getByText(ASLEEP_RESET)).toBeInTheDocument();
    // An agent that says nothing of its limit cannot be waited for.
    await user.click(within(dialog).getByRole("combobox", { name: "Work: subscription" }));
    await user.click(await screen.findByRole("option", { name: /^OpenCode/ }));
    expect(await within(dialog).findByText(/does not say when its weekly limit resets/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Save" })).toBeDisabled();
    await user.click(within(dialog).getByRole("combobox", { name: "Work: subscription" }));
    await user.click(await screen.findByRole("option", { name: /^Claude Code/ }));
    await user.click(within(dialog).getByRole("combobox", { name: "Start before the reset" }));
    await user.click(await screen.findByRole("option", { name: "3 hours before" }));
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Save" })).toBeEnabled());
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(env.engine.data.jobs).toHaveLength(1));
    expect(env.engine.data.jobs[0]).toMatchObject({ before_reset: 3, name: "Weekly security audit" });
    expect(await screen.findByText(/3 hours before the weekly limit resets/)).toBeInTheDocument();
    expect(screen.getByText(ASLEEP_RESET)).toBeInTheDocument();
  });

  it("shows a reviewer's doubts and what was refused", async () => {
    env.engine.data.jobRuns.push(aRun({ note: "Fixed it.", sound: false, review: "The login is broken now.", refused: ["npm publish"] }));
    const user = open();
    const ready = await screen.findByRole("region", { name: "Ready for you" });
    expect(within(ready).getByText("The second agent has doubts")).toBeInTheDocument();
    expect(within(ready).getByText("The login is broken now.")).toBeInTheDocument();
    await user.click(within(ready).getByText("1 thing it was not allowed to do"));
    expect(within(ready).getByText("npm publish")).toBeInTheDocument();
    await user.click(within(ready).getByRole("button", { name: "Set aside" }));
    await waitFor(() => expect(env.engine.data.jobRuns[0]!.state).toBe("dismissed"));
  });

  it("can just find something out: a report to read, with nothing to merge", async () => {
    const user = open();
    await user.click(await screen.findByRole("button", { name: "Your own job" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("radio", { name: "A report" }));
    expect(within(dialog).queryByRole("checkbox", { name: /second agent/ })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("checkbox", { name: /packages/ })).not.toBeInTheDocument();
    await user.type(within(dialog).getByLabelText("Name"), "New features");
    await user.type(within(dialog).getByLabelText("What to do"), "What is new?");
    await user.click(within(dialog).getByRole("checkbox", { name: /Look things up/ }));
    await user.type(within(dialog).getByLabelText("Another site it may open"), "https://claude.com/blog{Enter}");
    expect(within(dialog).getByRole("button", { name: "Remove claude.com" })).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(env.engine.data.jobs[0]).toMatchObject({ report: true, web: true, sites: ["claude.com"] }));

    await user.click(await screen.findByRole("button", { name: "Do it now" }));
    const ready = await screen.findByRole("region", { name: "Ready for you" });
    expect(within(ready).getByText("Two features are new this week.")).toBeInTheDocument();
    for (const name of ["Merge", "Set aside"]) expect(within(ready).queryByRole("button", { name })).not.toBeInTheDocument();
    expect(within(ready).queryByText(/second agent/)).not.toBeInTheDocument();
    // What it could not open is one click away for the next time.
    await user.click(within(ready).getByRole("button", { name: "Allow blog.google" }));
    await waitFor(() => expect(env.engine.data.jobs[0]!.sites).toEqual(["claude.com", "blog.google"]));
    await waitFor(() => expect(within(ready).queryByRole("button", { name: "Allow blog.google" })).not.toBeInTheDocument());
    await user.click(within(ready).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(env.engine.data.jobRuns[0]!.state).toBe("read"));
    expect(screen.queryByRole("region", { name: "Ready for you" })).not.toBeInTheDocument();
  });

  it("is switched off, and from another device it is only looked at", async () => {
    await env.engine.call("jobs.save", audit);
    const user = open();
    await user.click(await screen.findByRole("switch", { name: "Audit is on" }));
    // Nothing to warn of once no job is on.
    await waitFor(() => expect(screen.queryByText(ASLEEP)).not.toBeInTheDocument());
    await waitFor(() => expect(env.engine.data.jobs[0]).toMatchObject({ enabled: false, next_at: null, name: "Audit" }));
    setAway(true);
    await env.engine.call("jobs.run", { job_id: env.engine.data.jobs[0]!.id });
    await screen.findByRole("region", { name: "Ready for you" });
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New job" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Merge" })).toBeInTheDocument();
  });
});

describe("words", () => {
  it("reads sites as the engine does", () => {
    expect(siteOf(" https://Blog.Google/products?x ")).toBe("blog.google");
    for (const bad of ["", "com", "*.com", "127.0.0.1", "me@evil.example", "x.com:8443", ".com"]) expect(siteOf(bad)).toBeNull();
    expect(refusedSites(["open https://a.example.com/x", "open https://a.example.com/y", "open http://b.com/", "npm publish", "open https://www.ok.com/"], ["ok.com"])).toEqual(["a.example.com"]);
  });

  it("says when a job is done", () => {
    expect(whenText({ days: [6, 0, 1, 2, 3, 4, 5], at_minute: 0 })).toMatch(/^Every day at /);
    expect(whenText({ days: [0, 1, 2, 3, 4], at_minute: 0 })).toMatch(/^Weekdays at /);
    expect(whenText({ days: [3, 0], at_minute: 0 })).toMatch(/^Mon, Thu at /);
    const now = new Date(2026, 11, 22, 23, 0).getTime();
    expect(nextText(new Date(2026, 11, 22, 23, 30).getTime(), now)).toMatch(/^Next: today /);
    expect(nextText(new Date(2026, 11, 23, 2, 0).getTime(), now)).toMatch(/^Next: tomorrow /);
    expect(nextText(now - 1, now)).toBe("Starts as soon as it can");
    expect(nextText(null)).toBeNull();
    expect(timeField(125)).toBe("02:05");
    expect(fromTimeField("02:05")).toBe(125);
    expect(fromTimeField("")).toBeNull();
  });
});

describe("a project's tile", () => {
  it("is the project's own icon, follows it when it changes, and falls back to the letter", async () => {
    const real = env.engine.call.bind(env.engine);
    let picture: string | null = "data:image/png;base64,AAAA";
    env.engine.call = ((method: string, params: never) => (method === "projects.icon" ? Promise.resolve({ version: "x", data: picture }) : real(method as never, params))) as typeof env.engine.call;
    const at = (icon: string | null) => <ProjectTile project={{ id: "tile-test", name: "Acme", icon }} />;
    const { container, rerender } = render(at(null));
    expect(container).toHaveTextContent("A");
    rerender(at("v1"));
    await waitFor(() => expect(container.querySelector("img")).toHaveAttribute("src", "data:image/png;base64,AAAA"));
    picture = "data:image/png;base64,BBBB";
    rerender(at("v2"));
    await waitFor(() => expect(container.querySelector("img")).toHaveAttribute("src", "data:image/png;base64,BBBB"));
    rerender(at(null));
    expect(container.querySelector("img")).toBeNull();
    expect(container).toHaveTextContent("A");
  });
});
