import { expect, test } from "../fixtures";
import { email, fakeMail, message, row } from "../lib/mailbox";

/** An attachment that can't be found right now doesn't claim to be deleted, and can be tried again. */

test("an attachment not found yet says so, and Try again gets it", async ({ alice: page }) => {
  let found = false;
  let asked = 0;
  await fakeMail(page, {
    rows: [row("a", "Payslip")],
    messages: () => [message("a", { attachments: [{ part: 0, name: "payslip.txt", mime: "text/plain", size: 11 }] })],
    first: async (r, path) => {
      if (!path.endsWith("/attachments/0")) return false;
      asked++;
      await r.fulfill(found ? { contentType: "text/plain", body: "the payslip" } : { status: 404, json: { detail: "Attachment not found." } });
      return true;
    },
  });

  await page.goto("/mail");
  await email(page, "Payslip").click();
  await page.getByTitle("Open payslip.txt").click();
  await expect(page.getByText("Couldn't find this in your mailbox just now")).toBeVisible();
  await expect(page.getByText(/may have been deleted/)).toHaveCount(0);

  found = true;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("the payslip")).toBeVisible();
  expect(asked).toBe(2);
});
