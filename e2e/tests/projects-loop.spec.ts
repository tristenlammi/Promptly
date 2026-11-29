// Promptly Projects in the real page: an admin connects a computer (a
// stand-in, lib/fakeRunner.ts: the runner protocol, a folder held in memory,
// no real disk or command), makes a project with a budget, and asks for
// something. The fake model is scripted to read a file, write one and run
// the tests. Covered: the budget question and raising it, each step and a
// command's output live, the check Promptly runs itself and its evidence,
// what changed, reloading in the middle of a run, Stop, the computer going
// away and coming back, rewind and undo, and the phone layout. Also: a folder
// chosen late on the computer (the page keeps waiting and picks it up), a
// folder chosen earlier used without the window, a sandbox that can't start
// (its reason under Details, and "nothing was changed"), and moving the
// project to another computer. Then, at
// phone width: the smallest budget and its reason, a check found in the
// folder and chosen with one tap, a message sent while it works, the pause
// for going in circles, a check for one request, and a hidden secret.
//
// Projects is off by default and for admins only, so the spec turns it on
// (and puts the switch back), and prices the fake model (a model with no
// price can't work under a budget). Set PROJECTS_SHOTS=<folder> to keep
// screenshots of each state.
import fs from "node:fs";
import path from "node:path";

import { type APIResponse, type Page } from "@playwright/test";

import { expect, ready, stamp, test } from "../fixtures";
import { FakeRunner } from "../lib/fakeRunner";

const SHOTS = process.env.PROJECTS_SHOTS;
async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `loop2-${name}.png`) });
}

async function bearer(page: Page): Promise<string> {
  const seen = page.waitForRequest((r) => !!r.headers()["authorization"] && r.url().includes("/api/"));
  await page.goto("/chat");
  await ready(page);
  return (await seen).headers()["authorization"];
}
const call = (page: Page, auth: string, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, data?: unknown): Promise<APIResponse> =>
  page.request.fetch(`/api${url}`, { method, headers: { Authorization: auth }, data });

const MODEL = "e2e-mock-tools";
// Where the stand-in computer says its folder is (text for the owner; nothing is addressed by it).
const FOLDER_PATH = "C:\\Users\\dana\\Documents\\Work\\Clients\\Acme\\Websites\\shop-site";

