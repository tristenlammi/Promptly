// Promptly Projects: decisions the AI asks its owner for, in the real page.
//
// The fake model is scripted as an orchestrator that asks ("projdecide"): two
// decisions in one call, then two jobs at once. Promptly itself refuses the
// job that waits for the first decision and starts the other, whose builder
// runs a slow command. Covered: a card per decision in the conversation where
// it was asked (title, question, an option per button with what it leads to,
// the recommendation, "Something else"), the bar pinned above the message box
// that stays in view while the builder's output streams, the count in the tab
// title and on the project in the list, the notification, one job blocked and
// one carrying on, the prompt "waiting on you" once nothing more may be done,
// both answers sent together from the bar (an option and the owner's own
// words), the cards collapsing to the choice, the blocked job starting by
// itself, an answer changed afterwards, the decisions log, the chat staying a
// conversation (no job block, one slim crew line, markdown drawn), where the
// folder is, and the phone layout.
//
// The computer is a stand-in (lib/fakeRunner.ts). Set PROJECTS_SHOTS=<folder>
// to keep screenshots (dec-*.png, chat-*.png).
import fs from "node:fs";
import path from "node:path";

import { type APIResponse, type Page } from "@playwright/test";

import { expect, ready, stamp, test } from "../fixtures";
import { FakeRunner } from "../lib/fakeRunner";

