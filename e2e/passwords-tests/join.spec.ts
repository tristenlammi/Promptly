// A new device with nothing but the vault password (D150): it opens, wrong ones are counted and
// lock it, the devices already in go on working, and an admin's new account password lifts it.
import { execFileSync } from "node:child_process";

import { expect, type Page, test } from "@playwright/test";

import { addLogin, BACKEND, makeUsers, MASTER, onboard, signedIn, unlock } from "./helpers";

/** The waits are up to an hour, and backend tests time them. Here they're over at once. */
function noWaits(userId: string): void {
  const code = `
import asyncio, uuid
import app.db_models
from sqlalchemy import text
from app.database import SessionLocal
async def main():
    async with SessionLocal() as db:
        await db.execute(text("UPDATE pw_joins SET wait_until = NULL WHERE account_id = (SELECT id FROM pw_accounts WHERE user_id = :u)"), {"u": uuid.UUID("${userId}")})
        await db.commit()
asyncio.run(main())
`;
  execFileSync("docker", ["exec", "-i", BACKEND, "python", "-"], { input: code, stdio: ["pipe", "pipe", "pipe"] });
}

async function guess(page: Page, password: string): Promise<number> {
  const answer = page.waitForResponse((r) => r.url().endsWith("/account/join/open"));
  await page.getByLabel("Vault password").fill(password);
  await page.getByRole("button", { name: "Unlock", exact: true }).click();
  return (await answer).status();
}

test("a new browser opens the vault with only the vault password", async ({ browser }) => {
  const [u] = makeUsers(["pwonly"]);
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  const kept = page.waitForResponse((r) => r.url().endsWith("/account/join") && r.request().method() === "PUT");
  await onboard(page);
  expect((await kept).status()).toBe(204);
  await addLogin(page, { title: "Only The Password", password: "only-Pass-1" });
  await page.getByRole("button", { name: "Sync now" }).click();
  await expect(page.getByText("Synced", { exact: true })).toBeVisible();

  const second = await signedIn(browser, u);
  const p2 = await second.newPage();
  const sent: string[] = [];
  p2.on("request", (r) => sent.push(r.postData() ?? ""));
  await p2.goto("/passwords");
  expect(await guess(p2, "not the password at all")).toBe(401);
  await expect(p2.getByText("isn't right")).toBeVisible();
  expect(await guess(p2, MASTER)).toBe(200);
  await expect(p2.getByRole("list", { name: "Items" }).getByRole("button", { name: /Only The Password/ })).toBeVisible({ timeout: 30_000 });
  expect(sent.join("\n")).not.toContain(MASTER);

  // Turned off, the next one is asked for another device or the kit, as before.
  await p2.getByRole("navigation", { name: "Passwords" }).getByRole("button", { name: "Settings" }).click();
  await p2.getByRole("button", { name: "Always ask for another device or the kit" }).click();
  await expect(p2.getByTestId("join-panel")).toContainText("needs approving");
  const third = await signedIn(browser, u);
  const p3 = await third.newPage();
  await p3.goto("/passwords");
  await expect(p3.getByRole("button", { name: "Approve from another device" })).toBeVisible();
  await expect(p3.getByTestId("join-password")).toHaveCount(0);
  await expect(p3.getByTestId("join-how")).toBeVisible();
  // And the first browser, which has it on in memory, doesn't put it back.
  await page.reload();
  await unlock(page);
  await page.getByRole("navigation", { name: "Passwords" }).getByRole("button", { name: "Settings" }).click();
  await expect(page.getByTestId("join-panel")).toContainText("needs approving");
  // Turned off on purpose, so nobody is nagged about it.
  await page.getByRole("navigation", { name: "Passwords" }).getByRole("button", { name: "All items" }).click();
  await expect(page.getByTestId("join-wanted")).toHaveCount(0);

  // On again, and the new device that was waiting asks for the password without a reload.
  await page.getByRole("navigation", { name: "Passwords" }).getByRole("button", { name: "Settings" }).click();
  await page.getByLabel("Vault password, to allow it with the password alone").fill(MASTER);
  await page.getByRole("button", { name: "Allow the vault password alone" }).click();
  await expect(p3.getByTestId("join-password")).toBeVisible({ timeout: 20_000 });
  expect(await guess(p3, MASTER)).toBe(200);
});

test("a vault opened without a copy on the server says so, and typing the password makes one", async ({ browser }) => {
  const [u] = makeUsers(["pwnone"]);
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  // As it was before the server knew of this: the vault is there, the copy isn't.
  await page.route("**/api/passwords/account/join", (r) => (r.request().method() === "PUT" ? r.abort() : r.continue()));
  await onboard(page);
  await expect(page.getByTestId("join-wanted")).toBeVisible({ timeout: 20_000 });
  await page.unroute("**/api/passwords/account/join");
  await page.getByRole("button", { name: "Type it" }).click();
  await page.getByLabel("Vault password, to allow it with the password alone").fill(MASTER);
  await page.getByRole("button", { name: "Allow the vault password alone" }).click();
  await expect(page.getByTestId("join-panel")).toContainText("needs only your vault password");
  await page.getByRole("navigation", { name: "Passwords" }).getByRole("button", { name: "All items" }).click();
  await expect(page.getByTestId("join-wanted")).toHaveCount(0);
});

test("ten wrong passwords lock new devices only, and an admin's new password lifts it", async ({ browser }) => {
  const [u] = makeUsers(["locked"]);
  const [admin] = makeUsers(["lifter"], "admin");
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  const kept = page.waitForResponse((r) => r.url().endsWith("/account/join") && r.request().method() === "PUT");
  await onboard(page);
  await kept;

  const second = await signedIn(browser, u);
  const p2 = await second.newPage();
  await p2.goto("/passwords");
  for (let n = 1; n <= 9; n++) {
    expect(await guess(p2, `wrong one ${n}`), `guess ${n}`).toBe(401);
    if (n === 5) {
      // The fifth means a wait, for the right one too.
      expect(await guess(p2, MASTER)).toBe(429);
      await expect(p2.getByText("Too many wrong tries. Wait a minute")).toBeVisible();
    }
    noWaits(u.id);
  }
  await expect(p2.getByText(/One more wrong one/)).toBeVisible();
  expect(await guess(p2, "wrong one 10")).toBe(423);
  await expect(p2.getByTestId("join-locked")).toBeVisible();

  // The device already in still opens, after a reload as well.
  await page.reload();
  await unlock(page);

  const a = await signedIn(browser, admin);
  const pa = await a.newPage();
  await pa.goto("/admin?tab=passwords");
  const row = pa.getByTestId("join-locks").getByRole("listitem").filter({ hasText: u.username });
  await row.getByRole("button", { name: "New password and unlock" }).click();
  const dialog = pa.getByRole("dialog");
  await expect(dialog.getByText("Email them a reset link")).toBeHidden();
  const boxes = dialog.locator('input[type="password"]');
  for (const i of [0, 1]) await boxes.nth(i).fill("Temporary-for-now-42!");
  await dialog.getByRole("button", { name: "Reset password", exact: true }).click();
  await expect(row).toHaveCount(0);

  // Whoever guessed is signed out, and so is everyone else on that account.
  expect(await p2.evaluate(async () => (await fetch("/api/auth/refresh", { method: "POST" })).status)).toBe(401);
});
