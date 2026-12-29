import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { email, fakeMail, message, notice, rail, reader, row } from "../lib/mailbox";

/** Writing: an answer beside the email or in a window, one you leave behind waits for you as
 *  a draft, and sending has its undo. Nothing goes without pressing Send. */

const builder = { name: "Builder", addr: "builder@example.com" };
const TEXTS: Record<string, string> = { a: "The installation is completely fine.", b: "The fence will be two thousand." };

async function mailbox(page: Page, settings: object = {}, more: Parameters<typeof fakeMail>[1] = {}) {
  const state = await fakeMail(page, {
    rows: [row("a", "Roof space", { from: builder }), row("b", "Fence quote", { from: builder })],
    settings: { reply_in: "inline", ...settings },
    messages: (r) => [message(r.key, { from: builder, text: TEXTS[r.key] })],
    conversation: () => ({ summary: "Builder says the work is fine." }),
    ...more,
  });
  await page.goto("/mail");
  return state;
}
const box = (page: Page) => page.locator("[data-mail-composer]");
const start = (page: Page) => page.getByTestId("mail-reply-here");

test("beside the email: the line to start from, and an answer left behind waits there", async ({ alice: page }) => {
  const state = await mailbox(page);
  await email(page, "Roof space").click();
  // Not writing yet: a line to start from, under the summary and above the email.
  await expect(start(page)).toHaveText("Reply to Builder");
  const y = async (l: ReturnType<typeof box>) => (await l.boundingBox())!.y;
  const summary = await y(page.getByText("Builder says the work is fine."));
  const article = page.locator("article").first();
  expect(await y(start(page))).toBeGreaterThan(summary);
  expect(await y(start(page))).toBeLessThan(await y(article));

  await start(page).click();
  await expect(box(page)).toHaveAttribute("data-shape", "inline");
  await expect(start(page)).toHaveCount(0);
  expect(await y(box(page))).toBeLessThan(await y(article));
  // It's part of the email: nothing to make small, and the subject stays out of the way.
  await expect(box(page).getByLabel("Subject")).toHaveCount(0);
  await expect(box(page).getByRole("button", { name: /Make it small/ })).toHaveCount(0);
  await box(page).getByLabel("Message").click();
  await page.keyboard.type("Glad to hear it");
  await box(page).locator('input[type="file"]').setInputFiles({ name: "plan.txt", mimeType: "text/plain", buffer: Buffer.from("plan") });
  await expect(box(page).getByText("plan.txt")).toBeVisible();
  await expect.poll(() => state.drafts.size).toBe(1);

  // Another email: the half-written answer is a draft where you left it.
  await email(page, "Fence quote").click();
  await expect(article).toContainText("two thousand");
  await expect(start(page)).toHaveText("Reply to Builder");
  await expect(box(page)).toHaveCount(0);
  await email(page, "Roof space").click();
  await expect(start(page)).toHaveText("Go on with your answer to Builder");
  await start(page).click();
  await expect(box(page).getByLabel("Message")).toHaveText("Glad to hear it");
  await expect(box(page)).toHaveCount(1);
  expect(state.sent).toEqual([]);

  // Thrown away, the line comes back.
  await box(page).getByRole("button", { name: "Throw away" }).click();
  await expect(start(page)).toHaveText("Reply to Builder");
  await expect.poll(() => state.thrownAway).toHaveLength(1);

  // One you never wrote in leaves nothing behind.
  await start(page).click();
  await expect(box(page)).toBeVisible();
  await email(page, "Fence quote").click();
  await expect(box(page)).toHaveCount(0);
  expect(state.drafts.size).toBe(0);
});

test("a ready answer only fills in the reply, and Undo brings a sent one back", async ({ alice: page }) => {
  const state = await mailbox(page, {}, { conversation: () => ({ waiting: true, starters: ["Yes, that works for me."] }) });
  await email(page, "Roof space").click();
  await page.getByRole("button", { name: "Yes, that works for me." }).click();
  await expect(box(page).getByLabel("Message")).toHaveText("Yes, that works for me.");
  await page.waitForTimeout(500);
  expect(state.sent).toEqual([]);

  await box(page).getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => state.sent.length).toBe(1);
  expect(state.sent[0]).toMatchObject({ to: ["builder@example.com"], subject: "Re: Roof space" });
  await notice(page, "Sending…").getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => state.undone.length).toBe(1);
  await expect(box(page).getByLabel("Message")).toHaveText("Yes, that works for me.");
});

