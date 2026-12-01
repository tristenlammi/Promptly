// Promptly Projects with a crew, in the real page: an admin sets up a crew
// from a suggestion (an orchestrator and two builders on different models),
// asks for something, and watches. The fake model is scripted as all three:
// the orchestrator hands out two jobs and waits; builder A changes a file in
// its own copy and runs a slow command; builder B adds a note. Covered: the
// prompt to set a crew up and the suggestion to confirm, the one-off tool
// check, the crew column with a card per agent (its model, its colour, what
// it is doing now, its cost), the job lines changing in the conversation, an
// agent's own page (brief, steps, live output, changes in its copy,
// Re-brief, Hand to another model), that a copy's changes are not in the
// folder until they land, landing one at a time with the check run again on
// the combined work, the summary per job and the cost by model, and the
// phone layout.
//
// The computer is a stand-in (lib/fakeRunner.ts): the runner protocol with
// copies held in memory, no real disk or command. Set PROJECTS_SHOTS=<folder>
// to keep screenshots.
import fs from "node:fs";
import path from "node:path";

import { type APIResponse, type Page } from "@playwright/test";

import { expect, ready, stamp, test } from "../fixtures";
import { FakeRunner } from "../lib/fakeRunner";

const SHOTS = process.env.PROJECTS_SHOTS;
async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `crew-${name}.png`) });
}

async function bearer(page: Page): Promise<string> {
  const seen = page.waitForRequest((r) => !!r.headers()["authorization"] && r.url().includes("/api/"));
  await page.goto("/chat");
  await ready(page);
  return (await seen).headers()["authorization"];
}
const call = (page: Page, auth: string, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, data?: unknown): Promise<APIResponse> =>
  page.request.fetch(`/api${url}`, { method, headers: { Authorization: auth }, data });

