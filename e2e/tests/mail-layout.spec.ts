import type { Page } from "@playwright/test";

import { expect, ready, test } from "../fixtures";
import { ACCOUNT, email, fakeMail, message, messageId, notice, rail, row } from "../lib/mailbox";

/** The mail list, on a made-up mailbox: attachment names on the list that open the
 *  file, and the full-width layout (chosen in Mail settings, kept on the real server). */

const file = (key: string, part: number, name: string, mime = "text/plain") => ({ message_id: messageId(key), part, name, mime, size: 2048 });

function thread(n: number) {
  const key = `k${n}`;
  const files =
    n === 1 ? [file(key, 1, "Trip notes for the long weekend away.txt"), file(key, 2, "Packing list.txt"), file(key, 3, "Map.txt"), file(key, 4, "Tickets.txt")]
    : n === 3 ? [file(key, 1, "Invoice 2041.pdf", "application/pdf")]
    : [];
  return row(key, `Email number ${n}`, {
    at: new Date(Date.UTC(2026, 10, 5, 1, 0) - n * 3_600_000).toISOString(),
    attachments: files.length > 0,
    files,
    // More than the list was sent: it counts the rest.
    files_total: n === 1 ? 6 : files.length,
  });
}

async function fakeMailbox(page: Page) {
  const files: string[] = [];
  const state = await fakeMail(page, {
    rows: Array.from({ length: 60 }, (_, i) => thread(i + 1)),
    messages: (r) => [message(r.key, { text: `The words of ${r.subject}.` })],
    first: async (r, path) => {
      // The layout is the real thing: saved on the server, read back after a reload.
      if (path.startsWith("/settings")) { await r.continue(); return true; }
      const attachment = path.match(/messages\/([^/]+)\/attachments\/(\d+)$/);
      if (!attachment) return false;
      files.push(`${attachment[1]}/${attachment[2]}`);
      await r.fulfill({ contentType: "text/plain", body: `the words in file ${attachment[2]}` });
      return true;
    },
  });
  return { conversations: state.opened, files };
}

/** Sets the layout on the server, as the settings sheet would. */
async function setLayout(page: Page, layout: "split" | "full") {
  const asked = page.waitForRequest((r) => !!r.headers()["authorization"] && r.url().includes("/api/"));
  await page.goto("/");
  await ready(page);
  const auth = (await asked).headers()["authorization"];
  const r = await page.request.put("/api/mail/settings/layout", { headers: { Authorization: auth }, data: { layout } });
  expect(r.ok(), await r.text()).toBe(true);
  return auth;
}

const list = (page: Page) => page.locator("[data-mail-layout]");
const listBox = (page: Page) => page.locator(".em-list");
const scroller = (page: Page) => page.locator(".em-list .em-scroll");
const panel = (page: Page) => page.getByRole("main", { name: "Email" });

test.afterEach(async ({ alice: page }) => {
  // The next test, and the next run, start from the layout everyone starts with.
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await setLayout(page, "split");
});

