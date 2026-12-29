// The main app's few touches with Passwords: nothing in them holds a secret.
import { expect, test } from "@playwright/test";

import { addLogin, go, makeUsers, onboard, signedIn } from "./helpers";

test.describe.configure({ timeout: 240_000 });

test("admin can set policy and turn the preview warning off and on, and can't reach a vault", async ({ browser }) => {
  const [admin] = makeUsers(["polly"], "admin");
  const ctx = await signedIn(browser, admin);
  const page = await ctx.newPage();
  await page.goto("/settings/server/passwords");
  await expect(page.getByText("Nobody can read a vault from here")).toBeVisible({ timeout: 30_000 });
  await page.getByText("More", { exact: true }).click();
  const preview = page.getByRole("switch", { name: /Say that it is a preview/ });
  await expect(preview).toBeChecked();
  await preview.click();
  await expect(preview).not.toBeChecked();

  const vault = await ctx.newPage();
  await vault.goto("/passwords");
  await expect(vault.getByText("I understand")).toBeVisible({ timeout: 30_000 });
  await expect(vault.getByText("Good to know before you start.")).toHaveCount(0);
  await vault.close();

  await preview.click();
  await expect(preview).toBeChecked();
  const again = await ctx.newPage();
  await again.goto("/passwords");
  await expect(again.getByText("Good to know before you start.")).toBeVisible({ timeout: 30_000 });
});

test("Today says only a count, and only when it's asked to", async ({ browser }) => {
  const [u] = makeUsers(["acct"]);
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  await onboard(page);
  await addLogin(page, { title: "Secret site name", username: "ana", password: "password", url: "https://secret-site.example/" });
  await go(page, "check-up");
  await expect(page.getByTestId("to-change-row")).toHaveCount(1, { timeout: 60_000 });
  const told = page.waitForResponse((r) => r.url().includes("/health") && r.request().method() !== "GET");
  await page.getByRole("switch", { name: /Show the number on my Today page/ }).click();
  await told;

  const today = await ctx.newPage();
  await today.goto("/today");
  await expect(today.getByText("1 password needs a look")).toBeVisible({ timeout: 30_000 });
  await expect(today.getByText("Secret site name")).toHaveCount(0);
  await expect(today.getByText("secret-site.example")).toHaveCount(0);
});