const LEAD = "e2e-mock-tools";
const A = "e2e-mock-builder-a";
const B = "e2e-mock-builder-b";
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test("a crew: an orchestrator and two builders on different models, each in its own copy, landed one at a time", async ({ dana, alice }) => {
  test.setTimeout(300_000);
  const auth = await bearer(dana);
  const before = await (await call(dana, auth, "GET", "/admin/projects/settings")).json();
  expect((await call(dana, auth, "PATCH", "/admin/projects/settings", { enabled: true })).ok()).toBe(true);
  const providers = await (await call(dana, auth, "GET", "/models")).json();
  const mock = providers.find((p: { name: string }) => p.name === "E2E Mock");
  expect(mock, "the E2E Mock provider").toBeTruthy();

  const pc = new FakeRunner(`e2e crew PC ${stamp}`, "shop-site", {
    "README.md": "# Shop site\n\nA small shop.\n",
    "src/app.js": "export const x = 1;\n",
  });
  pc.commands["npm run slow"] = { out: ["painting...\n"], exit: 0, hold: true };
  pc.commands["npm test"] = { out: ["> test\n", "3 passed\n"], exit: 0 };

  const prices: [string, number, number][] = [
    [LEAD, 3, 15],
    [A, 0.3, 1],
    [B, 0.5, 2],
  ];
  const tidy = async () => {
    const mine = ((await (await call(dana, auth, "GET", "/projects")).json()).projects ?? []) as { id: string; name: string }[];
    for (const p of mine) if (p.name.startsWith("E2e crew")) await call(dana, auth, "DELETE", `/projects/${p.id}`);
    const runners = ((await (await call(dana, auth, "GET", "/projects/runners")).json()).runners ?? []) as { id: string; name: string }[];
    for (const r of runners) if (r.name.startsWith("e2e crew PC")) await call(dana, auth, "DELETE", `/projects/runners/${r.id}`);
  };
  try {
    await tidy();
    for (const [model, input, output] of prices) {
      expect((await call(dana, auth, "PUT", "/admin/usage/prices", { provider_id: mock.id, model_id: model, input_usd_per_mtok: input, output_usd_per_mtok: output })).ok()).toBe(true);
    }

    // A computer, and a project on it with one model to begin with.
    const started = await pc.askToPair();
    expect((await call(dana, auth, "POST", `/projects/runners/connect/code/${started.code}/approve`)).ok()).toBe(true);
    const runnerId = await pc.collect(started);
    await pc.up();
    const picked = await (await call(dana, auth, "POST", `/projects/runners/${runnerId}/pick-folder`)).json();
    const made = await call(dana, auth, "POST", "/projects", {
      name: `E2e crew ${stamp}`,
      runner_id: runnerId,
      folder_id: picked.folder.id,
      budget_micros: 20_000_000,
      model: { provider_id: mock.id, model_id: LEAD },
    });
    expect(made.status(), await made.text()).toBe(201);
    const projectId = (await made.json()).id as string;

    // Someone who isn't an admin has none of it.
    const aliceAuth = await (async () => {
      const seen = alice.waitForRequest((r) => !!r.headers()["authorization"] && r.url().includes("/api/"));
      await alice.goto("/chat");
      return (await seen).headers()["authorization"];
    })();
    expect((await call(alice, aliceAuth, "GET", `/projects/${projectId}/crew`)).status()).toBe(404);

    // The page offers a crew. Nothing is chosen until the owner confirms it.
    await dana.goto(`/projects/p/${projectId}`);
    await ready(dana);
    await expect(dana.getByTestId("crew-prompt")).toContainText("Put a crew on this project.");
    expect((await (await call(dana, auth, "GET", `/projects/${projectId}/crew`)).json()).has_crew).toBe(false);
    await dana.getByTestId("crew-prompt").getByRole("button", { name: "Simple setup" }).click();
    const picker = dana.getByTestId("crew-picker");
    await expect(picker.getByTestId("crew-suggestion")).toContainText("Nothing is chosen until you press the button");
    // What Promptly knows about each model: its price, whether it really uses tools.
    const rowA = picker.getByTestId("crew-model").filter({ hasText: "E2E Mock Builder A" });
    const rowB = picker.getByTestId("crew-model").filter({ hasText: "E2E Mock Builder B" });
    const rowLead = picker.getByTestId("crew-model").filter({ hasText: "E2E Mock Tools" });
    await expect(rowA).toContainText("$0.30 in / $1.00 out per million tokens");
    await expect(rowA).toContainText("Uses tools");
    // Its catalog doesn't say whether it uses tools: it is asked once, when the crew is saved (and the answer kept for this owner).
    await expect(rowB).toContainText(/Tool use not checked yet|Uses tools \(checked by Promptly\)/);
    await expect(picker.getByTestId("crew-model").filter({ hasText: "E2E Mock Chat" })).toContainText("Can't use tools: adviser only");
    // The suggestion: the project's own model orchestrates, the cheapest builds.
    await expect(rowLead.getByRole("button", { name: "Orchestrator" })).toHaveAttribute("aria-pressed", "true");
    await expect(rowA.getByRole("button", { name: "Builder" })).toHaveAttribute("aria-pressed", "true");
    // The suggested models are listed first; the ones that can't join are last, with why.
    await expect(picker.getByTestId("crew-model").first()).toContainText(/E2E Mock (Tools|Builder A)/);
    await dana.waitForTimeout(400);
    await shot(dana, "01-picker-suggestion");
    // A second builder on another model, with the owner's own note about it.
    await rowB.getByRole("button", { name: "Builder" }).click();
    // Each builder is one agent that does one job at a time: the form says how many there are on a model (one, to start).
    await expect(rowB.getByTestId("crew-count-builder").getByRole("combobox")).toHaveValue("1");
    await expect(rowB.getByLabel(/Use it for/)).toBeVisible();
    await rowB.getByLabel("Your note about this model").fill("Good at notes. Small context.");
    await rowB.scrollIntoViewIfNeeded();
    await shot(dana, "02-picker-two-builders");
    expect((await (await call(dana, auth, "GET", `/projects/${projectId}/crew`)).json()).has_crew).toBe(false);
    await picker.getByTestId("crew-save").click();
    await expect(dana.getByTestId("crew-picker")).toHaveCount(0, { timeout: 30_000 });
    await expect(dana.getByTestId("crew-prompt")).toHaveCount(0);
    const saved = await (await call(dana, auth, "GET", `/projects/${projectId}/crew`)).json();
    expect(saved.has_crew).toBe(true);
    expect(saved.members.filter((m: { role: string; fallback: boolean }) => m.role === "builder" && !m.fallback).map((m: { model_id: string }) => m.model_id).sort()).toEqual([A, B]);
    // Every member has a name of its own, made up when the owner gave none.
    expect(saved.members.filter((m: { role: string; fallback: boolean }) => m.role === "builder" && !m.fallback).map((m: { name: string }) => m.name).sort()).toEqual(["Builder 1", "Builder 2"]);
    expect(saved.max_at_once).toBe(8);
    // Its catalog didn't say whether it uses tools, so it was asked once, and it did.
    expect(saved.members.find((m: { model_id: string; role: string }) => m.model_id === B && m.role === "builder").tools).toBe("checked");
    await expect(dana.getByRole("button", { name: /E2E Mock Tools leads · 2 builders/ })).toBeVisible();

    // Ask. The orchestrator hands out two jobs; each builder is on its own model.
    await dana.locator("#proj-prompt").fill("projcrew: make x two and add a note about the crew");
    await dana.getByRole("button", { name: "Send" }).click();
    const turn = dana.getByTestId("turn").first();
    // The jobs are in the crew panel, not in the conversation: there, one slim line says how the crew is doing.
    const lines = dana.getByTestId("crew-column").getByTestId("job-line");
    await expect(lines).toHaveCount(2, { timeout: 30_000 });
    await expect(turn.getByTestId("job-line")).toHaveCount(0);
    await expect(turn.getByTestId("crew-status")).toHaveCount(1);
    await expect(turn.getByTestId("crew-status")).toContainText(/of 2 jobs landed/);
    // The work is one quiet line; opened, its groups of steps are in it.
    await turn.getByTestId("activity-toggle").click();
    await turn.getByTestId("steps-toggle").first().click();
    await expect(turn.getByText("Handed out 2 jobs")).toBeVisible();
    await turn.getByTestId("activity-toggle").click();
    await expect(lines.nth(0)).toContainText("Make x two");
    // Who has each job: the member's name, then the model it is on.
    await expect(lines.nth(0)).toContainText(/Builder \d · e2e-mock-builder-a/);
    await expect(lines.nth(1)).toContainText(/Builder \d · e2e-mock-builder-b/);
    // Builder B is quick: its job lands while A is still working in its copy.
    await expect(lines.nth(1)).toHaveAttribute("data-state", "landed", { timeout: 30_000 });
    await expect(lines.nth(1)).toContainText("landed · check passed");
    await expect(lines.nth(1).getByTestId("job-icon")).toHaveAttribute("title", /Promptly ran its check itself/);
    await expect(lines.nth(0)).toHaveAttribute("data-state", "running");
    expect(pc.files["notes/crew.txt"]).toContain("Builder B wrote this.");
    // A's change is in its copy only: the folder still has the old line.
    expect(pc.files["src/app.js"]).toBe("export const x = 1;\n");
    expect(Object.values(pc.copies).some((c) => c.files["src/app.js"] === "export const x = 2;\n")).toBe(true);

    // One row per job: its model, what it is doing right now and what it has cost. The map above lights the model at work.
    const cardA = lines.filter({ hasText: "e2e-mock-builder-a" });
    await expect(cardA.getByTestId("agent-now")).toContainText("Running npm run slow");
    await expect(dana.getByTestId("crew-column")).toContainText("Crew · 1 working");
    // The map is a tree when the panel is wide enough for it and a list when it is not: one member is lit in either.
    await expect(dana.locator('[data-testid="crew-map"] [data-role="builder"][data-busy="yes"], [data-testid="crew-map-list"] [data-testid="map-row"][data-busy="yes"]')).toHaveCount(1);
    await expect(turn.getByTestId("crew-status")).toContainText("1 of 2 jobs landed · 1 working");
    await shot(dana, "03-crew-working");

    // A job's detail, in the panel: its brief, each step, its command's output live, and what it changed in its copy.
    await cardA.click();
    await expect(dana.getByTestId("job-detail")).toBeVisible();
    const view = dana.getByTestId("crew-column").getByTestId("agent-view");
    await expect(view).toContainText("Builder · job 1");
    await expect(view.getByText("Wrote src/app.js")).toBeVisible();
    await expect(view.getByTestId("command-output")).toContainText("painting...");
    await expect(view.getByTestId("agent-changes")).toContainText("Changes in its copy (not in your folder yet)");
    await expect(view.getByTestId("agent-changes")).toContainText("src/app.js");
    await view.getByRole("button", { name: /Its brief/ }).click();
    await expect(view.getByTestId("agent-brief")).toContainText("crew-job-a: change x to 2 in src/app.js.");
    await expect(view.getByRole("button", { name: "Stop this job" })).toBeVisible();
    await expect(view.getByRole("button", { name: "Hand to another model" })).toBeVisible();
    await shot(dana, "04-agent-page");
    await view.getByTestId("agent-changes").getByRole("button", { name: /src\/app\.js/ }).click();
    await expect(dana.getByTestId("patch")).toContainText("+export const x = 2;");
    await dana.keyboard.press("Escape");
    // New instructions for this one agent: kept at once, read before its next step.
    await view.getByLabel(/Write to this agent/).fill("Keep the semicolon.");
    await view.getByRole("button", { name: "Send to this agent" }).click();
    await expect(view.getByTestId("sent-message")).toContainText("Keep the semicolon.");
    await expect(view.getByTestId("sent-message")).toContainText("From you, to this agent");
    // Handing it to another model is offered, with the crew's other members to choose from.
    await view.getByRole("button", { name: "Hand to another model" }).click();
    await expect(view.getByTestId("hand-over")).toContainText("a note of the work so far that Promptly writes from its own record");
    await expect(view.locator("#agent-hand")).toContainText("Builder 2");
    await view.getByRole("button", { name: "Hand to another model" }).click();

    // The slow command ends. A's work is brought up to the folder (B's note is under it now), checked again, and landed.
    pc.release();
    await expect(view.getByTestId("job-state").first()).toHaveAttribute("data-state", "landed", { timeout: 40_000 });
    await expect(view.getByTestId("agent-changes")).toContainText("What it landed in your folder");
    await expect(view.getByText("Promptly's check passed on this work combined with what landed before it.")).toBeVisible();
    await expect(view.getByRole("button", { name: "Stop this job" })).toHaveCount(0);
    expect(pc.files["src/app.js"]).toBe("export const x = 2;\n");
    expect(pc.landed.length).toBe(2);
    expect(Object.keys(pc.copies).length).toBe(0); // both copies were thrown away
    // Landing: save the folder, bring the copy up to it, check, write. Never the other way round.
    const ops = pc.asked.map((m) => m.op);
    expect(ops.lastIndexOf("copy.rebase")).toBeLessThan(ops.lastIndexOf("copy.land"));
    expect(ops.filter((o) => o === "copy.create").length).toBe(2);
    await shot(dana, "05-agent-landed");

    // Back to the list. In the conversation the result is Promptly's own, job by job, with what each model cost.
    await dana.getByTestId("job-back").click();
    const done = dana.getByTestId("turn").first();
    await expect(done).toHaveAttribute("data-status", "done", { timeout: 40_000 });
    await expect(done.getByTestId("summary")).toContainText("2 of 2 jobs landed");
    // The work is over: no crew line, and each job's record is a tap away under the summary.
    await expect(done.getByTestId("crew-status")).toHaveCount(0);
    await done.getByTestId("summary-cost").click();
    const jobs = done.getByTestId("summary-job");
    await expect(jobs).toHaveCount(2);
    await expect(jobs.nth(0)).toContainText("check passed on the combined work");
    await expect(jobs.nth(1)).toContainText("check passed");
    await expect(done.getByTestId("cost-by-model")).toContainText("e2e-mock-tools");
    await expect(done.getByTestId("cost-by-model")).toContainText("e2e-mock-builder-a");
    await expect(done.getByTestId("cost-by-model")).toContainText("e2e-mock-builder-b");
    await expect(done.getByTestId("changes")).toContainText("2 files changed");
    // The orchestrator's own claim is its reply; the chips under it are Promptly's.
    await expect(done.getByTestId("closing-words")).toHaveAttribute("title", /The orchestrator's own words: Promptly didn't check them/);
    await expect(done.getByTestId("closing-words")).toContainText("It all works perfectly, trust me.");
    await done.getByTestId("summary").scrollIntoViewIfNeeded();
    await shot(dana, "06-done-summary");

    // The same crew on the map (Advanced): the orchestrator on top, its members under it, a place to add under each builder.
    await dana.getByTestId("crew-column").getByRole("button", { name: "Change the crew" }).click();
    await dana.getByTestId("crew-mode-advanced").click();
    const map = dana.getByTestId("crew-builder");
    await expect(map.getByTestId("build-node")).toHaveCount(4);
    await expect(map.getByTestId("map-add").first()).toBeVisible();
    // A node's main line is the member's name; its model is under it.
    await expect(map.getByTestId("build-node").first().getByTestId("node-name")).toHaveText("Orchestrator");
    await expect(map.getByTestId("build-node").first().getByTestId("node-model")).toContainText("E2E Mock Tools");
    await map.getByTestId("build-node").nth(1).click();
    await expect(map.getByTestId("node-editor").getByLabel("Name")).toHaveValue(/^(Builder|Scout) \d$/);
    await expect(map.getByTestId("node-editor").getByLabel(/Use it for/)).toBeVisible();
    await expect(map.getByTestId("node-editor")).toContainText("Your instructions for it");
    await expect(map.getByTestId("node-editor")).toContainText("they can't change its tools, budget or rules");
    await shot(dana, "10-crew-map");
    await map.getByRole("button", { name: "Cancel" }).click();
    await dana.getByTestId("crew-column").getByRole("button", { name: "Change the crew" }).click();
    await dana.getByTestId("crew-mode-simple").click();
    await dana.getByTestId("crew-picker").getByRole("button", { name: "Cancel" }).click();

    // On a phone: a Crew tab beside Chat, Files and History, and nothing wider than the screen.
    await dana.setViewportSize({ width: 390, height: 800 });
    await dana.reload(); // the app chooses its phone layout when it loads
    await expect(dana.getByTestId("turn").first().getByTestId("summary")).toBeVisible();
    expect(await fits(dana)).toBe(true);
    await dana.getByTestId("turn").first().getByTestId("summary-cost").click();
    await dana.getByTestId("turn").first().getByTestId("summary-jobs").scrollIntoViewIfNeeded();
    await shot(dana, "07-phone-summary");
    await dana.getByRole("tab", { name: "Crew" }).click();
    const phoneCards = dana.getByTestId("crew-column").getByTestId("job-line");
    // On a phone the jobs are in the Crew tab, with the same information.
    await expect(phoneCards).toHaveCount(2);
    await expect(phoneCards.first()).toContainText("landed · check passed");
    await expect(dana.getByTestId("crew-column")).toContainText("Crew · 2 landed");
    expect(await fits(dana)).toBe(true);
    await shot(dana, "08-phone-crew");
    await phoneCards.first().click();
    await expect(dana.getByTestId("agent-view")).toContainText("What it did, step by step");
    expect(await fits(dana)).toBe(true);
    await shot(dana, "09-phone-agent");
    await dana.getByTestId("job-back").click();
    // The picker at phone width, opened from the crew tab.
    await dana.getByRole("tab", { name: "Crew" }).click();
    await dana.getByRole("button", { name: "Change the crew" }).click();
    await expect(dana.getByTestId("crew-picker")).toContainText("Save the crew");
    await expect(dana.getByTestId("crew-picker").getByLabel("Your note about this model").last()).toHaveValue("Good at notes. Small context.");
    expect(await fits(dana)).toBe(true);
    await dana.waitForTimeout(400); // the sheet has finished opening
    await shot(dana, "10-phone-picker");
    await dana.keyboard.press("Escape");

    // No admin page shows any of it.
    expect((await call(dana, auth, "GET", `/admin/projects/${projectId}/crew`)).status()).toBe(404);
  } finally {
    pc.down();
    await tidy();
    for (const [model] of prices) await call(dana, auth, "DELETE", `/admin/usage/prices/${mock.id}/${model}`);
    await call(dana, auth, "PATCH", "/admin/projects/settings", { enabled: before.enabled === true });
  }
});
