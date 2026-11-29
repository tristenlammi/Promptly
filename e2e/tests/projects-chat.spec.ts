// Promptly Projects: talking to the work while it goes, files on a message,
// and rewind from a message.
//
// A crew is working (an orchestrator and one builder). The owner writes in
// the project's box while the job runs: the orchestrator passes it on to the
// job as a note (tell_job) instead of restarting it. The owner then writes to
// the agent directly on its page, and the orchestrator is told. Once the job
// is over the agent's box says so and offers the orchestrator instead.
// Then a message with a document and a picture: the document is read as
// text and put in the project folder (through the computer's ordinary write,
// inside the request's saved point), the picture goes to a model that can't
// see it only after the owner says so. Last, rewind from that message: the
// file is gone from the folder, and the message and its files are back in
// the box.
//
// The computer is a stand-in (lib/fakeRunner.ts). Set PROJECTS_SHOTS=<folder>
// to keep screenshots (chat2-*.png).
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

import { type APIResponse, type Page } from "@playwright/test";

import { expect, ready, stamp, test } from "../fixtures";
import { FakeRunner } from "../lib/fakeRunner";

const SHOTS = process.env.PROJECTS_SHOTS;
async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `chat2-${name}.png`) });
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
/** Open every "N steps" line of a request, so the step-by-step log can be read. */
async function openSteps(turn: import("@playwright/test").Locator): Promise<void> {
  // The work of a request is one quiet line first; the groups of steps are inside it.
  const line = turn.locator('[data-testid="activity-toggle"][aria-expanded="false"]');
  if (await line.count()) await line.first().click();
  for (let i = 0; i < 12; i++) {
    const closed = turn.locator('[data-testid="steps-toggle"][aria-expanded="false"]');
    if ((await closed.count()) === 0) return;
    await closed.first().click();
  }
}
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

/** A real (small) PNG: 48 by 48, a pattern that doesn't compress to nothing. */
function png(): Buffer {
  const size = 48;
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const at = y * (size * 3 + 1) + 1 + x * 3;
      raw[at] = (x * 37 + y * 11) % 256;
      raw[at + 1] = (y * 53 + x * 7) % 256;
      raw[at + 2] = (x * y) % 256;
    }
  }
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