test("in a window: an answer floats, and popping one out keeps every word", async ({ alice: page }) => {
  await mailbox(page, { reply_in: "window" });
  await email(page, "Roof space").click();
  await start(page).click();
  await expect(box(page)).toHaveAttribute("data-shape", "window");
  await expect(box(page).getByRole("button", { name: /Make it small/ })).toBeVisible();
  await box(page).getByRole("button", { name: "Throw away" }).click();
  await expect(box(page)).toHaveCount(0);
});

test("popped out: the same answer in its own window, file and all", async ({ alice: page }) => {
  await mailbox(page);
  await email(page, "Roof space").click();
  await start(page).click();
  await box(page).getByLabel("Message").click();
  await page.keyboard.type("Glad to hear it");
  await box(page).locator('input[type="file"]').setInputFiles({ name: "plan.txt", mimeType: "text/plain", buffer: Buffer.from("plan") });
  await expect(box(page).getByText("plan.txt")).toBeVisible();
  await box(page).getByRole("button", { name: "Open in its own window" }).click();
  await expect(box(page)).toHaveCount(1);
  await expect(box(page)).toHaveAttribute("data-shape", "window");
  await expect(box(page).getByLabel("Message")).toHaveText("Glad to hear it");
  await expect(box(page).getByText("plan.txt")).toBeVisible();
});

test("newest at the bottom: oldest first, opened at the newest, the answer under it", async ({ alice: page }) => {
  const long = Array.from({ length: 60 }, (_, i) => `Line ${i + 1}`).join("\n");
  await mailbox(page, { newest: "bottom" }, {
    messages: () => [
      message("1", { from: builder, text: long, seen: true, at: "2026-12-16T02:00:00+00:00" }), message("2", { from: builder, text: "Still looking into it.", at: "2026-12-17T02:00:00+00:00" }),
      message("3", { from: builder, text: TEXTS.a, at: "2026-12-18T02:00:00+00:00" }),
    ],
  });
  await page.setViewportSize({ width: 1280, height: 560 });
  await email(page, "Roof space").click();
  const cards = page.locator("article");
  await expect(cards).toHaveCount(3);
  await expect(cards.nth(2)).toContainText("completely fine");
  await expect(cards.nth(2)).toBeInViewport();
  expect((await start(page).boundingBox())!.y).toBeGreaterThan((await cards.nth(2).boundingBox())!.y);
  await start(page).click();
  await expect(box(page).getByRole("button", { name: "Send", exact: true })).toBeInViewport();
  expect((await box(page).boundingBox())!.y).toBeGreaterThan((await cards.nth(2).boundingBox())!.y);
});

test("on the smallest phone Send is always there, and Back closes the email you write", async ({ alice: page }) => {
  await page.setViewportSize({ width: 320, height: 420 }); // the keyboard has the rest
  await mailbox(page);
  await page.getByRole("button", { name: "Write", exact: true }).click();
  await expect(box(page)).toHaveAttribute("data-shape", "page");
  const send = box(page).getByRole("button", { name: "Send", exact: true });
  await expect(send).toBeInViewport({ ratio: 1 });
  await box(page).getByLabel("Message").click();
  for (let i = 0; i < 14; i++) await page.keyboard.type(`Line ${i}\n`);
  await expect(send).toBeInViewport({ ratio: 1 });
  await page.goBack();
  await expect(box(page)).toHaveCount(0);
  await expect(email(page, "Roof space")).toBeVisible();
});

test("Mail settings: where the newest email and answers go is kept", async ({ alice: page }) => {
  const state = await mailbox(page);
  await rail(page).getByRole("button", { name: "Mail settings" }).click();
  const sheet = page.getByRole("dialog", { name: "Mail settings" });
  await sheet.getByRole("radio", { name: "At the bottom" }).click();
  await expect(sheet.getByRole("radio", { name: "At the bottom" })).toBeChecked();
  await sheet.getByRole("radio", { name: "In a window" }).click();
  await expect(sheet.getByRole("radio", { name: "In a window" })).toBeChecked();
  expect(state.chosen).toEqual(['{"newest":"bottom"}', '{"reply_in":"window"}']);
  await expect(reader(page)).toHaveCount(0);
});
