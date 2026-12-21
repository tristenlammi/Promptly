import { expect, test } from "../fixtures";

/** A conversation reads newest first, each email shows only what's new (the copy of
 *  earlier emails is behind "…"), and an email's answers sit above it. */

const ACCOUNT = "11111111-1111-4111-8111-111111111111";
const builder = { name: "Builder", addr: "builder@example.com" };
const me = { name: "Me", addr: "me@example.com" };
const QUOTE = '<blockquote style="margin:0 0 0 .8ex;border-left:2px solid #ccc;padding-left:1ex">';

function message(id: string, from: typeof me, html: string, text: string, at: string) {
  return { id, message_id: `<${id}@example.com>`, subject: "Re: Roof space", from, to: [from === me ? builder : me], cc: [], at, text, html, attachments: [], unsubscribe: "", seen: true, starred: false, remote_images: false, reply_to: "", invite: null, outgoing: null };
}

const first = message("a1111111-1111-4111-8111-111111111111", me, "<p>Opening question about the drain pipe.</p>", "Opening question about the drain pipe.", "2026-12-17T08:22:00+00:00");
const second = message(
  "a2222222-2222-4222-8222-222222222222", builder,
  `<div>The installation is completely fine.</div><br><div>On Thu, 17 Dec 2026 at 18:22, Me &lt;me@example.com&gt; wrote:<br></div>${QUOTE}<p>Opening question about the drain pipe.</p></blockquote>`,
  "The installation is completely fine.\n\nOn Thu, 17 Dec 2026 at 18:22, Me <me@example.com> wrote:\n> Opening question about the drain pipe.",
  "2026-12-17T19:19:00+00:00",
);
const third = message(
  "a3333333-3333-4333-8333-333333333333", me,
  "",
  "We won't be building with you.\n\nOn Fri 18 Dec 2026 at 05:19, Builder <builder@example.com> wrote:\n> The installation is completely fine.",
  "2026-12-18T02:00:00+00:00",
);

test("newest first, quoted text folded away, answers above the email", async ({ alice: page }) => {
  await page.route("**/api/mail/**", async (r) => {
    const { pathname } = new URL(r.request().url());
    if (pathname.endsWith("/mail/overview")) {
      return r.fulfill({ json: { accounts: [{ id: ACCOUNT, email: me.addr, display_name: "Me", color: "#D97757", provider: "imap", signature: "", notify: false, status: "ok", status_detail: "", last_sync_at: "2026-12-18T03:00:00+00:00", pinned: false }], folders: [], labels: [], sorting: false, needs_reply: 0, failed: [] } });
    }
    if (pathname.endsWith("/mail/threads")) {
      return r.fulfill({ json: { threads: [{ account_id: ACCOUNT, key: "a", subject: "Re: Roof space", snippet: "We won't be building", from: me, at: third.at, count: 3, unread: 0, starred: false, attachments: false, labels: [], summary: "", needs_reply: false }], next: null } });
    }
    if (pathname.endsWith(`/threads/${ACCOUNT}/a`) && r.request().method() === "GET") {
      return r.fulfill({ json: { account_id: ACCOUNT, key: "a", subject: "Re: Roof space", labels: [], snoozed_until: null, summary: "", messages: [first, second, third] } });
    }
    return r.fulfill({ json: {} });
  });

  await page.goto("/mail");
  await page.getByRole("button", { name: /Roof space/ }).first().click();

  // Newest at the top.
  const cards = page.locator("article");
  await expect(cards).toHaveCount(3);
  await expect(cards.nth(0)).toContainText("We won't be building with you.");

  // The plain-text reply shows only what's new until "…" is pressed.
  await expect(cards.nth(0)).not.toContainText("wrote:");
  const more = cards.nth(0).getByTestId("mail-quoted-toggle");
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await more.click();
  await expect(cards.nth(0)).toContainText("> The installation is completely fine.");
  await more.click();
  await expect(cards.nth(0)).not.toContainText("wrote:");

  // The formatted email in the middle: the same, inside its own page.
  await cards.nth(1).getByRole("button", { name: /Builder/ }).click();
  const body = cards.nth(1).frameLocator('iframe[title="Email"]').locator("body");
  await expect(body).toContainText("The installation is completely fine.");
  await expect(body).not.toContainText("Opening question");
  await cards.nth(1).getByTestId("mail-quoted-toggle").click();
  await expect(body).toContainText("Opening question about the drain pipe.");

  // Its Reply is above what it says. The newest one's is the row under the subject.
  const reply = await cards.nth(1).getByRole("button", { name: "Reply", exact: true }).boundingBox();
  const frame = await cards.nth(1).locator('iframe[title="Email"]').boundingBox();
  expect(reply!.y).toBeLessThan(frame!.y);
  await expect(cards.nth(0).getByRole("button", { name: "Reply", exact: true })).toHaveCount(0);

  // The oldest has nothing quoted, so no "…".
  await cards.nth(2).getByRole("button", { name: /Me/ }).first().click();
  await expect(cards.nth(2).getByTestId("mail-quoted-toggle")).toHaveCount(0);
});