const SHOTS = process.env.PROJECTS_SHOTS;
async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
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
const WHERE = "C:\\Users\\dana\\Documents\\Work\\Clients\\Acme\\Websites\\PROJECT TEST";
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test("decisions: two asked, one job waits and one carries on, the bar stays put, the answers start the rest", async ({ dana, alice }) => {
  test.setTimeout(300_000);
  const auth = await bearer(dana);
  const before = await (await call(dana, auth, "GET", "/admin/projects/settings")).json();
  expect((await call(dana, auth, "PATCH", "/admin/projects/settings", { enabled: true })).ok()).toBe(true);
  const providers = await (await call(dana, auth, "GET", "/models")).json();
  const mock = providers.find((p: { name: string }) => p.name === "E2E Mock");
  expect(mock, "the E2E Mock provider").toBeTruthy();

  const pc = new FakeRunner(`e2e decide PC ${stamp}`, "PROJECT TEST", { "README.md": "# Shop site\n", "src/app.js": "export const x = 1;\n" });
  pc.folderPath = WHERE;
  pc.commands["npm run slow"] = { out: ["painting...\n"], exit: 0, hold: true };
  pc.commands["npm test"] = { out: ["3 passed\n"], exit: 0 };
  const prices: [string, number, number][] = [
    [LEAD, 3, 15],
    [A, 0.3, 1],
    [B, 0.5, 2],
  ];
  const tidy = async () => {
    const mine = ((await (await call(dana, auth, "GET", "/projects")).json()).projects ?? []) as { id: string; name: string }[];
    for (const p of mine) if (p.name.startsWith("E2e decide")) await call(dana, auth, "DELETE", `/projects/${p.id}`);
    const runners = ((await (await call(dana, auth, "GET", "/projects/runners")).json()).runners ?? []) as { id: string; name: string }[];
    for (const r of runners) if (r.name.startsWith("e2e decide PC")) await call(dana, auth, "DELETE", `/projects/runners/${r.id}`);
  };
  try {
    await tidy();
    for (const [model, input, output] of prices) {
      expect((await call(dana, auth, "PUT", "/admin/usage/prices", { provider_id: mock.id, model_id: model, input_usd_per_mtok: input, output_usd_per_mtok: output })).ok()).toBe(true);
    }
    const started = await pc.askToPair();
    expect((await call(dana, auth, "POST", `/projects/runners/connect/code/${started.code}/approve`)).ok()).toBe(true);
    const runnerId = await pc.collect(started);
    await pc.up();
    const picked = await (await call(dana, auth, "POST", `/projects/runners/${runnerId}/pick-folder`)).json();
    // The computer said where the folder is. It is text for its owner; the folder is still named by its id.
    expect(picked.folder.path).toBe(WHERE);
    const name = `E2e decide ${stamp}`;
    const made = await call(dana, auth, "POST", "/projects", { name, runner_id: runnerId, folder_id: picked.folder.id, budget_micros: 20_000_000, model: { provider_id: mock.id, model_id: LEAD } });
    expect(made.status(), await made.text()).toBe(201);
    const projectId = (await made.json()).id as string;
    const member = (role: string, model_id: string) => ({ role, provider_id: mock.id, model_id, fallback: false, note: "" });
    const crew = await call(dana, auth, "PUT", `/projects/${projectId}/crew`, { members: [member("orchestrator", LEAD), member("builder", A), member("builder", B)] });
    expect(crew.status(), await crew.text()).toBe(200);

    await dana.goto(`/projects/p/${projectId}`);
    await ready(dana);
    // Where the project lives, in the title area: the full path, shortened in the middle, whole on hover and on a tap.
    const where = dana.getByTestId("folder-where").first();
    await expect(where.getByTestId("folder-path")).toHaveAttribute("title", WHERE);
    await expect(where.getByTestId("folder-path")).toContainText("…");
    await expect(where.getByTestId("folder-path")).toContainText("PROJECT TEST");
    await expect(where).toContainText(`on ${pc.name}`);
    await where.getByTestId("folder-path").click();
    await expect(where.getByTestId("folder-path")).toHaveText(WHERE);
    await where.getByTestId("folder-path").click();
    await expect(dana.getByTestId("decision-bar")).toHaveCount(0);

    await dana.locator("#proj-prompt").fill("projdecide: make x two and add a note about the crew");
    await dana.getByRole("button", { name: "Send" }).click();
    const turn = dana.getByTestId("turn").first();

    // Two decisions, as cards in the conversation where they were asked.
    const cards = turn.getByTestId("decision-card");
    await expect(cards).toHaveCount(2, { timeout: 30_000 });
    await expect(cards.nth(0)).toHaveAttribute("data-status", "open");
    await expect(cards.nth(0)).toContainText("Decision 1");
    await expect(cards.nth(0)).toContainText("Where the note goes");
    await expect(cards.nth(0)).toContainText("The crew's note needs a home. Which folder should it live in?");
    const options = cards.nth(0).getByTestId("decision-option");
    await expect(options).toHaveCount(2);
    await expect(options.nth(0)).toContainText("notes/");
    await expect(options.nth(0)).toContainText("A notes folder at the top of the project.");
    await expect(options.nth(0).getByTestId("recommended")).toHaveText("Recommended");
    await expect(options.nth(1).getByTestId("recommended")).toHaveCount(0);
    await expect(cards.nth(0).getByTestId("decision-other")).toHaveText("Something else");
    await expect(cards.nth(0)).toContainText("Waiting for this: the job that writes the note. The rest goes on.");
    // The recommendation is tagged in the brand's terracotta.
    expect(await options.nth(0).getByTestId("recommended").evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(217, 119, 87)");

    // The bar pinned above the message box, and the count in the browser tab.
    const bar = dana.getByTestId("decision-bar");
    await expect(bar.getByTestId("decision-count")).toHaveText("2 decisions waiting");
    await expect(bar.getByTestId("decision-step")).toHaveText("1 of 2");
    await expect(bar.getByTestId("decision-send")).toHaveText("Answer all");
    await expect(bar.getByTestId("decision-send")).toBeDisabled();
    await expect(dana).toHaveTitle(`(2) ${name}`);

    // One job carries on (its builder is running a command); the one that waits for decision 1 was not started.
    const lines = dana.getByTestId("crew-column").getByTestId("job-line");
    await expect(lines).toHaveCount(1, { timeout: 30_000 });
    await expect(lines.nth(0)).toContainText("Make x two");
    const cardA = dana.getByTestId("crew-column").getByTestId("agent-card").filter({ hasText: A });
    await expect(cardA.getByTestId("agent-now")).toContainText("Running npm run slow", { timeout: 30_000 });
    const jobs = async () => (await (await call(dana, auth, "GET", `/projects/turns/${await turnId()}/jobs`)).json()).jobs as { title: string; state: string }[];
    const turnId = async () => ((await (await call(dana, auth, "GET", `/projects/${projectId}/history`)).json()).turns as { id: string }[])[0].id;
    expect((await jobs()).map((j) => j.title)).toEqual(["Make x two"]);
    const steps = (await (await call(dana, auth, "GET", `/projects/turns/${await turnId()}`)).json()).steps as { kind: string; payload: { name?: string; data?: { not_started?: { title: string; why: string }[] } } }[];
    const refused = steps.find((s) => s.kind === "result" && s.payload.name === "start_jobs")?.payload.data?.not_started ?? [];
    expect(refused.map((r) => r.title)).toEqual(["Add a note about the crew"]);
    expect(refused[0].why).toContain("decision 1 ('Where the note goes')");
    expect(pc.files["notes/crew.txt"]).toBeUndefined();

    // The conversation is a conversation: no block of jobs in it, one slim line for the crew, the steps folded away.
    await expect(turn.getByTestId("job-line")).toHaveCount(0);
    await expect(turn.getByTestId("crew-status")).toHaveCount(1);
    await expect(turn.getByTestId("crew-status")).toContainText("0 of 1 job landed · 1 working");
    await expect(turn.getByTestId("step")).toHaveCount(0);
    // A message sent while it works does not bring a block of jobs with it, nor a second crew line.
    await dana.locator("#proj-prompt").fill("how's it going");
    await dana.getByRole("button", { name: "Send" }).click();
    await expect(turn.getByTestId("sent-message")).toContainText("how's it going");
    await expect(turn.getByTestId("crew-status")).toHaveCount(1);
    await expect(turn.getByTestId("job-line")).toHaveCount(0);

    // The builder's output is streaming on its own page meanwhile; here the bar has not moved, wherever the conversation is scrolled.
    await dana.getByTestId("conversation").evaluate((el) => el.scrollTo({ top: 0 }));
    await expect(bar).toBeInViewport({ ratio: 1 });
    await dana.getByTestId("conversation").evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
    await expect(bar).toBeInViewport({ ratio: 1 });
    await expect(cardA.getByTestId("agent-now")).toContainText("Running npm run slow");
    await shot(dana, "dec-01-two-decisions-bar-pinned");
    await cards.nth(0).scrollIntoViewIfNeeded();
    await shot(dana, "dec-02-cards-in-the-conversation");
    await shot(dana, "chat-02-crew-one-slim-line");

    // Someone else has none of it, and the project in the list says what is waiting.
    const aliceAuth = await (async () => {
      const seen = alice.waitForRequest((r) => !!r.headers()["authorization"] && r.url().includes("/api/"));
      await alice.goto("/chat");
      return (await seen).headers()["authorization"];
    })();
    expect((await call(alice, aliceAuth, "GET", `/projects/${projectId}/asks`)).status()).toBe(404);
    const open = (await (await call(dana, auth, "GET", `/projects/${projectId}/asks`)).json()).asks as { id: string; n: number }[];
    expect((await call(alice, aliceAuth, "POST", `/projects/${projectId}/asks/answer`, { answers: [{ id: open[0].id, option: 0 }] })).status()).toBe(404);
    await dana.goto("/projects");
    const badge = dana.getByTestId("decision-badge");
    await expect(badge).toHaveText("2 decisions waiting");
    await expect(dana).toHaveTitle("(2) Projects");
    await shot(dana, "dec-03-badge-in-the-list");
    // A notification went to the owner's devices through the app's own inbox and push.
    const inbox = ((await (await call(dana, auth, "GET", "/notifications/inbox")).json()).items ?? []) as { title: string; body: string; url: string | null }[];
    const told = inbox.find((n) => (n.url ?? "").includes(projectId));
    expect(told, "a notification about the decisions").toBeTruthy();
    expect(told?.title).toContain("2 decisions are waiting for you");
    await badge.click();
    await ready(dana);
    await expect(dana.getByTestId("decision-bar").getByTestId("decision-count")).toHaveText("2 decisions waiting");

    // The free job ends. Nothing more may be done without an answer: the prompt waits on the owner, and says for what.
    pc.release();
    await expect(dana.getByTestId("crew-column").getByTestId("job-line").first()).toHaveAttribute("data-state", "landed", { timeout: 40_000 });
    expect(pc.files["src/app.js"]).toBe("export const x = 2;\n");
    const waitingBox = dana.getByTestId("turn").first().getByTestId("paused");
    await expect(waitingBox).toHaveAttribute("data-reason", "decision", { timeout: 30_000 });
    await expect(waitingBox).toContainText("Waiting on you");
    await expect(waitingBox).toContainText("Where the note goes");
    await expect(waitingBox).toContainText("Nothing is being spent while it waits.");
    await expect(waitingBox.getByRole("button", { name: "Continue" })).toHaveCount(0);
    await expect(dana.getByTestId("steer-hint")).toContainText("It is waiting on you.");
    await waitingBox.scrollIntoViewIfNeeded();
    await shot(dana, "dec-04-waiting-on-you");
    const spentWaiting = (await (await call(dana, auth, "GET", `/projects/${projectId}`)).json()).spent_micros as number;

    // On a phone: the bar is above the message box there too, and nothing is wider than the screen.
    await dana.setViewportSize({ width: 390, height: 800 });
    await dana.reload(); // the app chooses its phone layout when it loads
    const phoneBar = dana.getByTestId("decision-bar");
    await expect(phoneBar.getByTestId("decision-count")).toHaveText("2 decisions waiting");
    await expect(dana.getByRole("tab", { name: "Chat (2)" })).toBeVisible();
    expect(await fits(dana)).toBe(true);
    await expect(phoneBar).toBeInViewport();
    await shot(dana, "dec-05-phone-bar");
    // The jobs are a tab away, with the same information.
    await dana.getByRole("tab", { name: "Crew" }).click();
    await expect(dana.getByTestId("crew-column").getByTestId("job-line")).toHaveCount(1);
    await expect(dana.getByTestId("crew-column").getByTestId("job-line").first()).toContainText("Landed in your folder.");
    expect(await fits(dana)).toBe(true);
    await shot(dana, "chat-03-phone-crew-tab");
    await dana.getByRole("tab", { name: "Chat (2)" }).click();

    // Step through them like a short form: an option for the first (which moves on), own words for the second, one send.
    await phoneBar.getByTestId("decision-option").nth(1).click();
    await expect(phoneBar.getByTestId("decision-step")).toHaveText("2 of 2");
    await expect(phoneBar.getByTestId("decision-title")).toHaveText("Keep the old value in a comment");
    await expect(phoneBar.getByTestId("decision-send")).toHaveText("Send 1 of 2 answers");
    await phoneBar.getByTestId("decision-other").click();
    await phoneBar.getByTestId("decision-own-words").fill("Only where the value is surprising");
    await expect(phoneBar.getByTestId("decision-send")).toHaveText("Answer all");
    await phoneBar.getByRole("button", { name: "Previous decision" }).click();
    await expect(phoneBar.getByTestId("decision-title")).toHaveText("Where the note goes");
    await expect(phoneBar.getByTestId("decision-option").nth(1)).toHaveAttribute("aria-pressed", "true");
    await shot(dana, "dec-06-phone-answering");
    expect((await (await call(dana, auth, "GET", `/projects/${projectId}`)).json()).spent_micros).toBe(spentWaiting); // nothing was spent while it waited
    await phoneBar.getByTestId("decision-send").click();

    // The bar goes, the cards close to the choice, and the work carries on by itself: the job that waited starts.
    await expect(dana.getByTestId("decision-bar")).toHaveCount(0, { timeout: 20_000 });
    await expect(dana).toHaveTitle(name);
    const after = dana.getByTestId("turn").first();
    const closed = after.getByTestId("decision-card");
    await expect(closed.nth(0)).toHaveAttribute("data-status", "answered");
    await expect(closed.nth(0).getByTestId("decision-answer")).toHaveText("docs/");
    await expect(closed.nth(1).getByTestId("decision-answer")).toHaveText("Only where the value is surprising");
    await expect(after).toHaveAttribute("data-status", "done", { timeout: 60_000 });
    expect((await jobs()).map((j) => [j.title, j.state])).toEqual([
      ["Make x two", "landed"],
      ["Add a note about the crew", "landed"],
    ]);
    expect(pc.files["notes/crew.txt"]).toContain("Builder B wrote this.");
    // The AI was given the question and the answer, as the owner's.
    const all = (await (await call(dana, auth, "GET", `/projects/turns/${await turnId()}`)).json()).steps as { kind: string; payload: { text?: string; from?: string } }[];
    const given = all.find((s) => s.kind === "steer" && s.payload.from === "decision")?.payload.text ?? "";
    expect(given).toContain("Decision 1, 'Where the note goes': the owner chose \"docs/\"");
    expect(given).toContain("the owner answered in their own words: \"Only where the value is surprising\"");
    await closed.nth(0).scrollIntoViewIfNeeded();
    await shot(dana, "dec-07-phone-answered-cards");

    // Back on a wide screen: the summary, with what the orchestrator wrote drawn as markdown and never as HTML.
    await dana.setViewportSize({ width: 1366, height: 860 });
    await dana.reload();
    await ready(dana);
    const done = dana.getByTestId("turn").first();
    await expect(done.getByTestId("summary")).toContainText("2 of 2 jobs landed");
    const said = done.getByTestId("closing-words");
    await expect(said.locator("strong")).toHaveText("Both jobs");
    await expect(said.locator("code")).toHaveText("notes/crew.txt");
    await expect(said.locator("li")).toHaveCount(2);
    await expect(said).not.toContainText("**");
    await expect(said.locator("img")).toHaveCount(0);
    await expect(said).toContainText("<img src=x onerror=alert(1)>");
    // No block of jobs in the conversation; they are in the crew panel, each with what it was asked and what showed it.
    await expect(done.getByTestId("job-line")).toHaveCount(0);
    await expect(done.getByTestId("crew-status")).toHaveCount(0);
    const panel = dana.getByTestId("crew-column").getByTestId("job-line");
    await expect(panel).toHaveCount(2);
    await expect(panel.nth(1)).toContainText("Add a note about the crew");
    await expect(panel.nth(1)).toContainText(B);
    await expect(panel.nth(1)).toContainText("Landed in your folder.");
    await said.scrollIntoViewIfNeeded();
    await shot(dana, "chat-04-clean-conversation-markdown");

    // The answers are in the project's decisions log, for later prompts.
    const memory = (await (await call(dana, auth, "GET", `/projects/${projectId}/memory`)).json()).decisions as { text: string; struck: boolean }[];
    expect(memory.map((d) => d.text)).toContain("Where the note goes: docs/ (the owner's decision)");
    // An answer can be changed afterwards. It tells the AI and the log; it undoes nothing.
    await done.getByTestId("decision-card").nth(0).getByRole("button", { name: "Change" }).click();
    await expect(done.getByTestId("decision-card").nth(0)).toContainText("It does not undo work already done on the old one.");
    await done.getByTestId("decision-card").nth(0).getByTestId("decision-option").nth(0).click();
    await expect(done.getByTestId("decision-card").nth(0).getByTestId("decision-answer")).toHaveText("notes/ · you changed this", { timeout: 15_000 });
    const log = (await (await call(dana, auth, "GET", `/projects/${projectId}/memory`)).json()).decisions as { text: string; struck: boolean }[];
    expect(log.find((d) => d.text === "Where the note goes: notes/ (the owner's decision)")?.struck).toBe(false);
    expect(log.find((d) => d.text === "Where the note goes: docs/ (the owner's decision)")?.struck).toBe(true);
    expect(pc.files["notes/crew.txt"]).toContain("Builder B wrote this."); // nothing was undone
    await done.getByTestId("decision-card").nth(0).scrollIntoViewIfNeeded();
    await shot(dana, "dec-08-answer-changed");

    // The setting that answers for the owner is off unless they turn it on.
    await dana.getByTestId("open-settings").click();
    const settings = dana.getByTestId("project-settings");
    await expect(settings.getByTestId("default-on")).not.toBeChecked();
    await expect(settings).toContainText("minutes, go with the recommended option.");
    await settings.getByTestId("default-on").click(); // it shows as on once the server has it
    await expect(settings.getByTestId("default-on")).toBeChecked();
    await expect.poll(async () => (await (await call(dana, auth, "GET", `/projects/${projectId}`)).json()).decision_default_minutes).toBe(30);
    await settings.getByTestId("default-on").scrollIntoViewIfNeeded();
    await shot(dana, "dec-09-settings-go-with-recommended");
    await settings.getByTestId("default-on").click();
    await expect.poll(async () => (await (await call(dana, auth, "GET", `/projects/${projectId}`)).json()).decision_default_minutes).toBeNull();
    await dana.keyboard.press("Escape");
  } finally {
    pc.release();
    pc.down();
    await tidy();
    for (const [model] of prices) await call(dana, auth, "DELETE", `/admin/usage/prices/${mock.id}/${model}`);
    await call(dana, auth, "PATCH", "/admin/projects/settings", { enabled: before.enabled === true });
  }
});