test("talking to a crew while it works, files on a message, and rewind from a message", async ({ dana, alice }) => {
  test.setTimeout(300_000);
  const auth = await bearer(dana);
  const before = await (await call(dana, auth, "GET", "/admin/projects/settings")).json();
  expect((await call(dana, auth, "PATCH", "/admin/projects/settings", { enabled: true })).ok()).toBe(true);
  const providers = await (await call(dana, auth, "GET", "/models")).json();
  const mock = providers.find((p: { name: string }) => p.name === "E2E Mock");
  expect(mock, "the E2E Mock provider").toBeTruthy();

  const pc = new FakeRunner(`e2e chat PC ${stamp}`, "shop-site", { "README.md": "# Shop site\n\nA small shop.\n" });
  pc.commands["npm run slow"] = { out: ["painting...\n"], exit: 0, hold: true };
  const prices: [string, number, number][] = [
    [LEAD, 3, 15],
    [A, 0.3, 1],
  ];
  const tidy = async () => {
    const mine = ((await (await call(dana, auth, "GET", "/projects")).json()).projects ?? []) as { id: string; name: string }[];
    for (const p of mine) if (p.name.startsWith("E2e chat")) await call(dana, auth, "DELETE", `/projects/${p.id}`);
    const runners = ((await (await call(dana, auth, "GET", "/projects/runners")).json()).runners ?? []) as { id: string; name: string }[];
    for (const r of runners) if (r.name.startsWith("e2e chat PC")) await call(dana, auth, "DELETE", `/projects/runners/${r.id}`);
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
    const made = await call(dana, auth, "POST", "/projects", { name: `E2e chat ${stamp}`, runner_id: runnerId, folder_id: picked.folder.id, budget_micros: 20_000_000, model: { provider_id: mock.id, model_id: LEAD } });
    expect(made.status(), await made.text()).toBe(201);
    const projectId = (await made.json()).id as string;
    const crew = await call(dana, auth, "PUT", `/projects/${projectId}/crew`, {
      members: [
        { role: "orchestrator", provider_id: mock.id, model_id: LEAD, fallback: false, note: "" },
        { role: "builder", provider_id: mock.id, model_id: A, fallback: false, note: "" },
      ],
    });
    expect(crew.status(), await crew.text()).toBe(200);
    // The orchestrator's model takes no pictures: the page knows before anything is sent.
    expect((await (await call(dana, auth, "GET", `/projects/${projectId}`)).json()).sees_images).toBe(false);

    await dana.goto(`/projects/p/${projectId}`);
    await ready(dana);

    // ---- A. The owner writes while a job runs: the orchestrator passes it on as a note, and the job is not restarted.
    await dana.locator("#proj-prompt").fill("projnote: write a greeting");
    await dana.getByRole("button", { name: "Send", exact: true }).click();
    // One row per job in the Crew tab: its title, then "model · what it is doing · cost".
    const cards = dana.getByTestId("crew-column").getByTestId("job-line");
    await expect(cards).toHaveCount(1, { timeout: 30_000 });
    await expect(cards.first().getByTestId("agent-now")).toContainText("Running npm run slow", { timeout: 30_000 });
    await dana.locator("#proj-prompt").fill("Write it in capitals, please.");
    await dana.getByRole("button", { name: "Send", exact: true }).click();
    const turn = dana.getByTestId("turn").first();
    await expect(turn.getByTestId("sent-message")).toContainText("Write it in capitals, please.");
    await expect(turn.getByTestId("sent-message")).toContainText("read by the AI", { timeout: 30_000 });
    // In the orchestrator's own log: a note passed on, not a job stopped and started again.
    await openSteps(turn);
    await expect.poll(async () => pc.asked.length > 0 && (await turn.locator('[data-testid="steps-toggle"]').count()), { timeout: 30_000 }).toBeGreaterThan(0);
    await openSteps(turn);
    await expect(turn).toContainText("Passed a note to job 1", { timeout: 30_000 });
    await expect(turn).not.toContainText("Stopped job 1");
    await expect(cards).toHaveCount(1);
    await shot(dana, "01-note-passed-on");

    // The job's detail, in the panel: the note, marked as the orchestrator's, in its agent's timeline.
    await cards.first().click();
    await expect(dana.getByTestId("job-detail")).toBeVisible();
    const view = dana.getByTestId("crew-column").getByTestId("agent-view");
    const note = view.getByTestId("sent-message").filter({ hasText: "The owner says: write it in capitals." });
    await expect(note).toContainText("A note from the orchestrator", { timeout: 30_000 });
    await expect(note).toHaveAttribute("data-from", "orchestrator_note");

    // ---- B. The owner writes to this agent directly, while it works.
    const box = view.getByTestId("agent-box");
    await expect(box).toContainText("It reads your message before its next step and keeps its work so far. The orchestrator is told what you said.");
    await box.getByLabel(/Write to this agent/).fill("And say it with tabs.");
    await box.getByRole("button", { name: "Send to this agent" }).click();
    const mine = view.getByTestId("sent-message").filter({ hasText: "And say it with tabs." });
    await expect(mine).toContainText("From you, to this agent");
    await expect(box.getByLabel(/Write to this agent/)).toHaveValue("");
    await shot(dana, "02-agent-box");

    // Its command ends; the agent reads both before its next step and writes what it was told, in the one job.
    pc.release();
    await expect(view.getByTestId("agent-over")).toContainText("This job is over, so its agent can't be told anything more.", { timeout: 60_000 });
    expect(pc.files["greeting.txt"]).toBe("HELLO (with tabs)\n");
    await expect(note).toContainText("read by the agent");
    await expect(mine).toContainText("read by the agent");
    await shot(dana, "03-agent-over");
    // "Tell the orchestrator instead" puts it in the project's own box.
    await view.getByTestId("tell-orchestrator").click();
    await expect(dana.locator("#proj-prompt")).toHaveValue(/About job 1 \(Write the greeting\)/);
    await dana.getByTestId("job-back").click();
    const first = dana.getByTestId("turn").first();
    await expect(first).toHaveAttribute("data-status", "done", { timeout: 60_000 });
    // The orchestrator was told that the owner wrote to the agent (one job, one agent, never restarted).
    await openSteps(first);
    await expect(first).toContainText("You wrote to job 1's agent directly. The orchestrator was told");
    const jobs = await (await call(dana, auth, "GET", `/projects/turns/${(await (await call(dana, auth, "GET", `/projects/${projectId}/history`)).json()).turns[0].id}/jobs`)).json();
    expect(jobs.jobs.length).toBe(1);
    expect(jobs.agents.length).toBe(1);
    expect(jobs.jobs[0].state).toBe("landed");

    // ---- C. A document and a picture on a message.
    await dana.locator("#proj-prompt").fill("projattach: here are my notes and a screenshot of a red box");
    await dana.getByTestId("attach-input").setInputFiles([
      { name: "notes.md", mimeType: "text/markdown", buffer: Buffer.from("# Notes\n\nShip on Friday.\n") },
      { name: "shot.png", mimeType: "image/png", buffer: png() },
    ]);
    const tray = dana.getByTestId("attachment-tray");
    const doc = tray.getByTestId("attachment").filter({ hasText: "notes.md" });
    const pic = tray.getByTestId("attachment").filter({ hasText: "shot.png" });
    await expect(doc.getByTestId("attachment-how")).toContainText("read as text", { timeout: 30_000 });
    await expect(pic.getByTestId("attachment-how")).toContainText("picture: this model can't see it", { timeout: 30_000 });
    // The model can't see pictures: said before sending, and the message waits for the owner's choice.
    await expect(pic.getByTestId("cant-see")).toContainText("The model this goes to can't see pictures.");
    await expect(dana.getByTestId("files-why")).toContainText("Choose what to do with the picture first.");
    await expect(dana.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
    await pic.getByTestId("send-unseen").click();
    await expect(pic.getByTestId("attachment-how")).toContainText("a picture the AI cannot see; described by you");
    // Any file can be put in the project now, a picture too (it isn't here); the document is, at a place the owner confirms.
    await expect(pic.getByTestId("put-offer")).toBeVisible();
    await expect(pic.getByTestId("put-not")).toHaveCount(0);
    await doc.getByTestId("put-offer").click();
    await expect(doc.getByTestId("put-path")).toHaveValue("attachments/notes.md");
    await doc.getByTestId("put-path").fill("docs/notes.md");
    await doc.getByTestId("put-confirm").click();
    await expect(doc.getByTestId("put-set")).toContainText("Will be put in the project at docs/notes.md when you send.");
    await shot(dana, "04-attachments-in-the-box");
    await expect(dana.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await dana.getByRole("button", { name: "Send", exact: true }).click();
    await expect(dana.getByTestId("turn")).toHaveCount(2, { timeout: 30_000 });
    const second = dana.getByTestId("turn").nth(1);
    await expect(second).toHaveAttribute("data-status", "done", { timeout: 60_000 });
    await expect(tray).toHaveCount(0);
    // Chips on the message; the picture has its small preview.
    const chips = second.getByTestId("sent-attachment");
    await expect(chips).toHaveCount(2);
    await expect(chips.filter({ hasText: "notes.md" })).toContainText("read as text · put in the project at docs/notes.md");
    await expect(chips.filter({ hasText: "shot.png" })).toContainText("a picture the AI cannot see; described by you");
    await expect(chips.filter({ hasText: "shot.png" }).getByTestId("attachment-thumb")).toBeVisible({ timeout: 30_000 });
    // It went through the computer's ordinary write, and it is one of this request's changes.
    expect(pc.asked.some((m) => m.op === "fs.write" && m.args?.path === "docs/notes.md" && m.args?.text === "# Notes\n\nShip on Friday.\n")).toBe(true);
    expect(pc.files["docs/notes.md"]).toBe("# Notes\n\nShip on Friday.\n");
    await expect(second.getByTestId("changes")).toContainText("docs/notes.md");
    await openSteps(second);
    await expect(second).toContainText("Put notes.md in the project at docs/notes.md.");
    await shot(dana, "05-attachments-sent");
    // Someone who isn't an admin has none of it.
    const attId = (await (await call(dana, auth, "GET", `/projects/turns/${(await (await call(dana, auth, "GET", `/projects/${projectId}/history`)).json()).turns[0].id}`)).json()).attachments[0].id as string;
    const aliceAuth = await (async () => {
      const seen = alice.waitForRequest((r) => !!r.headers()["authorization"] && r.url().includes("/api/"));
      await alice.goto("/chat");
      return (await seen).headers()["authorization"];
    })();
    expect((await call(alice, aliceAuth, "GET", `/projects/attachments/${attId}`)).status()).toBe(404);
    expect((await call(dana, auth, "GET", `/projects/attachments/${attId}`)).status()).toBe(200);

    // ---- D. Rewind from that message: the question first, then the folder goes back and the message returns to the box.
    await second.getByTestId("own-prompt").hover();
    await second.getByTestId("own-prompt").getByTestId("rewind-message").click();
    const dialog = dana.getByTestId("rewind-dialog");
    await expect(dialog).toContainText("go back to how they were just before this message");
    await expect(dialog).toContainText("Your message is put back in the message box, with what you attached to it");
    await expect(dialog.getByTestId("rewind-limits")).toContainText("Anything that was pushed, published or sent somewhere else.");
    await expect(dialog.getByTestId("rewind-stops")).toHaveCount(0);
    await shot(dana, "06-rewind-question");
    await dialog.getByTestId("rewind-confirm").click();
    await expect(dana.getByTestId("rewind-dialog")).toHaveCount(0, { timeout: 30_000 });
    expect(pc.files["docs/notes.md"]).toBeUndefined();
    expect(pc.files["greeting.txt"]).toBe("HELLO (with tabs)\n"); // the request before it is untouched
    await expect(dana.locator("#proj-prompt")).toHaveValue("projattach: here are my notes and a screenshot of a red box");
    await expect(tray.getByTestId("attachment")).toHaveCount(2);
    await expect(tray.getByTestId("attachment").filter({ hasText: "notes.md" }).getByTestId("put-set")).toContainText("docs/notes.md");
    await expect(tray.getByTestId("attachment").filter({ hasText: "shot.png" }).getByTestId("attachment-how")).toContainText("a picture the AI cannot see; described by you");
    // The message taken back stays, greyed out, with "Undo the rewind" until something new is sent.
    await expect(second).toContainText("Taken back by a rewind");
    await expect(dana.getByTestId("undo-rewind")).toContainText("The greyed-out messages are kept until you send something new.");
    // The side panel keeps the history behind one quiet line ("History and notes"); the long explanation lives in the question.
    await expect(dana.getByTestId("open-history")).toBeHidden();
    await dana.getByTestId("project-notes").click();
    await expect(dana.getByTestId("open-history")).toContainText("To rewind, use the control on a message you sent.");
    await shot(dana, "07-rewound-message-back");

    // Edited and sent again: the old one folds away, and there is nothing left to undo.
    await dana.locator("#proj-prompt").fill("projattach: the notes again, edited");
    await dana.getByRole("button", { name: "Send", exact: true }).click();
    await expect(dana.getByTestId("taken-back")).toContainText("1 earlier request was taken back by a rewind", { timeout: 30_000 });
    await expect(dana.getByTestId("undo-rewind")).toHaveCount(0, { timeout: 30_000 });
    await expect(dana.getByTestId("turn")).toHaveCount(2);
    await expect(dana.getByTestId("turn").nth(1)).toHaveAttribute("data-status", "done", { timeout: 60_000 });
    expect(pc.files["docs/notes.md"]).toBe("# Notes\n\nShip on Friday.\n");

    // On a phone: the camera button is there, a message's rewind control is reachable, and nothing is wider than the screen.
    await dana.setViewportSize({ width: 390, height: 800 });
    await dana.reload(); // the app chooses its phone layout when it loads
    await expect(dana.getByTestId("turn")).toHaveCount(2, { timeout: 30_000 });
    await expect(dana.getByTestId("attach-button")).toBeVisible();
    await expect(dana.getByTestId("attach-camera-input")).toHaveAttribute("capture", "environment");
    await expect(dana.getByTestId("turn").nth(1).getByTestId("rewind-message")).toBeAttached();
    expect(await fits(dana)).toBe(true);
    await shot(dana, "08-phone");
  } finally {
    pc.release();
    pc.down();
    await tidy();
    for (const [model] of prices) await call(dana, auth, "DELETE", `/admin/usage/prices/${mock.id}/${model}`);
    await call(dana, auth, "PATCH", "/admin/projects/settings", { enabled: before.enabled === true });
  }
});
