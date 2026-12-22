import { expect, test } from "../fixtures";
import type { Page } from "@playwright/test";

/** "Where replies open" in Mail settings: in the conversation, the reply box sits beside
 *  the newest email; in its own window, it floats in the dock. "Newest email in a
 *  conversation" puts the newest, and the reply box with it, at the top or the bottom. */

const ACCOUNT = "11111111-1111-4111-8111-111111111111";
const builder = { name: "Builder", addr: "builder@example.com" };
const me = { name: "Me", addr: "me@example.com" };

function message(id: string, subject: string, text: string) {
  return { id, message_id: `<${id}@example.com>`, subject, from: builder, to: [me], cc: [], at: "2026-12-18T02:00:00+00:00", text, html: "", attachments: [], unsubscribe: "", seen: true, starred: false, remote_images: false, reply_to: "", invite: null, outgoing: null };
}
const roof = message("a1111111-1111-4111-8111-111111111111", "Roof space", "The installation is completely fine.");
const fence = message("b1111111-1111-4111-8111-111111111111", "Fence quote", "The fence will be two thousand.");

async function mailbox(page: Page, replyIn: "window" | "inline", newest: "top" | "bottom" = "top", messages = [roof]) {
  await page.route("**/api/mail/**", async (r) => {
    const { pathname } = new URL(r.request().url());
    const row = (key: string, m: typeof roof) => ({ account_id: ACCOUNT, key, subject: m.subject, snippet: m.text, from: builder, at: m.at, count: 1, unread: 0, starred: false, attachments: false, labels: [], summary: "", needs_reply: false });
    const conversation = (key: string, m: typeof roof) => ({ account_id: ACCOUNT, key, subject: m.subject, labels: [], snoozed_until: null, summary: "Builder says the work is fine.", messages: [m] });
    if (pathname.endsWith("/mail/overview")) {
      return r.fulfill({ json: { accounts: [{ id: ACCOUNT, email: me.addr, display_name: "Me", color: "#D97757", provider: "imap", signature: "", notify: false, status: "ok", status_detail: "", last_sync_at: "2026-12-18T03:00:00+00:00", pinned: false }], folders: [], labels: [], sorting: false, needs_reply: 0, failed: [] } });
    }
    if (pathname.endsWith("/mail/settings")) return r.fulfill({ json: { sorting: null, layout: "split", undo_seconds: 10, reply_in: replyIn, newest } });
    if (pathname.endsWith("/mail/threads")) return r.fulfill({ json: { threads: [row("a", roof), row("b", fence)], next: null } });
    if (pathname.endsWith(`/threads/${ACCOUNT}/a`) && r.request().method() === "GET") return r.fulfill({ json: { ...conversation("a", roof), messages } });
    if (pathname.endsWith(`/threads/${ACCOUNT}/b`) && r.request().method() === "GET") return r.fulfill({ json: conversation("b", fence) });
    return r.fulfill({ json: {} });
  });
  await page.goto("/mail");
}

test("in the conversation: the reply box is above the newest email, and waits for you", async ({ alice: page }) => {
  await mailbox(page, "inline");
  await page.getByRole("button", { name: /Roof space/ }).first().click();

  // Not writing yet: a line to start from, under the summary and above the email.
  const start = page.getByTestId("mail-reply-here");
  await expect(start).toHaveText("Reply to Builder");
  const summary = await page.getByText("Builder says the work is fine.").boundingBox();
  const email = page.locator("article").first();
  expect((await start.boundingBox())!.y).toBeGreaterThan(summary!.y);
  expect((await start.boundingBox())!.y).toBeLessThan((await email.boundingBox())!.y);

  await start.click();
  const box = page.locator("[data-mail-composer][data-inline]");
  await expect(box).toBeVisible();
  await expect(start).toHaveCount(0);
  expect((await box.boundingBox())!.y).toBeGreaterThan(summary!.y);
  expect((await box.boundingBox())!.y).toBeLessThan((await email.boundingBox())!.y);
  // It's part of the conversation: nothing to minimise, and the subject stays out of the way.
  await expect(box.getByLabel("Subject")).toHaveCount(0);
  await expect(box.getByRole("button", { name: "Minimise" })).toHaveCount(0);
  await box.getByLabel("Message").click();
  await page.keyboard.type("Glad to hear it");
  await box.locator('input[type="file"]').setInputFiles({ name: "plan.txt", mimeType: "text/plain", buffer: Buffer.from("plan") });
  await expect(box.getByText("plan.txt")).toBeVisible();

  // Another email: the half-written reply waits along the bottom, out of the way.
  await page.getByRole("button", { name: /Fence quote/ }).first().click();
  await expect(page.locator("article").first()).toContainText("two thousand");
  await expect(page.locator("[data-mail-composer][data-inline]")).toHaveCount(0);
  await expect(page.getByTitle("Carry on writing")).toHaveText("Re: Roof space");
  await expect(page.getByTestId("mail-reply-here")).toHaveText("Reply to Builder");

  // Back again: it's in the conversation, with what was written.
  await page.getByRole("button", { name: /Roof space/ }).first().click();
  await expect(page.locator("[data-mail-composer][data-inline]").getByLabel("Message")).toHaveText("Glad to hear it");
  await expect(page.locator("[data-mail-composer][data-inline]").getByText("plan.txt")).toBeVisible();
  await expect(page.getByTitle("Carry on writing")).toHaveCount(0);

  // The Reply button under the subject goes to the same box, not a second one.
  await page.getByRole("button", { name: "Reply", exact: true }).first().click();
  await expect(page.locator("[data-mail-composer]")).toHaveCount(1);

  // Discard takes the box away and the line comes back.
  await page.locator("[data-mail-composer][data-inline]").getByRole("button", { name: "Discard" }).click();
  await expect(page.getByTestId("mail-reply-here")).toBeVisible();

  // A reply you never wrote in doesn't follow you around.
  await page.getByTestId("mail-reply-here").click();
  await expect(page.locator("[data-mail-composer][data-inline]")).toBeVisible();
  await page.getByRole("button", { name: /Fence quote/ }).first().click();
  await expect(page.locator("article").first()).toContainText("two thousand");
  await expect(page.locator("[data-mail-composer]")).toHaveCount(0);
});

