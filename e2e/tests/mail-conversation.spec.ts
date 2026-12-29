import { expect, test } from "../fixtures";
import { email, fakeMail, row } from "../lib/mailbox";

/** A conversation reads newest first, each email shows only what's new (the copy of
 *  earlier emails is behind "…"), and an email's answers sit above it. */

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
  await fakeMail(page, { rows: [row("a", "Re: Roof space", { from: me, count: 3 })], messages: () => [first, second, third] });

  await page.goto("/mail");
  await email(page, "Roof space").click();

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

  // Its Reply is beside its time, above what it says.
  await cards.nth(1).getByRole("button", { name: "This email" }).click();
  await expect(page.getByRole("menuitem", { name: "Reply", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");

  // The oldest has nothing quoted, so no "…".
  await cards.nth(2).getByRole("button", { name: /You/ }).first().click();
  await expect(cards.nth(2).getByTestId("mail-quoted-toggle")).toHaveCount(0);
});