test("an admin works in a project: budget, live steps, the check, changes, stop, away, rewind, phone, steering, stuck, secrets", async ({ dana, alice }) => {
  test.setTimeout(360_000);
  const auth = await bearer(dana);
  const before = await (await call(dana, auth, "GET", "/admin/projects/settings")).json();
  expect((await call(dana, auth, "PATCH", "/admin/projects/settings", { enabled: true })).ok()).toBe(true);
  const providers = await (await call(dana, auth, "GET", "/models")).json();
  const mock = providers.find((p: { name: string }) => p.name === "E2E Mock");
  expect(mock, "the E2E Mock provider").toBeTruthy();

  const SECRET = "abcd1234efgh5678";
  const pc = new FakeRunner(`e2e PC ${stamp}`, "shop-site", {
    "README.md": "# Shop site\n\nA small shop.\n",
    "src/app.js": "export const x = 1;\n",
    "package.json": JSON.stringify({ name: "shop-site", scripts: { test: "vitest run", lint: "eslint ." } }),
    ".env": `SHOP_NAME=shop\nAPI_KEY=${SECRET}\n`,
  });
  pc.folderPath = FOLDER_PATH;
  pc.commands["npm run slow"] = { out: ["painting...\n"], exit: 0, hold: true };
  pc.commands["npm run broken"] = { out: ["boom: cannot find module\n"], exit: 1 };
  pc.commands["npm test"] = { out: ["> test\n", "3 passed\n"], exit: 0 };
  pc.commands["npm run check"] = { out: ["checking...\n", "all good\n"], exit: 0 };
  pc.commands["npm run watch"] = { out: ["watching for changes...\n"], exit: 0, hang: true };

  const tidy = async () => {
    const mine = ((await (await call(dana, auth, "GET", "/projects")).json()).projects ?? []) as { id: string; name: string }[];
    for (const p of mine) if (p.name.startsWith("E2e shop")) await call(dana, auth, "DELETE", `/projects/${p.id}`);
    const runners = ((await (await call(dana, auth, "GET", "/projects/runners")).json()).runners ?? []) as { id: string; name: string }[];
    for (const r of runners) if (r.name.startsWith("e2e PC")) await call(dana, auth, "DELETE", `/projects/runners/${r.id}`);
  };
  try {
    await tidy(); // an earlier run that stopped halfway
    expect((await call(dana, auth, "PUT", "/admin/usage/prices", { provider_id: mock.id, model_id: MODEL, input_usd_per_mtok: 1, output_usd_per_mtok: 2 })).ok()).toBe(true);

    // Someone who isn't an admin has no Projects at all.
    const aliceAuth = (await (async () => {
      const seen = alice.waitForRequest((r) => !!r.headers()["authorization"] && r.url().includes("/api/"));
      await alice.goto("/chat");
      return (await seen).headers()["authorization"];
    })());
    expect((await call(alice, aliceAuth, "GET", "/projects")).status()).toBe(404);

    // The computer shows a code; the admin allows it; it dials in.
    const started = await pc.askToPair();
    expect((await call(dana, auth, "POST", `/projects/runners/connect/code/${started.code}/approve`)).ok()).toBe(true);
    await pc.collect(started);
    await pc.up();

    // A new project: computer, folder (chosen "on the computer"), name, model, and a budget.
    await dana.goto("/projects/new");
    await expect(dana.locator("#proj-computer")).toContainText(pc.name);
    await dana.locator("#proj-computer").selectOption({ label: `${pc.name} (connected)` });
    // The folder window is opened on the computer and nobody answers it for a while: the page says it is still
    // waiting, and when a folder is chosen there at last (the computer only names it), the page takes it.
    const chooser = dana.getByTestId("folder-chooser");
    pc.holdPicks = true;
    await chooser.getByRole("button", { name: "Choose folder" }).click();
    const waitingBox = dana.getByTestId("pick-waiting");
    await expect(waitingBox).toContainText(`A window has opened on ${pc.name}. Choose the folder there.`);
    await expect(waitingBox).toContainText("This page picks it up by itself");
    await expect(chooser.getByRole("button", { name: "Choose folder" })).toBeDisabled();
    await shot(dana, "00a-folder-still-waiting");
    await dana.reload(); // the wait survives a reload: nothing hangs on one request
    await dana.locator("#proj-computer").selectOption({ label: `${pc.name} (connected)` });
    await expect(dana.getByTestId("pick-waiting")).toBeVisible({ timeout: 15_000 });
    pc.chooseLate("late-site");
    await expect(dana.getByTestId("pick-waiting")).toHaveCount(0, { timeout: 15_000 });
    await expect(chooser.getByText("late-site", { exact: true })).toBeVisible();
    await expect(dana.locator("#proj-name")).toHaveValue("Late site");
    // Asking again and giving up: the window on the computer is told to close.
    await chooser.getByRole("button", { name: "Choose a different folder" }).click();
    await expect(dana.getByTestId("pick-waiting")).toBeVisible();
    await dana.getByTestId("pick-waiting").getByRole("button", { name: "Stop waiting" }).click();
    await expect(dana.getByTestId("pick-waiting")).toHaveCount(0);
    await expect.poll(() => pc.asked.filter((m) => m.op === "folder.pick").length).toBe(2);
    pc.holdPicks = false;
    // A folder chosen on that computer earlier is offered, and is used without the window.
    const knownFolders = dana.getByTestId("known-folders");
    await expect(knownFolders).toContainText(`Or use a folder already chosen on ${pc.name}:`);
    // Each is shown with where it is on that computer, when the computer said so (a late one from an older app: its name only).
    await expect(knownFolders.getByRole("button", { name: "shop-site" }).getByTestId("known-path")).toContainText("shop-site");
    await expect(knownFolders.getByRole("button", { name: "shop-site" })).toHaveAttribute("title", FOLDER_PATH);
    await expect(knownFolders.getByRole("button", { name: "late-site" }).getByTestId("known-path")).toHaveCount(0);
    await shot(dana, "00b-folders-already-chosen");
    await knownFolders.getByRole("button", { name: "shop-site" }).click();
    await expect(chooser.getByText("shop-site", { exact: true }).first()).toBeVisible();
    await expect(knownFolders.getByRole("button", { name: "late-site" })).toBeVisible();
    expect(pc.asked.filter((m) => m.op === "folder.pick").length).toBe(2);
    await dana.locator("#proj-name").fill(`E2e shop ${stamp}`);
    // A budget too small to do anything is refused, with the reason (worked out from the model's price).
    await dana.locator("#proj-new-model").selectOption({ label: "E2E Mock Tools (E2E Mock)" });
    await expect(dana.getByTestId("budget-floor")).toContainText("The smallest budget with this model is $0.23: about 10 steps of work at its price.");
    await dana.locator("#proj-budget").fill("0.01");
    await expect(dana.getByText("The budget needs to be at least $0.23.")).toBeVisible();
    await expect(dana.getByRole("button", { name: "Create project" })).toBeDisabled();
    await shot(dana, "00-smallest-budget");
    await dana.locator("#proj-budget").fill("0.25");
    await dana.getByRole("button", { name: "Create project" }).click();
    await expect(dana).toHaveURL(/\/projects\/p\/[0-9a-f-]+/);
    const projectId = /\/projects\/p\/([0-9a-f-]+)/.exec(dana.url())![1];
    await expect(dana.getByText("Ask for something to be done in shop-site")).toBeVisible();

    // No check yet: ones found in the folder's own files are offered. One tap saves one; nothing was set before that.
    // Under the message box there is one quiet line; the settings are behind it (and behind the gear).
    await expect(dana.getByTestId("setup-line")).toContainText("E2E Mock Tools");
    // A warning only when there is something to do about it: here, a link to add a check.
    await expect(dana.getByTestId("setup-check")).toHaveText("No check set: add one");
    await expect(dana.getByTestId("project-settings")).toHaveCount(0);
    await expect(dana.getByText("Move to another computer")).toHaveCount(0);
    await dana.getByTestId("setup-line").click();
    const settings = dana.getByTestId("project-settings");
    await expect(settings).toContainText("How Promptly checks the work");
    await expect(settings).toContainText("After each request, Promptly runs these commands itself, for example your tests.");
    await expect(settings).not.toContainText("Check commands");
    await expect(settings).not.toContainText("Move to another computer"); // behind Advanced: nobody needs it today
    const offered = settings.getByTestId("check-suggestions");
    await expect(offered).toContainText("Found in this project. Tap one to use it:");
    await expect(offered.getByRole("button", { name: "npm run lint" })).toBeVisible();
    expect((await (await call(dana, auth, "GET", `/projects/${projectId}`)).json()).check_commands).toEqual([]);
    await shot(dana, "01-empty-project-check-offered");
    await offered.getByRole("button", { name: "npm test" }).click();
    await expect(dana.getByTestId("check-suggestions")).toHaveCount(0);
    await expect(settings.locator("#proj-check")).toHaveValue("npm test");
    // Where the project lives is said in the settings too, as the computer told it.
    await expect(settings.getByTestId("setup-computer").getByTestId("folder-path")).toHaveAttribute("title", FOLDER_PATH);
    await shot(dana, "01b-project-settings");
    await dana.keyboard.press("Escape");
    await expect(dana.getByTestId("setup-line")).toContainText("E2E Mock Tools");
    await expect(dana.getByTestId("setup-check")).toHaveCount(0);
    // The title area says which folder this is: the full path on that computer (text, never a link), and it can be copied.
    const where = dana.getByTestId("folder-where").first();
    await expect(where.getByTestId("folder-path")).toHaveAttribute("title", FOLDER_PATH);
    // The computer's name is on hover (and in the settings), not on the line itself.
    await expect(where).toHaveAttribute("title", `On ${pc.name}`);
    await expect(where.getByTestId("folder-copy")).toBeVisible();
    await expect(where.locator("a")).toHaveCount(0);
    expect((await (await call(dana, auth, "GET", `/projects/${projectId}`)).json()).check_commands).toEqual(["npm test"]);
    expect(pc.asked.filter((m) => m.op === "view.file").map((m) => m.args?.path)).toEqual(["package.json"]);

    // Make the budget too small for even one step (it can be lowered, not created, that small): the run pauses and asks first.
    expect((await call(dana, auth, "PATCH", `/projects/${projectId}`, { budget_micros: 1000 })).ok()).toBe(true);
    const box = dana.locator("#proj-prompt");
    await box.fill("projloop: add a hello note and run the tests");
    await dana.getByRole("button", { name: "Send" }).click();
    const gate = dana.getByTestId("budget-gate");
    await expect(gate).toContainText("The budget is used up");
    await shot(dana, "02-budget-question");
    await gate.getByLabel("New budget (US dollars)").fill("5");
    await gate.getByRole("button", { name: "Raise the budget and carry on" }).click();

    // It carries on: each step shows, the command's output shows, and Promptly runs the check itself.
    const first = dana.getByTestId("turn").first();
    await expect(first.getByTestId("summary")).toHaveAttribute("data-state", "checked", { timeout: 30_000 });
    // The conversation stays a conversation: the step-by-step log is one line, and it opens.
    await expect(first.getByTestId("step")).toHaveCount(0);
    await expect(first.getByTestId("activity-toggle")).toContainText(/Worked for .* · \d+ steps/);
    await shot(dana, "chat-01-steps-folded");
    await first.getByTestId("activity-toggle").click();
    await expect(first.getByTestId("steps-toggle")).toContainText(/\d+ steps · 1 look, 1 change, 1 command, 1 check/);
    await first.getByTestId("steps-toggle").click();
    await expect(first.getByText("Read README.md")).toBeVisible();
    await expect(first.getByText("Wrote notes/hello.txt")).toBeVisible();
    await expect(first).toHaveAttribute("data-status", "done");
    await expect(first.getByTestId("summary")).toContainText("Checked: the check passed");
    await expect(first.getByTestId("summary")).toContainText("Check, run by Promptly: npm test · exit code 0");
    await expect(first.getByTestId("changes")).toContainText("1 file changed");
    await expect(first.getByTestId("changes")).toContainText("notes/hello.txt");
    // The model's own claim is its reply; the chips under it are Promptly's.
    await expect(first.getByTestId("closing-words")).toHaveAttribute("title", /The AI's own words: Promptly didn't check them/);
    await expect(first.getByTestId("summary-state")).toHaveText(/Check passed/);
    await expect(first.getByTestId("closing-words")).toContainText("They all pass, honest.");
    // What the AI wrote is drawn as markdown: bold is bold and code is code, not asterisks and backticks.
    await expect(first.getByTestId("closing-words").locator("strong")).toHaveText("They all pass, honest.");
    await expect(first.getByTestId("closing-words").locator("code")).toHaveText("notes/hello.txt");
    await expect(first.getByTestId("closing-words")).not.toContainText("**");
    await expect(dana.getByTestId("budget-meter")).toContainText("of $5.00");
    expect(pc.files["notes/hello.txt"]).toBe("hello from the agent\n");
    // The check was the server's own request, after the agent's last step.
    const ops = pc.asked.map((m) => m.op);
    expect(ops.indexOf("check.run")).toBeGreaterThan(ops.lastIndexOf("proc.run"));
    // The finished command keeps its output.
    await first.getByRole("button", { name: /npm test/ }).first().click();
    await expect(first.getByTestId("command-output").first()).toContainText("3 passed");
    await shot(dana, "03-done-checked");

    // What changed, as the computer holds it: behind the "1 file changed" chip.
    await first.getByTestId("summary-files").click();
    await first.getByTestId("changes").getByRole("button", { name: /notes\/hello\.txt/ }).click();
    await expect(dana.getByTestId("patch")).toContainText("+hello from the agent");
    await shot(dana, "04-changes");
    await dana.keyboard.press("Escape");

    // The folder's files, read from the computer, in the panel's Files tab; the changed one is marked.
    await dana.getByTestId("side-files").click();
    await dana.getByTestId("file-tree").getByRole("button", { name: /notes/ }).click();
    await expect(dana.getByTestId("file-tree").getByRole("button", { name: /hello\.txt/ })).toBeVisible();
    await dana.getByTestId("file-tree").getByRole("button", { name: /README\.md/ }).click();
    await expect(dana.getByTestId("file-text")).toContainText("A small shop.");
    await dana.keyboard.press("Escape");
    await dana.getByTestId("side-crew").click();

    // A second prompt starts a command that never ends. Reload in the middle: nothing is lost.
    await box.fill("projslow: watch the files");
    await dana.getByRole("button", { name: "Send" }).click();
    const second = dana.getByTestId("turn").nth(1);
    await expect(second.getByTestId("command-output")).toContainText("watching for changes...");
    await shot(dana, "05-running-command");
    await dana.reload();
    await ready(dana);
    await expect(dana.getByTestId("turn")).toHaveCount(2);
    await expect(dana.getByTestId("turn").first().getByTestId("summary")).toHaveAttribute("data-state", "checked");
    await expect(second).toHaveAttribute("data-status", "running");
    await expect(second.getByTestId("command-output")).toContainText("watching for changes...");

    // The computer goes away: the page says so honestly, and the run is not failed.
    pc.down();
    await expect(second.getByTestId("computer-away")).toContainText("went away at");
    await shot(dana, "06-computer-away");
    await pc.up();
    await expect(second.getByTestId("computer-away")).toHaveCount(0);
    await expect(second).toHaveAttribute("data-status", "running");

    // Stop, in the middle of the command.
    await second.getByRole("button", { name: "Stop" }).click();
    await expect(second).toHaveAttribute("data-status", "stopped", { timeout: 20_000 });
    await expect(second.getByTestId("summary")).toContainText("Stopped");
    expect(pc.asked.some((m) => m.op === "proc.run" && m.args?.command === "npm run watch")).toBe(true);

    // History (behind "History and notes" under the crew): rewind to before the first prompt, see it greyed, undo.
    await dana.getByTestId("project-notes").click();
    await dana.getByTestId("open-history").click();
    const history = dana.getByTestId("history");
    await expect(history.getByTestId("history-row")).toHaveCount(2);
    await shot(dana, "07-history");
    await history.getByTestId("history-row").filter({ hasText: "projloop" }).getByRole("button", { name: "Rewind to here" }).click();
    // The question a rewind asks says what it cannot put back.
    await expect(dana.getByTestId("rewind-limits")).toContainText("Anything that was pushed, published or sent somewhere else.");
    await dana.getByTestId("rewind-confirm").click();
    await expect(dana.getByText("Taken back by a rewind").first()).toBeVisible();
    expect(pc.files["notes/hello.txt"]).toBeUndefined();
    // The message is back in the box to change and send again, and the rewind can be undone from the conversation.
    await expect(dana.locator("#proj-prompt")).toHaveValue(/projloop/);
    await shot(dana, "08-rewound");
    await dana.getByTestId("undo-rewind").getByRole("button", { name: "Undo the rewind" }).click();
    await expect(dana.getByText("Taken back by a rewind")).toHaveCount(0);
    expect(pc.files["notes/hello.txt"]).toBe("hello from the agent\n");

    // On a phone: three tabs, nothing wider than the screen.
    await dana.setViewportSize({ width: 390, height: 800 });
    await dana.reload(); // the app chooses its phone layout when it loads
    await expect(dana.getByTestId("turn")).toHaveCount(2);
    await expect(dana.getByTestId("turn").first().getByTestId("summary")).toBeVisible();
    await expect(dana.getByRole("tab", { name: "Chat" })).toBeVisible();
    expect(await dana.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await shot(dana, "09-phone-chat");
    await dana.getByRole("tab", { name: "Files" }).click();
    await expect(dana.getByTestId("file-tree").getByRole("button", { name: /README\.md/ })).toBeVisible();
    await shot(dana, "10-phone-files");
    await dana.getByRole("tab", { name: "History" }).click();
    await dana.getByTestId("open-history").click();
    await expect(dana.getByTestId("history").getByTestId("history-row")).toHaveCount(2);
    expect(await dana.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await shot(dana, "11-phone-history");
    await dana.keyboard.press("Escape");
    await expect(dana.getByTestId("history")).toHaveCount(0);

    // Still at phone width. Type while it works: the message shows at once, the AI reads it before its next step.
    await dana.getByRole("tab", { name: "Chat" }).click();
    await box.fill("projsteer: paint the wall");
    await dana.getByRole("button", { name: "Send" }).click();
    const third = dana.getByTestId("turn").nth(2);
    await expect(third.getByTestId("command-output")).toContainText("painting...");
    await expect(dana.getByTestId("steer-hint")).toContainText("What you send now is read by the AI before its next step");
    await box.fill("make it blue instead");
    await dana.getByRole("button", { name: "Send" }).click();
    const sent = third.getByTestId("sent-message");
    await expect(sent).toContainText("make it blue instead");
    await expect(sent).toHaveAttribute("data-state", "waiting");
    await expect(sent).toContainText("the AI reads this before its next step");
    await expect(dana.getByTestId("turn")).toHaveCount(3); // a message, not a new prompt
    await shot(dana, "12-phone-sent-while-working");
    pc.release();
    await expect(sent).toHaveAttribute("data-state", "read", { timeout: 20_000 });
    await expect(third).toHaveAttribute("data-status", "done", { timeout: 30_000 });
    expect(pc.files["colour.txt"]).toBe("blue\n");
    await shot(dana, "13-phone-message-read");

    // Going in circles: the same command failing the same way four times. It pauses and says why; nothing ran a fifth time.
    await box.fill("projstuck: fix the build");
    await dana.getByRole("button", { name: "Send" }).click();
    const fourth = dana.getByTestId("turn").nth(3);
    const paused = fourth.getByTestId("paused");
    await expect(paused).toHaveAttribute("data-reason", "stuck", { timeout: 30_000 });
    await expect(paused).toContainText("Paused: it seems to be going in circles");
    await expect(paused).toContainText("failed in the same way 4 times in a row (npm run broken)");
    await expect(paused.getByRole("button", { name: "Continue" })).toBeVisible();
    expect(pc.asked.filter((m) => m.op === "proc.run" && m.args?.command === "npm run broken").length).toBe(4);
    expect(await dana.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await paused.scrollIntoViewIfNeeded();
    await shot(dana, "14-phone-going-in-circles");
    await paused.getByRole("button", { name: "Stop here" }).click();
    await expect(fourth).toHaveAttribute("data-status", "stopped", { timeout: 20_000 });

    // A check for this request only, and a file with a secret in it: the value is hidden on the page and from the model.
    await dana.getByTestId("open-settings").click();
    await dana.getByRole("button", { name: "Use a different check for the next request only" }).click();
    await dana.locator("#proj-check-once").fill("npm run check");
    await dana.keyboard.press("Escape");
    await expect(dana.getByTestId("setup-line")).toContainText("a different check for the next request");
    await box.fill("projsecret: read the settings");
    await dana.getByRole("button", { name: "Send" }).click();
    const fifth = dana.getByTestId("turn").nth(4);
    await expect(fifth).toHaveAttribute("data-status", "done", { timeout: 30_000 });
    // Said on the folded line too, and in full once it is opened.
    await expect(fifth.getByTestId("activity-toggle")).toContainText("1 value that looked like a secret hidden");
    await fifth.getByTestId("activity-toggle").click();
    await fifth.getByTestId("steps-toggle").first().click();
    await expect(fifth.getByTestId("masked").first()).toContainText("1 value that looked like a secret was hidden here, from the AI too.");
    await expect(fifth.getByTestId("summary")).toContainText("Check, run by Promptly: npm run check · exit code 0");
    const all = ((await (await call(dana, auth, "GET", `/projects/${projectId}/history`)).json()).turns ?? []) as { id: string; prompt: string }[];
    const secretTurn = await (await call(dana, auth, "GET", `/projects/turns/${all.find((t) => t.prompt.includes("projsecret"))!.id}`)).text();
    expect(secretTurn).toContain("API_KEY=[secret hidden]");
    expect(secretTurn).not.toContain(SECRET);
    expect(await dana.content()).not.toContain(SECRET);
    expect(pc.files[".env"]).toContain(SECRET); // still in the file on the computer
    await fifth.getByTestId("masked").first().scrollIntoViewIfNeeded();
    await shot(dana, "15-phone-secret-hidden");
    // The owner's own look at the file hides it too, and says so.
    await dana.getByRole("tab", { name: "Files" }).click();
    await dana.getByTestId("file-tree").getByRole("button", { name: /\.env/ }).click();
    await expect(dana.getByTestId("file-text")).toContainText("API_KEY=[secret hidden]");
    await expect(dana.getByRole("dialog").getByTestId("masked")).toContainText("was hidden here");
    await dana.keyboard.press("Escape");
    // The project's own check is as it was.
    expect((await (await call(dana, auth, "GET", `/projects/${projectId}`)).json()).check_commands).toEqual(["npm test"]);

    // The sandbox can't start: the turn says so in one plain sentence, the engine's own reason is under
    // "Details", and the changes box says nothing was changed (not "the computer was away").
    await dana.getByRole("tab", { name: "Chat" }).click();
    pc.failEnsure = "iptables -N failed: <3>WSL (11) ERROR: CreateProcessCommon:640: execvpe(iptables) failed: No such file or directory";
    await box.fill("projloop: once more");
    await dana.getByRole("button", { name: "Send" }).click();
    const sixth = dana.getByTestId("turn").nth(5);
    await expect(sixth).toHaveAttribute("data-status", "failed", { timeout: 30_000 });
    const broke = sixth.getByTestId("summary");
    await expect(broke).toContainText("The sandbox on your computer couldn't start, so nothing was run.");
    await expect(broke).not.toContainText("Open Promptly Desktop on it to see why");
    await broke.getByTestId("summary-state").click();
    await broke.getByTestId("error-detail").locator("summary").click();
    await expect(broke.getByTestId("error-detail")).toContainText("execvpe(iptables) failed: No such file or directory");
    await expect(broke.getByTestId("changes")).toContainText("Nothing was changed");
    await expect(broke.getByTestId("not-started")).toContainText("The sandbox never started, so nothing was run and nothing in the folder was touched.");
    await expect(broke).not.toContainText("The computer was away when this ended");
    await broke.scrollIntoViewIfNeeded();
    await shot(dana, "16-phone-sandbox-could-not-start");
    pc.failEnsure = null;

    // The folder is on another computer now: the project is moved there (computer, then the folder chosen on it).
    const pc2 = new FakeRunner(`e2e PC two ${stamp}`, "shop-moved", { "README.md": "# Moved\n" });
    const again = await pc2.askToPair();
    expect((await call(dana, auth, "POST", `/projects/runners/connect/code/${again.code}/approve`)).ok()).toBe(true);
    const secondId = await pc2.collect(again);
    await pc2.up();
    try {
      // Moving is not in the everyday view: it is in Project settings, behind Advanced.
      await dana.getByTestId("setup-line").click();
      await dana.getByTestId("project-settings").getByTestId("advanced").click();
      await dana.getByTestId("project-settings").getByTestId("open-move").click();
      const move = dana.getByTestId("move-project");
      await expect(move).toContainText("The conversations, the budget and what was spent stay as they are.");
      await move.locator("#move-computer").selectOption({ label: `${pc2.name} (connected)` });
      await move.getByTestId("known-folders").getByRole("button", { name: "shop-moved" }).click();
      await shot(dana, "17-phone-move-to-another-computer");
      await move.getByRole("button", { name: "Move the project here" }).click();
      await expect(dana.getByTestId("move-project")).toHaveCount(0, { timeout: 15_000 });
      const moved = await (await call(dana, auth, "GET", `/projects/${projectId}`)).json();
      expect(moved.computer.id).toBe(secondId);
      expect(moved.folder.name).toBe("shop-moved");
      await expect(dana.getByTestId("turn")).toHaveCount(6); // its conversation came along
    } finally {
      pc2.down();
    }

    // No admin page shows any of it: the only admin route about Projects is the switch.
    expect((await call(dana, auth, "GET", `/admin/projects/${projectId}`)).status()).toBe(404);
  } finally {
    pc.down();
    await tidy();
    await call(dana, auth, "DELETE", `/admin/usage/prices/${mock.id}/${MODEL}`);
    await call(dana, auth, "PATCH", "/admin/projects/settings", { enabled: before.enabled === true });
  }
});
