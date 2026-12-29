import { expect, test } from "../fixtures";
import type { Page } from "@playwright/test";

import { ACCOUNT, email as on, fakeMail, label, notice, rail, row } from "../lib/mailbox";

/** Choosing several emails to act on together, and Mark all as read. */

const SUBJECTS = { a: "First email", b: "Second email", c: "Third email", d: "Fourth email" };

async function mailbox(page: Page) {
  const state = await fakeMail(page, {
    rows: Object.entries(SUBJECTS).map(([key, subject]) => row(key, subject, { unread: 1 })),
    labels: [label("homes", "Homes"), label("lot", "Homes/Lot 7"), label("family", "Family")],
  });
  await page.goto("/mail");
  await expect(email(page, "First")).toBeVisible();
  return state;
}

const email = (page: Page, word: string) => on(page, `${word} email`);
const face = (page: Page, word: string) => page.getByRole("button", { name: new RegExp(`^Choose .*${word} email`) });
const bar = (page: Page) => page.locator(".em-top, .em-bar").filter({ hasText: /\d chosen/ });
const menu = (page: Page) => page.getByRole("menu");
const item = (page: Page, name: string) => menu(page).getByRole("menuitem", { name });

test("Shift-click picks everything between two emails, and they go to Trash together", async ({ alice: page }) => {
  const state = await mailbox(page);
  await email(page, "First").click();
  await expect(page.getByRole("heading", { name: "First email" })).toBeVisible();

  await email(page, "Third").click({ modifiers: ["Shift"] });
  await expect(bar(page).getByText("3 chosen")).toBeVisible();
  await expect(page.getByRole("heading", { name: "First email" })).toHaveCount(0);
  await expect(face(page, "Second")).toHaveAttribute("aria-pressed", "true");
  await expect(face(page, "Fourth")).toHaveAttribute("aria-pressed", "false");
  // Shift doesn't drag a text selection across the list.
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("");

  // Shift-clicking somewhere else measures from the same start.
  await email(page, "Fourth").click({ modifiers: ["Shift"] });
  await expect(bar(page).getByText("4 chosen")).toBeVisible();
  await email(page, "Second").click({ modifiers: ["Shift"] });
  await expect(bar(page).getByText("2 chosen")).toBeVisible();
  await email(page, "Third").click({ modifiers: ["Shift"] });

  await bar(page).getByRole("button", { name: "Delete" }).click();
  await expect(notice(page, "3 deleted")).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
  await expect(email(page, "Second")).toHaveCount(0);
  await expect(email(page, "Fourth")).toBeVisible();
  // Inside the undo time nothing has gone yet, and looking for it sends it.
  expect(state.acted).toEqual([]);
  await rail(page).getByRole("button", { name: "Trash" }).click();
  await expect.poll(() => state.acted).toEqual([{ keys: ["a", "b", "c"], action: "trash" }]);
});

