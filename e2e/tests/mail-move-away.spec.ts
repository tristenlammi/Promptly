import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { ACCOUNT, email, fakeMail, notice, rail, reader, row } from "../lib/mailbox";

/** A delete or a Done waits out its undo time, unless you go looking for it or leave. */

async function mailbox(page: Page) {
  const state = await fakeMail(page, { rows: [row("a", "Payslip"), row("b", "The next one")] });
  await page.goto("/mail");
  await email(page, "Payslip").click();
  await expect(page.getByRole("heading", { name: "Payslip" })).toBeVisible();
  return state;
}
const press = (page: Page, name: string) => reader(page).getByRole("button", { name, exact: true }).click();

test("going straight to Trash after deleting finds it there", async ({ alice: page }) => {
  const state = await mailbox(page);
  // Trash's first answer is slow, and from before the delete.
  let asked = 0;
  await page.route(/\/api\/mail\/threads\?.*role=trash/, async (r) => {
    if (asked++ > 0) return r.fallback();
    await new Promise((done) => setTimeout(done, 700));
    await r.fulfill({ json: { threads: [], next: null } }).catch(() => undefined);
  });
  await press(page, "Delete");
  await expect(notice(page, "Deleted")).toBeVisible();
  expect(state.acted).toEqual([]);
  await rail(page).getByRole("button", { name: "Trash" }).click();
  await expect(email(page, "Payslip")).toBeVisible();
  expect(state.acted).toEqual([{ keys: ["a"], action: "trash" }]);
});

test("Done opens the next one on a computer, and Archive has the one you did", async ({ alice: page }) => {
  const state = await mailbox(page);
  await press(page, "Done");
  await expect(page.getByRole("heading", { name: "The next one" })).toBeVisible();
  await rail(page).getByRole("button", { name: "Archive" }).click();
  await expect(email(page, "Payslip")).toBeVisible();
  expect(state.acted[0]).toEqual({ keys: ["a"], action: "archive" });
});

test("closing the page straight after deleting doesn't lose it", async ({ alice: page }) => {
  // Playwright can't see a request made as a page closes, so note it from inside the page.
  await page.addInitScript(() => {
    const real = window.fetch;
    window.fetch = (url, options) => {
      if (options?.keepalive) sessionStorage.setItem("sent-as-closing", `${url} ${options.body}`);
      return real(url, options);
    };
  });
  await mailbox(page);
  await press(page, "Delete");
  await expect(notice(page, "Deleted")).toBeVisible();
  await page.reload();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("sent-as-closing"))).toBe(`/api/mail/threads/${ACCOUNT}/a/action {"action":"trash"}`);
});

test("Undo still means it never happened, and otherwise it goes when the time is up", async ({ alice: page }) => {
  const state = await mailbox(page);
  await press(page, "Delete");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(email(page, "Payslip")).toBeVisible();
  await page.waitForTimeout(5500);
  expect(state.acted.filter((a) => a.action !== "read")).toEqual([]);

  await email(page, "Payslip").click();
  await press(page, "Delete");
  await expect.poll(() => state.acted.filter((a) => a.action !== "read"), { timeout: 8000 }).toEqual([{ keys: ["a"], action: "trash" }]);
  await expect(notice(page, "Deleted")).toHaveCount(0);
});
