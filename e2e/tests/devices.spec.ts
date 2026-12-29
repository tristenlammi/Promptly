import { expect, ready, stamp, test } from "../fixtures";
import { NO_RESUMABLE_UPLOADS, resumableUploadsReady } from "../lib/stack";

/** Settings → Devices (WP-8.3): an app password per syncing device, shown
 *  once, works with Basic auth for what it was allowed, and stops the
 *  moment it's revoked. */

function basic(username: string, password: string): string {
  return "Basic " + Buffer.from(`${username}:${password}`).toString("base64");
}

async function startUpload(page: import("@playwright/test").Page, auth: string) {
  return page.request.post("/api/files/tus/", {
    headers: {
      Authorization: auth,
      "Tus-Resumable": "1.0.0",
      "Upload-Length": "5",
      "Upload-Metadata": `filename ${Buffer.from("device.txt").toString("base64")},scope ${Buffer.from("mine").toString("base64")}`,
    },
  });
}

test("a device gets its own password once, and revoking it cuts it off", async ({ alice: page }) => {
  test.skip(!resumableUploadsReady(), NO_RESUMABLE_UPLOADS);
  await page.goto("/settings/safe/devices");
  await ready(page);
  const panel = page.locator("main");

  const name = `E2E phone ${stamp}`;
  await panel.getByRole("button", { name: "Add", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Connect a phone or an app" });
  await form.getByLabel("Name").fill(name);
  await form.getByRole("checkbox", { name: /big files/ }).click();
  await form.getByRole("button", { name: "Make its password" }).click();

  const ready_ = page.getByRole("dialog", { name: `${name} is ready` });
  await expect(ready_).toBeVisible();
  const password = (await ready_.getByLabel("Password", { exact: true }).textContent())!.trim();
  const username = (await ready_.getByLabel("Username", { exact: true }).textContent())!.trim();
  expect(password).toMatch(/^pmt_[0-9A-Za-z]{36}$/);
  await expect(ready_.getByLabel("Server (WebDAV)", { exact: true })).toHaveText(/\/dav\/$/);
  const row = panel.getByRole("listitem").filter({ hasText: name });
  await ready_.getByRole("button", { name: "Done" }).click();
  await expect(row).toContainText("Not used yet");

  // It works as Basic auth for what it was allowed — the account password never would.
  expect((await startUpload(page, basic(username, password))).status()).toBe(201);
  expect((await startUpload(page, basic(username, "not-an-app-password"))).status()).toBe(401);

  // Shown once: after a reload only the hint is left, and the use is recorded.
  await page.reload();
  await ready(page);
  await expect(panel).not.toContainText(password);
  await expect(row).toContainText("Last used");

  await row.getByRole("button").first().click();
  await page.getByRole("dialog", { name }).getByRole("button", { name: "Disconnect" }).click();
  await page.getByRole("dialog").last().getByRole("button", { name: "Disconnect" }).click();
  await expect(row).toHaveCount(0);
  expect((await startUpload(page, basic(username, password))).status()).toBe(401);
});
