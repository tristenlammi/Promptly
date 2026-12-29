// Passwords in Firefox on the Install apps page: offered from this server once it's signed, and
// nothing at all before that. No other browser's store is mentioned.
import { expect, test } from "@playwright/test";

import { makeUsers, signedIn } from "./helpers";

const INFO = { version: "0.1.0", firefox: { file: "promptly-passwords-firefox.zip", size_bytes: 1_555_602, sha256: "1".repeat(64) } };

test("Passwords in Firefox is offered once it's signed, and no store is mentioned", async ({ browser }) => {
  const [u] = makeUsers(["installapps"]);
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  let info: Record<string, unknown> = INFO;
  await page.route("**/downloads/PromptlyPasswordsExtension.json", (r) => r.fulfill({ json: info }));

  const more = page.getByTestId("install-more");
  await page.goto("/apps/install");
  await more.locator("> summary").click();
  await expect(more.getByRole("heading", { name: "Promptly", exact: true })).toBeVisible();
  await expect(page.getByTestId("firefox-install")).toHaveCount(0);
  await expect(more).not.toContainText(/Chrome Web Store|browser extension|Load unpacked/);

  info = { ...INFO, firefox_signed: { file: "promptly-passwords-firefox.xpi", size_bytes: 1_600_000, sha256: "2".repeat(64) } };
  await page.reload();
  await more.locator("> summary").click();
  const install = page.getByTestId("firefox-install");
  await expect(install).toBeVisible();
  await expect(install).toHaveAttribute("href", "/downloads/promptly-passwords-firefox.xpi");
  // A download attribute would save the file instead of letting Firefox install it.
  await expect(install).not.toHaveAttribute("download", /.*/);
  await ctx.close();
});
