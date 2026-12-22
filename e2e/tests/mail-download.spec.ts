import { expect, test } from "../fixtures";

/** Downloading an attachment shows it working, ticks, and says where the file went.
 *  And the sidebar scrolls as one list, so a short window still shows the chats. */

const ACCOUNT = "11111111-1111-4111-8111-111111111111";
const MESSAGE = "33333333-3333-4333-8333-333333333333";

test("a download spins, ticks and says it's in Downloads; a failed one says so", async ({ alice: page }) => {
  let fail = false;
  const person = { name: "Sam", addr: "sam@example.com" };
  await page.route("**/api/mail/**", async (r) => {
    const { pathname } = new URL(r.request().url());
    if (pathname.endsWith("/mail/overview")) {
      return r.fulfill({ json: { accounts: [{ id: ACCOUNT, email: "me@example.com", display_name: "Me", color: "#D97757", provider: "imap", signature: "", notify: false, status: "ok", status_detail: "", last_sync_at: "2026-11-05T01:00:00+00:00", pinned: false }], folders: [], labels: [], sorting: false, needs_reply: 0, failed: [] } });
    }
    if (pathname.endsWith("/mail/threads")) {
      return r.fulfill({ json: { threads: [{ account_id: ACCOUNT, key: "a", subject: "Payslip", snippet: "Attached", from: person, at: "2026-11-05T01:00:00+00:00", count: 1, unread: 0, starred: false, attachments: true, labels: [], summary: "", needs_reply: false }], next: null } });
    }
    if (pathname.endsWith(`/attachments/0`)) {
      if (fail) return r.fulfill({ status: 502, json: { detail: "The mail server didn't answer." } });
      // Slow enough to see it working.
      await new Promise((done) => setTimeout(done, 700));
      return r.fulfill({ contentType: "text/plain", body: "the payslip" });
    }
    if (pathname.includes(`/threads/${ACCOUNT}/a`) && r.request().method() === "GET") {
      return r.fulfill({ json: { account_id: ACCOUNT, key: "a", subject: "Payslip", labels: [], messages: [{ id: MESSAGE, message_id: "<a@example.com>", subject: "Payslip", from: person, to: [], cc: [], at: "2026-11-05T01:00:00+00:00", text: "Attached", html: "", attachments: [{ part: 0, name: "payslip.txt", mime: "text/plain", size: 11 }], unsubscribe: "", seen: true, starred: false, remote_images: false, reply_to: "", invite: null }] } });
    }
    return r.fulfill({ json: {} });
  });

  await page.goto("/mail");
  await page.getByRole("button", { name: /Payslip/ }).first().click();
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

test("in a short window the pages and chats scroll together", async ({ alice: page }) => {
  await page.setViewportSize({ width: 1100, height: 520 });
  await page.goto("/chat");
  const scroll = page.getByTestId("sidebar-scroll");
  await expect(scroll).toBeVisible();
  const box = await scroll.evaluate((el) => {
    const nav = el.querySelector("nav");
    return { scrolls: getComputedStyle(el).overflowY, tall: el.scrollHeight > el.clientHeight, navInside: !!nav, height: el.clientHeight };
  });
  expect(box.scrolls).toBe("auto");
  expect(box.navInside).toBe(true);
  expect(box.tall).toBe(true);
  // The whole space between the search box and the footer scrolls, not a strip.
  expect(box.height).toBeGreaterThan(200);
  // Scrolled down, the pages go up out of sight with everything else.
  const today = scroll.getByRole("link", { name: "Today" });
  await expect(today).toBeInViewport();
  await scroll.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(today).not.toBeInViewport();
});
