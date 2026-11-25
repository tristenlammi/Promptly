// Promptly Projects in the real page: an admin connects a computer (a
// stand-in, lib/fakeRunner.ts: the runner protocol, a folder held in memory,
// no real disk or command), makes a project with a budget, and asks for
// something. The fake model is scripted to read a file, write one and run
// the tests. Covered: the budget question and raising it, each step and a
// command's output live, the check Promptly runs itself and its evidence,
// what changed, reloading in the middle of a run, Stop, the computer going
// away and coming back, rewind and undo, and the phone layout.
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
  await page.screenshot({ path: path.join(SHOTS, `loop-${name}.png`) });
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

test("an admin works in a project: budget, live steps, the check, changes, stop, away, rewind, phone", async ({ dana, alice }) => {
  test.setTimeout(240_000);
  const auth = await bearer(dana);
  const before = await (await call(dana, auth, "GET", "/admin/projects/settings")).json();
  expect((await call(dana, auth, "PATCH", "/admin/projects/settings", { enabled: true })).ok()).toBe(true);
  const providers = await (await call(dana, auth, "GET", "/models")).json();
  const mock = providers.find((p: { name: string }) => p.name === "E2E Mock");
  expect(mock, "the E2E Mock provider").toBeTruthy();

  const pc = new FakeRunner(`e2e PC ${stamp}`, "shop-site", { "README.md": "# Shop site\n\nA small shop.\n", "src/app.js": "export const x = 1;\n" });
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

    // A new project: computer, folder (chosen "on the computer"), name, and a budget too small for one step.
    await dana.goto("/projects/new");
    await expect(dana.locator("#proj-computer")).toContainText(pc.name);
    await dana.locator("#proj-computer").selectOption({ label: `${pc.name} (connected)` });
    await dana.getByRole("button", { name: "Choose folder" }).click();
    await expect(dana.getByText("shop-site", { exact: true })).toBeVisible();
    await dana.locator("#proj-name").fill(`E2e shop ${stamp}`);
    await dana.locator("#proj-budget").fill("0.01");
    await dana.getByRole("button", { name: "Create project" }).click();
    await expect(dana).toHaveURL(/\/projects\/p\/[0-9a-f-]+/);
    const projectId = /\/projects\/p\/([0-9a-f-]+)/.exec(dana.url())![1];
    await expect(dana.getByText("Ask for something to be done in shop-site")).toBeVisible();
    await shot(dana, "01-empty-project");

    // Choose the model (only ones this person may use are listed) and set the check.
    await dana.getByRole("button", { name: /Choose a model/ }).click();
    await dana.locator("#proj-model").selectOption({ label: "E2E Mock Tools (E2E Mock)" });
    await dana.locator("#proj-check").fill("npm run check");
    await dana.locator("#proj-check").blur();
    await expect(dana.getByRole("button", { name: /E2E Mock Tools · check set/ })).toBeVisible();
    await dana.getByRole("button", { name: /E2E Mock Tools · check set/ }).click();

    // Ask. The budget can't cover even one step: the run pauses and asks.
    const box = dana.getByPlaceholder("What do you want done?");
    await box.fill("projloop: add a hello note and run the tests");
    await dana.getByRole("button", { name: "Send" }).click();
    const gate = dana.getByTestId("budget-gate");
    await expect(gate).toContainText("The budget is used up");
    await shot(dana, "02-budget-question");
    await gate.getByLabel("New budget (US dollars)").fill("5");
    await gate.getByRole("button", { name: "Raise the budget and carry on" }).click();

    // It carries on: each step shows, the command's output shows, and Promptly runs the check itself.
    const first = dana.getByTestId("turn").first();
    await expect(first.getByText("Read README.md")).toBeVisible();
    await expect(first.getByText("Wrote notes/hello.txt")).toBeVisible();
    await expect(first.getByTestId("summary")).toHaveAttribute("data-state", "checked", { timeout: 30_000 });
    await expect(first).toHaveAttribute("data-status", "done");
    await expect(first.getByTestId("summary")).toContainText("Checked: the check passed");
    await expect(first.getByTestId("summary")).toContainText("Check, run by Promptly: npm run check · exit code 0");
    await expect(first.getByTestId("changes")).toContainText("1 file changed");
    await expect(first.getByTestId("changes")).toContainText("notes/hello.txt");
    // The model's own claim is shown apart, labelled as its own words.
    await expect(first.getByTestId("closing-words")).toContainText("its own words, not checked");
    await expect(first.getByTestId("closing-words")).toContainText("They all pass, honest.");
    await expect(dana.getByTestId("budget-meter")).toContainText("of $5.00 used");
    expect(pc.files["notes/hello.txt"]).toBe("hello from the agent\n");
    // The check was the server's own request, after the agent's last step.
    const ops = pc.asked.map((m) => m.op);
    expect(ops.indexOf("check.run")).toBeGreaterThan(ops.lastIndexOf("proc.run"));
    // The finished command keeps its output.
    await first.getByRole("button", { name: /npm test/ }).first().click();
    await expect(first.getByTestId("command-output").first()).toContainText("3 passed");
    await shot(dana, "03-done-checked");

    // What changed, as the computer holds it.
    await first.getByTestId("changes").getByRole("button", { name: /notes\/hello\.txt/ }).click();
    await expect(dana.getByTestId("patch")).toContainText("+hello from the agent");
    await shot(dana, "04-changes");
    await dana.keyboard.press("Escape");

    // The folder's files, read from the computer; the changed one is marked.
    await dana.getByTestId("file-tree").getByRole("button", { name: /notes/ }).click();
    await expect(dana.getByTestId("file-tree").getByRole("button", { name: /hello\.txt/ })).toBeVisible();
    await dana.getByTestId("file-tree").getByRole("button", { name: /README\.md/ }).click();
    await expect(dana.getByTestId("file-text")).toContainText("A small shop.");
    await dana.keyboard.press("Escape");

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
    await expect(second.getByTestId("computer-away")).toContainText("is away");
    await shot(dana, "06-computer-away");
    await pc.up();
    await expect(second.getByTestId("computer-away")).toHaveCount(0);
    await expect(second).toHaveAttribute("data-status", "running");

    // Stop, in the middle of the command.
    await second.getByRole("button", { name: "Stop" }).click();
    await expect(second).toHaveAttribute("data-status", "stopped", { timeout: 20_000 });
    await expect(second.getByTestId("summary")).toContainText("Stopped");
    expect(pc.asked.some((m) => m.op === "proc.run" && m.args?.command === "npm run watch")).toBe(true);

    // History: rewind to before the first prompt, see it greyed, undo.
    const history = dana.getByTestId("history");
    await expect(history.getByTestId("history-row")).toHaveCount(2);
    await expect(dana.getByTestId("rewind-limits")).toContainText("Anything that was pushed, published or sent somewhere else.");
    await shot(dana, "07-history");
    await history.getByTestId("history-row").filter({ hasText: "projloop" }).getByRole("button", { name: "Rewind to here" }).click();
    await dana.getByRole("dialog").getByRole("button", { name: "Rewind to here" }).click();
    await expect(dana.getByText("Taken back by a rewind").first()).toBeVisible();
    expect(pc.files["notes/hello.txt"]).toBeUndefined();
    await expect(history.getByTestId("history-row").first()).toContainText("taken back by a rewind");
    await shot(dana, "08-rewound");
    await history.getByRole("button", { name: "Undo the rewind" }).click();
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
    await expect(dana.getByTestId("history").getByTestId("history-row")).toHaveCount(2);
    expect(await dana.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await shot(dana, "11-phone-history");

    // No admin page shows any of it: the only admin route about Projects is the switch.
    expect((await call(dana, auth, "GET", `/admin/projects/${projectId}`)).status()).toBe(404);
  } finally {
    pc.down();
    await tidy();
    await call(dana, auth, "DELETE", `/admin/usage/prices/${mock.id}/${MODEL}`);
    await call(dana, auth, "PATCH", "/admin/projects/settings", { enabled: before.enabled === true });
  }
});