test("Ctrl-click picks one at a time, starting from the one you're reading", async ({ alice: page }) => {
  await mailbox(page);
  await email(page, "Second").click();
  await email(page, "Fourth").click({ modifiers: ["Control"] });
  await expect(bar(page).getByText("2 chosen")).toBeVisible();
  await expect(face(page, "Second")).toHaveAttribute("aria-pressed", "true");
  await expect(face(page, "Third")).toHaveAttribute("aria-pressed", "false");

  await email(page, "Fourth").click({ modifiers: ["Control"] });
  await expect(bar(page).getByText("1 chosen")).toBeVisible();

  // Nothing open and nothing picked: Ctrl-click doesn't open it, so it stays unread.
  await email(page, "Second").click({ modifiers: ["Control"] });
  await expect(bar(page)).toHaveCount(0);
  await email(page, "First").click({ modifiers: ["Control"] });
  await expect(bar(page).getByText("1 chosen")).toBeVisible();
  await expect(page.getByRole("heading", { name: "First email" })).toHaveCount(0);

  // A plain click is back to reading.
  await email(page, "Third").click();
  await expect(bar(page)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Third email" })).toBeVisible();
});

test("Undo puts them all back, and nothing was sent", async ({ alice: page }) => {
  const state = await mailbox(page);
  await email(page, "First").click({ modifiers: ["Control"] });
  await email(page, "Second").click({ modifiers: ["Control"] });
  await bar(page).getByRole("button", { name: "Done" }).click();
  await expect(email(page, "First")).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(email(page, "First")).toBeVisible();
  await expect(email(page, "Second")).toBeVisible();
  await page.waitForTimeout(5500);
  expect(state.acted).toEqual([]);
});

test("right-clicking one you've picked acts on them all; any other is on its own", async ({ alice: page }) => {
  const state = await mailbox(page);
  await email(page, "First").click({ modifiers: ["Control"] });
  await email(page, "Second").click({ modifiers: ["Control"] });

  // Escape closes the menu and leaves what you picked alone.
  await email(page, "Second").click({ button: "right" });
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  await expect(bar(page).getByText("2 chosen")).toBeVisible();

  // Delete with a menu open doesn't reach the emails underneath.
  await email(page, "Second").click({ button: "right" });
  await page.keyboard.press("Delete");
  await expect(email(page, "Second")).toBeVisible();
  await expect(page.getByRole("status")).toHaveCount(0);

  await item(page, "Mark as read").click();
  await expect.poll(() => state.acted).toEqual([{ keys: ["a", "b"], action: "read" }]);
  await expect(bar(page).getByText("2 chosen")).toBeVisible();

  await email(page, "Fourth").click({ button: "right" });
  await expect(item(page, "Make a rule")).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
});

test("several go into a label at once", async ({ alice: page }) => {
  const state = await mailbox(page);
  await email(page, "First").click({ modifiers: ["Control"] });
  await email(page, "Third").click({ modifiers: ["Control"] });
  await bar(page).getByRole("button", { name: "More" }).click();
  await item(page, "Move to a label").click();
  const sheet = page.getByRole("dialog");
  // A rule is made from one email.
  await expect(sheet.getByText(/rule/i)).toHaveCount(0);
  await sheet.getByRole("button", { name: "Family" }).click();
  await expect.poll(() => state.labelled).toEqual([{ label: "family", keys: ["a", "c"] }]);
  await expect(notice(page, "2 emails moved to Family")).toBeVisible();
});

test("keys: Ctrl+A picks the list, Delete bins it, Escape lets go", async ({ alice: page }) => {
  const state = await mailbox(page);
  await page.keyboard.press("Control+a");
  await expect(bar(page).getByText("4 chosen")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(bar(page)).toHaveCount(0);

  await email(page, "First").click({ modifiers: ["Control"] });
  await email(page, "Second").click({ modifiers: ["Control"] });
  await page.keyboard.press("Delete");
  await expect(notice(page, "2 deleted")).toBeVisible();
  await expect.poll(() => state.acted, { timeout: 8000 }).toEqual([{ keys: ["a", "b"], action: "trash" }]);

  // Reading an email, Ctrl+A is for its words.
  await email(page, "Third").click();
  await expect(page.getByRole("heading", { name: "Third email" })).toBeVisible();
  await page.keyboard.press("Control+a");
  await expect(bar(page)).toHaveCount(0);
});

test("dragging one you've picked brings the others", async ({ alice: page }) => {
  const state = await mailbox(page);
  await email(page, "First").click({ modifiers: ["Control"] });
  await email(page, "Second").click({ modifiers: ["Control"] });

  const from = (await email(page, "Second").boundingBox())!;
  await page.mouse.move(from.x + 60, from.y + 20);
  await page.mouse.down();
  await page.mouse.move(from.x + 40, from.y + 40, { steps: 3 });
  const archive = (await page.locator('[data-mail-drop="role:archive"]').boundingBox())!;
  await page.mouse.move(archive.x + 20, archive.y + 10, { steps: 6 });
  await page.mouse.up();

  await expect(notice(page, "2 put away")).toBeVisible();
  await expect.poll(() => state.acted, { timeout: 8000 }).toEqual([{ keys: ["a", "b"], action: "archive" }]);
});

test("closing the page straight after binning several doesn't lose them", async ({ alice: page }) => {
  await page.addInitScript(() => {
    const real = window.fetch;
    window.fetch = (url, options) => {
      if (options?.keepalive) sessionStorage.setItem("sent-as-closing", `${url} ${options.body}`);
      return real(url, options);
    };
  });
  await mailbox(page);
  await email(page, "First").click({ modifiers: ["Control"] });
  await email(page, "Second").click({ modifiers: ["Control"] });
  await bar(page).getByRole("button", { name: "Delete" }).click();
  await expect(notice(page, "2 deleted")).toBeVisible();
  await page.reload();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("sent-as-closing"))).toBe(
    `/api/mail/threads/action {"threads":[{"account_id":"${ACCOUNT}","key":"a"},{"account_id":"${ACCOUNT}","key":"b"}],"action":"trash"}`,
  );
});

test("Mark all as read, from a place and a label", async ({ alice: page }) => {
  const state = await mailbox(page);
  const nav = rail(page);
  const markAll = () => item(page, "Mark all as read").click();

  await nav.getByRole("button", { name: "Archive", exact: true }).click({ button: "right" });
  await markAll();
  await expect(notice(page, "2 emails marked as read")).toBeVisible();
  await expect.poll(() => state.markedAll).toEqual([{ role: "archive" }]);

  // A label on its own, with what's inside it only when that's folded away.
  await nav.getByRole("button", { name: "Homes", exact: true }).click({ button: "right" });
  await markAll();
  await expect.poll(() => state.markedAll).toEqual([{ role: "archive" }, { labels: ["homes"] }]);

  await nav.getByRole("button", { name: "Hide labels inside Homes" }).click();
  await nav.getByRole("button", { name: "Homes", exact: true }).click({ button: "right" });
  await markAll();
  await expect.poll(() => state.markedAll.at(-1)).toEqual({ labels: ["homes", "lot"] });
});

test("on a phone, press its picture to choose it and then tap to choose more", async ({ alice: page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await mailbox(page);
  await face(page, "First").click();
  await expect(bar(page).getByText("1 chosen")).toBeVisible();

  await email(page, "Third").click();
  await expect(bar(page).getByText("2 chosen")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Third email" })).toHaveCount(0);

  await bar(page).getByRole("button", { name: "Choose none" }).click();
  await email(page, "Third").click();
  await expect(page.getByRole("heading", { name: "Third email" })).toBeVisible();
});