test("its own window: replies still float in the dock", async ({ alice: page }) => {
  await mailbox(page, "window");
  await page.getByRole("button", { name: /Roof space/ }).first().click();
  await expect(page.locator("article").first()).toContainText("completely fine");
  await expect(page.getByTestId("mail-reply-here")).toHaveCount(0);
  await page.getByRole("button", { name: "Reply", exact: true }).first().click();
  await expect(page.locator("[data-mail-composer]")).toBeVisible();
  await expect(page.locator("[data-mail-composer][data-inline]")).toHaveCount(0);
  await expect(page.locator("[data-mail-composer]").getByRole("button", { name: "Minimise" })).toBeVisible();
});

test("popped out: the same reply in its own window, attachment and all", async ({ alice: page }) => {
  await mailbox(page, "inline");
  await page.getByRole("button", { name: /Roof space/ }).first().click();
  await page.getByTestId("mail-reply-here").click();
  const inline = page.locator("[data-mail-composer][data-inline]");
  await inline.getByLabel("Message").click();
  await page.keyboard.type("Glad to hear it");
  await inline.locator('input[type="file"]').setInputFiles({ name: "plan.txt", mimeType: "text/plain", buffer: Buffer.from("plan") });
  await expect(inline.getByText("plan.txt")).toBeVisible();
  await inline.getByRole("button", { name: "Open in its own window" }).click();

  await expect(inline).toHaveCount(0);
  const dock = page.locator("[data-mail-composer]");
  await expect(dock).toHaveCount(1);
  await expect(dock.getByLabel("Message")).toHaveText("Glad to hear it");
  await expect(dock.getByText("plan.txt")).toBeVisible();
  await expect(dock.getByLabel("Subject")).toHaveValue("Re: Roof space");

  // Thrown away, the next reply starts in the conversation again.
  await dock.getByRole("button", { name: "Discard" }).click();
  await page.getByTestId("mail-reply-here").click();
  await expect(inline).toBeVisible();
});

test("newest at the bottom: oldest first, opened at the newest, reply box under it", async ({ alice: page }) => {
  const long = Array.from({ length: 60 }, (_, i) => `Line ${i + 1}`).join("\n");
  const older = { ...message("a0000000-0000-4000-8000-000000000001", "Roof space", long), seen: false, at: "2026-12-16T02:00:00+00:00" };
  const middle = { ...message("a0000000-0000-4000-8000-000000000002", "Roof space", "Still looking into it."), at: "2026-12-17T02:00:00+00:00" };
  await mailbox(page, "inline", "bottom", [{ ...older, seen: true }, middle, roof]);
  await page.setViewportSize({ width: 1280, height: 420 });
  await page.getByRole("button", { name: /Roof space/ }).first().click();

  const cards = page.locator("article");
  await expect(cards).toHaveCount(3);
  await expect(cards.nth(0)).toContainText("Line 1");
  await expect(cards.nth(2)).toContainText("completely fine");
  await expect(cards.nth(2)).toBeInViewport();
  const start = page.getByTestId("mail-reply-here");
  expect((await start.boundingBox())!.y).toBeGreaterThan((await cards.nth(2).boundingBox())!.y);
  await start.click();
  const box = page.locator("[data-mail-composer][data-inline]");
  await expect(box.getByRole("button", { name: "Send" })).toBeInViewport();
  expect((await box.boundingBox())!.y).toBeGreaterThan((await cards.nth(2).boundingBox())!.y);
});

test("Mail settings: choosing where the newest email and replies go is saved", async ({ alice: page }) => {
  await mailbox(page, "inline");
  const asked: string[] = [];
  await page.route("**/api/mail/settings/*", async (r) => {
    asked.push(`${new URL(r.request().url()).pathname.split("/").pop()} ${r.request().postData()}`);
    return r.fulfill({ json: { sorting: null, layout: "split", undo_seconds: 10, reply_in: "window", newest: "bottom" } });
  });
  await page.getByRole("navigation", { name: "Mail folders" }).getByRole("button", { name: "All mailboxes" }).click();
  await page.getByRole("menuitem", { name: "Mail settings" }).click();
  await page.getByLabel("Newest email in a conversation").selectOption("bottom");
  await expect(page.getByLabel("Newest email in a conversation")).toHaveValue("bottom");
  await page.getByLabel("Where replies open").selectOption("window");
  await expect(page.getByLabel("Where replies open")).toHaveValue("window");
  expect(asked).toEqual(['newest {"newest":"bottom"}', 'reply {"reply_in":"window"}']);
});
