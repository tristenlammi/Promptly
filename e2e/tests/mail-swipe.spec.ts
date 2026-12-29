// Mail on a phone: swiping an email. Right is Done, left is Later, further left is Delete; a
// short swipe springs back and does nothing. One slim notice for a run of swipes, above the
// bar, whose Undo puts back the last one. The mailbox is made up in the page.
import { type Locator, type Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { email, fakeMail, notice, row as made } from "../lib/mailbox";
import { storageStateFile } from "../lib/stack";

const SUBJECTS = ["Payslip", "Rates notice", "School newsletter", "Flight booking", "Lunch on Sunday"];

/** A finger dragged across a row: real touch events, as the row listens for. */
async function swipe(page: Page, row: Locator, dx: number) {
  const b = (await row.boundingBox())!;
  const x = dx > 0 ? b.x + 40 : b.x + b.width - 40;
  const y = b.y + b.height / 2;
  await row.evaluate(
    async (el, { x, y, dx }) => {
      const touch = (cx: number) => new Touch({ identifier: 1, target: el, clientX: cx, clientY: y, pageX: cx, pageY: y });
      const fire = (type: string, cx: number, end = false) =>
        el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: end ? [] : [touch(cx)], targetTouches: end ? [] : [touch(cx)], changedTouches: [touch(cx)] }));
      const wait = () => new Promise((r) => requestAnimationFrame(() => r(null)));
      fire("touchstart", x);
      for (let i = 1; i <= 12; i++) {
        fire("touchmove", x + (dx * i) / 12);
        await wait();
      }
      fire("touchend", x + dx, true);
    },
    { x, y, dx },
  );
}

test("swiping on a phone: Done, Later, Delete, Undo for the last, and a short swipe does nothing", async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: storageStateFile("alice"), viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
  await ctx.route("**/version.json*", (r) => r.abort());
  const page = await ctx.newPage();
  try {
    const state = await fakeMail(page, { rows: SUBJECTS.map((s, i) => made(`k${i}`, s)) });
    await page.goto("/mail");
    const row = (subject: string) => email(page, subject);
    await expect(row("Payslip")).toBeVisible({ timeout: 20_000 });

    // A short swipe springs back: nothing leaves, nothing is said.
    await swipe(page, row("Payslip"), 60);
    await page.waitForTimeout(600);
    await expect(row("Payslip")).toBeVisible();
    await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0);

    // Three in a row to the right: done, counted in one notice.
    for (const s of ["Payslip", "Rates notice", "School newsletter"]) {
      await swipe(page, row(s), 260);
      await expect(row(s)).toHaveCount(0, { timeout: 5_000 });
    }
    const said = notice(page, "3 put away");
    await expect(said).toHaveCount(1);
    // Slim: one line, with Undo on it, and clear of the bar at the bottom.
    const n = (await said.boundingBox())!;
    expect(n.height).toBeLessThan(64);
    expect(n.y + n.height).toBeLessThanOrEqual((await page.getByRole("toolbar", { name: "Mail" }).boundingBox())!.y + 1);
    // Nothing has been done yet: Undo still works.
    expect(state.acted).toEqual([]);
    // Undo puts back the last one; the two before it go now.
    await said.getByRole("button", { name: "Undo" }).click();
    await expect(row("School newsletter")).toBeVisible();
    await expect.poll(() => state.acted).toEqual([{ action: "archive", keys: ["k0", "k1"] }]);
    await expect(row("Payslip")).toHaveCount(0);

    // To the left it's Later, and you say when. Closing that leaves the email where it was.
    await swipe(page, row("Flight booking"), -160);
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(row("Flight booking")).toBeVisible();
    await swipe(page, row("Flight booking"), -160);
    await page.getByRole("dialog").getByRole("button", { name: /^Tomorrow/ }).first().click();
    await expect.poll(() => state.later.map((l) => l.keys)).toEqual([["k3"]]);

    // Further to the left is a delete, with its own notice.
    await swipe(page, row("Lunch on Sunday"), -310);
    await expect(row("Lunch on Sunday")).toHaveCount(0, { timeout: 5_000 });
    await expect(notice(page, "Deleted")).toHaveCount(1);
  } finally {
    await ctx.close();
  }
});