test("what's attached is named on the list, and a name opens the file without opening the email", async ({ alice: page }) => {
  await setLayout(page, "split");
  const seen = await fakeMailbox(page);
  await page.goto("/mail");
  await expect(list(page)).toHaveAttribute("data-mail-layout", "split");

  const first = page.locator('[data-mail-row$="/k1"]');
  const chips = first.getByRole("group", { name: "Attachments" });
  // The narrow list: what fits on a line, then how many more.
  await expect(chips.getByRole("button")).toHaveCount(2);
  await expect(chips.getByRole("button", { name: /^Open attachment Packing list\.txt/ })).toBeVisible();
  await expect(chips.getByText("+4")).toBeVisible();
  // A long name is cut in the middle: its end, with the kind of file, is still on screen.
  const long = chips.getByRole("button", { name: /^Open attachment Trip notes for the long weekend away\.txt/ });
  await expect(long).toHaveAttribute("title", /Trip notes for the long weekend away\.txt/);
  const cut = await long.evaluate((el) => {
    const [start, end] = [...el.querySelectorAll("span > span")] as HTMLElement[];
    return { clipped: start.scrollWidth > start.clientWidth, end: end.textContent, endShown: end.getBoundingClientRect().right <= el.getBoundingClientRect().right };
  });
  expect(cut).toEqual({ clipped: true, end: "ay.txt", endShown: true });
  // Nothing attached, no names.
  await expect(page.locator('[data-mail-row$="/k2"]').getByRole("group", { name: "Attachments" })).toHaveCount(0);
  // Never wider than the row it's in.
  expect(await first.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  await chips.getByRole("button", { name: /^Open attachment Packing list\.txt/ }).click();
  const viewer = page.getByRole("dialog", { name: "Packing list.txt" });
  await expect(viewer).toBeVisible();
  await expect(viewer.getByText("the words in file 2")).toBeVisible();
  // The same email's other files are a step away.
  await expect(viewer.getByText("2 of 4")).toBeVisible();
  // The email itself was never opened, or even asked for.
  await expect(page.getByRole("heading", { name: "Email number 1" })).toHaveCount(0);
  expect(seen.conversations).toEqual([]);
  expect(seen.files).toEqual([`${messageId("k1")}/2`]);
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(page.getByText("Pick an email to read it here")).toBeVisible();

  // With the keyboard: Tab reaches a name, Enter opens it.
  const invoice = page.locator('[data-mail-row$="/k3"]').getByRole("button", { name: /^Open attachment Invoice 2041\.pdf/ });
  await invoice.focus();
  await expect(invoice).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Invoice 2041.pdf" })).toBeVisible();
  await page.keyboard.press("Escape");

  // Anywhere else on the row still opens the email.
  await email(page, "Email number 1").click();
  await expect(page.getByRole("heading", { name: "Email number 1" })).toBeVisible();
});

test("the layout you choose in Mail settings is still there after a reload", async ({ alice: page }) => {
  const auth = await setLayout(page, "split");
  await fakeMailbox(page);
  await page.goto("/mail");
  await expect(list(page)).toHaveAttribute("data-mail-layout", "split");

  await rail(page).getByRole("button", { name: "Mail settings" }).click();
  const choice = page.getByRole("radiogroup", { name: "Layout" });
  await expect(choice.getByRole("radio", { name: "Side by side" })).toBeChecked();
  const saved = page.waitForResponse((r) => r.url().endsWith("/api/mail/settings/layout") && r.request().method() === "PUT");
  await choice.getByRole("radio", { name: "Full list" }).click();
  expect((await saved).ok()).toBe(true);
  await expect(choice.getByRole("radio", { name: "Full list" })).toBeChecked();
  // The list behind the sheet has already changed.
  await expect(list(page)).toHaveAttribute("data-mail-layout", "full");

  await page.reload();
  await expect(list(page)).toHaveAttribute("data-mail-layout", "full");
  expect((await (await page.request.get("/api/mail/settings", { headers: { Authorization: auth } })).json()).layout).toBe("full");
  // One line each, the list as wide as the space beside the folders, and up to three names.
  const first = page.locator('[data-mail-row$="/k1"]');
  await expect(first.getByRole("group", { name: "Attachments" }).getByRole("button")).toHaveCount(3);
  await expect(first.getByText("+3")).toBeVisible();
  const box = await listBox(page).boundingBox();
  expect(box!.width).toBeGreaterThan(1000);
  const plain = await page.locator('[data-mail-row$="/k2"]').boundingBox();
  expect(plain!.height).toBeLessThan(56);
  expect(await listBox(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  // A phone is list, then email, whatever was chosen.
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(list(page)).toHaveAttribute("data-mail-layout", "split");
  await page.setViewportSize({ width: 1366, height: 860 });
  await expect(list(page)).toHaveAttribute("data-mail-layout", "full");
});

test("in the full list an email opens over the list, and closing it leaves the list where it was", async ({ alice: page }) => {
  await setLayout(page, "full");
  await fakeMailbox(page);
  await page.goto("/mail");
  await expect(list(page)).toHaveAttribute("data-mail-layout", "full");
  await expect(page.locator('[data-mail-row$="/k60"]')).toBeAttached();

  await scroller(page).evaluate((el) => { el.scrollTop = 900; });
  const at = await scroller(page).evaluate((el) => el.scrollTop);
  expect(at).toBe(900);
  const where = () => scroller(page).evaluate((el) => el.scrollTop);
  // Whichever email that brings into the middle of the screen.
  const n = await scroller(page).evaluate((el) => {
    const { top, height } = el.getBoundingClientRect();
    const mid = [...el.querySelectorAll("[data-mail-row]")].find((r) => r.getBoundingClientRect().bottom > top + height / 2)!;
    return mid.getAttribute("data-mail-row")!.split("/k")[1];
  });
  const row = page.locator(`[data-mail-row$="/k${n}"]`).locator(".em-rb");
  await expect(row).toBeInViewport();

  // The arrow on the email.
  await row.click();
  await expect(panel(page).getByRole("heading", { name: `Email number ${n}`, exact: true })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/mail\\?open=${ACCOUNT}/k${n}$`));
  // It covers the list exactly: nothing of the list or its search bar shows beside it, and the folders stay.
  // (Once it has finished sliding in.)
  const box = async (of: ReturnType<typeof panel>) => { const b = (await of.boundingBox())!; return [b.x, b.y, b.width, b.height]; };
  await expect.poll(() => box(panel(page))).toEqual(await box(listBox(page)));
  expect(await page.evaluate(() => {
    const at = document.querySelector(".em-list .em-find")!.getBoundingClientRect();
    return document.elementFromPoint(at.left + 4, at.top + at.height / 2)?.closest(".em-read") !== null;
  })).toBe(true);
  await expect(rail(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "Back to the list" })).toHaveCount(1);
  for (const name of ["Done", "Later", "Delete", "Forward"]) await expect(panel(page).getByRole("button", { name, exact: true }).first()).toBeVisible();
  await panel(page).getByRole("button", { name: "Back to the list" }).click();
  await expect(panel(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/mail$/);
  expect(await where()).toBe(at);
  // You can see which one you were reading, and the keyboard is back on it.
  await expect(row).toHaveAttribute("aria-current", "true");
  await expect(row).toBeFocused();

  // Esc.
  await row.click();
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  expect(await where()).toBe(at);

  // The browser's own Back.
  await row.click();
  await expect(panel(page)).toBeVisible();
  await page.goBack();
  await expect(panel(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/mail$/);
  await expect(list(page)).toBeVisible();
  expect(await where()).toBe(at);
  // And forward opens it again.
  await page.goForward();
  await expect(panel(page).getByRole("heading", { name: `Email number ${n}`, exact: true })).toBeVisible();

  // On to the next one and back, with the buttons and with j and k. Not new steps for Back.
  await panel(page).getByRole("button", { name: "The next one" }).click();
  await expect(panel(page).getByRole("heading", { name: `Email number ${Number(n) + 1}`, exact: true })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`open=${ACCOUNT}/k${Number(n) + 1}$`));
  await page.keyboard.press("k");
  await expect(panel(page).getByRole("heading", { name: `Email number ${n}`, exact: true })).toBeVisible();
  await page.keyboard.press("j");
  await page.keyboard.press("j");
  await expect(panel(page).getByRole("heading", { name: `Email number ${Number(n) + 2}`, exact: true })).toBeVisible();

  // A reload, or a link, opens the same email over the list.
  await page.reload();
  await expect(panel(page).getByRole("heading", { name: `Email number ${Number(n) + 2}`, exact: true })).toBeVisible();
  await expect(list(page)).toHaveAttribute("data-mail-layout", "full");
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/mail$/);

  // Done goes on to the next one, and takes the email off the list.
  await page.locator('[data-mail-row$="/k2"] .em-rb').click();
  await panel(page).getByRole("button", { name: "Done", exact: true }).click();
  await expect(panel(page).getByRole("heading", { name: "Email number 3" })).toBeVisible();
  await expect(notice(page, "Done")).toBeVisible();
  await expect(page.locator('[data-mail-row$="/k2"]')).toHaveCount(0);
});
