import { expect, test } from "../fixtures";
import { email, fakeMail, message, row } from "../lib/mailbox";

/** Downloading an attachment shows it working, ticks, and says where the file went. */

test("a download spins, ticks and says it's in Downloads; a failed one says so", async ({ alice: page }) => {
  let fail = false;
  await fakeMail(page, {
    rows: [row("a", "Payslip")],
    messages: () => [message("a", { attachments: [{ part: 0, name: "payslip.txt", mime: "text/plain", size: 11 }] })],
    first: async (r, path) => {
      if (!path.endsWith("/attachments/0")) return false;
      if (fail) await r.fulfill({ status: 502, json: { detail: "The mail server didn't answer." } });
      else {
        // Slow enough to see it working.
        await new Promise((done) => setTimeout(done, 700));
        await r.fulfill({ contentType: "text/plain", body: "the payslip" });
      }
      return true;
    },
  });

  await page.goto("/mail");
  await email(page, "Payslip").click();
  const button = page.locator("article").getByRole("button", { name: /^Download(ing|ed)? payslip\.txt$/ });
  const downloading = page.waitForEvent("download");
  await button.click();
  await expect(button).toHaveAttribute("data-state", "busy");
  expect((await downloading).suggestedFilename()).toBe("payslip.txt");
  await expect(button).toHaveAttribute("data-state", "done");
  await expect(page.getByText("Downloaded payslip.txt. It's in your Downloads folder.")).toBeVisible();

  fail = true;
  await expect(button).toHaveAttribute("data-state", "idle", { timeout: 5_000 });
  await button.click();
  await expect(page.getByText(/Couldn't download payslip\.txt/)).toBeVisible();
});
