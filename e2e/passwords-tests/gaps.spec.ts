// Things a feature audit found missing or wired wrong, each proved in the real page.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

import { type BrowserContext, expect, type Page, test } from "@playwright/test";

import { addLogin, BACKEND, choosePassword, go, makeUsers, MASTER, newEntry, onboard, opened, otherWaysIn, proveSheet, row, signedIn, synced, unlock, type User } from "./helpers";

const QRCode = createRequire(import.meta.url)("../../frontend/node_modules/qrcode");

test.describe.configure({ timeout: 300_000 });

async function person(browser: Parameters<typeof signedIn>[0], u: User): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  await onboard(page);
  return { ctx, page };
}

test("reloading before the sheet's saved doesn't get round it", async ({ browser }) => {
  const [u] = makeUsers(["kitgate"]);
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  await page.goto("/passwords");
  const secret = await choosePassword(page);

  await page.reload();
  await page.getByLabel("Vault password").fill(MASTER);
  await page.getByRole("button", { name: "Open", exact: true }).click();
  const gate = page.getByTestId("kit-gate");
  await expect(gate).toBeVisible({ timeout: 30_000 });
  await expect(gate.getByTestId("secret-key")).toHaveText(secret);
  await expect(gate.getByRole("button", { name: "It's somewhere safe" })).toBeDisabled();
  await gate.getByRole("button", { name: "Save my recovery sheet" }).click();
  await gate.getByRole("button", { name: "It's somewhere safe" }).click();
  await gate.getByLabel("Last group of your Secret Key").fill("WRONG");
  await gate.getByRole("button", { name: "Done", exact: true }).click();
  await expect(gate.getByText("not the last group")).toBeVisible();
  await gate.getByLabel("Last group of your Secret Key").fill(secret.slice(secret.lastIndexOf("-") + 1));
  await gate.getByRole("button", { name: "Done", exact: true }).click();
  await expect(gate).toHaveCount(0);
  // And it stays done.
  await page.reload();
  await unlock(page);
  await page.waitForTimeout(1000);
  await expect(page.getByTestId("kit-gate")).toHaveCount(0);
});

test("starting again is on the lock screen, for someone who can't open it", async ({ browser }) => {
  const [u] = makeUsers(["lockreset"]);
  const { page } = await person(browser, u);
  await page.reload();
  await page.getByRole("button", { name: "Forgot it?" }).click({ timeout: 20_000 });
  await page.getByRole("button", { name: "None of these" }).click();
  await page.getByRole("button", { name: "Destroy my vault and start again" }).click();
  const sheet = page.getByRole("dialog", { name: "Destroy this vault?" });
  await sheet.getByLabel("Your Promptly sign-in password").fill(u.password);
  await expect(sheet.getByRole("button", { name: "Destroy my vault" })).toBeDisabled();
  await sheet.getByLabel("Type DELETE MY VAULT").fill("DELETE MY VAULT");
  await sheet.getByRole("button", { name: "Destroy my vault" }).click();
  await expect(page.getByText("I understand")).toBeVisible({ timeout: 30_000 });
});

test("folders can be renamed and deleted, keeping their entries; vaults get their own view", async ({ browser }) => {
  const [u] = makeUsers(["folders"]);
  const { page } = await person(browser, u);
  const filter = page.getByRole("button", { name: "Folders, tags and vaults" });

  // The first folder comes with an entry that goes into it; after that the filter makes them too.
  const first = await newEntry(page);
  await first.getByLabel("Website or app").fill("Put in order");
  await first.getByRole("button", { name: "More choices" }).click();
  await first.getByRole("combobox", { name: "Folder" }).selectOption("New folder…");
  await first.getByLabel("New folder").fill("Home");
  await first.getByRole("button", { name: "Save", exact: true }).click();
  await expect(first).toHaveCount(0);
  await filter.click();
  await page.getByRole("menuitemradio", { name: "Home" }).click();
  await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
  await expect(row(page, "Put in order")).toBeVisible();
  await go(page, "all");
  await addLogin(page, { title: "Tagged one", username: "ana" });
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "More choices" }).click();
  await page.getByRole("dialog").getByLabel("Tags").fill("later");
  await page.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
  await filter.click();
  await page.getByRole("menuitem", { name: "New folder" }).click();
  await page.getByRole("dialog").getByLabel("Folder name").fill("Work");
  await page.getByRole("dialog").getByRole("button", { name: "Make it" }).click();
  await expect(page.getByRole("heading", { name: "Work" })).toBeVisible();

  // What's added while a folder is open goes into it.
  await addLogin(page, { title: "In a folder", username: "ana" });
  await expect(row(page, "Tagged one")).toHaveCount(0);
  await page.getByRole("button", { name: "More for Work" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await page.getByRole("dialog").getByLabel("Name").fill("Office");
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: "Office" })).toBeVisible();
  await page.getByRole("button", { name: "More for Office" }).click();
  await page.getByRole("menuitem", { name: "Delete folder" }).click();
  await page.getByRole("button", { name: "Delete folder", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Office" })).toHaveCount(0);
  await expect(row(page, "In a folder")).toBeVisible();

  // A shared vault has a list of its own, and an entry says where it lives.
  await go(page, "family");
  await page.getByTestId("family-offer").click();
  await page.getByRole("dialog").getByLabel("Name").fill("Team");
  await page.getByRole("button", { name: "Make it" }).click();
  await page.getByTestId("shared-vault").getByRole("button", { name: "What's in it" }).click();
  await expect(page.getByRole("heading", { name: "Team" })).toBeVisible();
  const sheet = await newEntry(page, "Note");
  await sheet.getByLabel("Name", { exact: true }).fill("Team note");
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await expect(row(page, "Team note")).toBeVisible();
  await expect(row(page, "In a folder")).toHaveCount(0);
  await go(page, "all");
  await row(page, "Team note").click();
  await expect(page.getByRole("article", { name: "Team note" }).getByTestId("who")).toContainText("Everyone in Team can use this");
});

test("a new device joins through a QR, carrying the key it expects", async ({ browser }) => {
  const [u] = makeUsers(["qrjoin"]);
  const { ctx, page } = await person(browser, u);
  await addLogin(page, { title: "Before joining", username: "ana", password: "Pw-1!" });

  const other = await signedIn(browser, u);
  const fresh = await other.newPage();
  await fresh.goto("/passwords");
  await otherWaysIn(fresh, "Approve it from another device");
  const qr = fresh.getByRole("img", { name: "QR code" });
  await expect(qr).toBeVisible({ timeout: 20_000 });
  const shot = await qr.screenshot();

  await go(page, "devices");
  await page.getByText("A new device shows a square").click();
  await page.getByLabel("New device's QR image").setInputFiles({ name: "qr.png", mimeType: "image/png", buffer: shot });
  await expect(page.getByRole("heading", { name: /^Let .* in\?$/ })).toBeVisible({ timeout: 15_000 });
  const words = page.getByTestId("safety-words");
  await expect(words).toBeVisible({ timeout: 15_000 });
  await expect(fresh.getByTestId("safety-words")).toHaveText((await words.textContent())!, { timeout: 15_000 });
  await page.getByRole("button", { name: "They're the same, let it in" }).click();
  await fresh.getByRole("dialog").getByLabel("Vault password").fill(MASTER);
  await fresh.getByRole("dialog").getByRole("button", { name: "Open", exact: true }).click();
  await opened(fresh);
  await expect(row(fresh, "Before joining")).toBeVisible({ timeout: 20_000 });

  // A QR for someone else's request, or a forged key, doesn't open anything.
  const forged = await QRCode.toBuffer("pwdev:00000000-0000-0000-0000-000000000000:abc");
  await page.getByLabel("New device's QR image").setInputFiles({ name: "x.png", mimeType: "image/png", buffer: forged });
  await expect(page.getByText("That request has gone")).toBeVisible({ timeout: 15_000 });
  await ctx.close();
});

test("a new device's request shows wherever you are, and reopening an approval works", async ({ browser }) => {
  const [u] = makeUsers(["reqnotice"]);
  const { page } = await person(browser, u);
  const other = await signedIn(browser, u);
  const fresh = await other.newPage();
  await fresh.goto("/passwords");
  await otherWaysIn(fresh, "Approve it from another device");
  await expect(fresh.getByRole("img", { name: "QR code" })).toBeVisible({ timeout: 20_000 });
  await page.reload();
  await unlock(page);
  await expect(page.getByTestId("request-notice")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Look", exact: true }).click();
  await page.getByTestId("request-notice").waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Look", exact: true }).click();
  await expect(page.getByTestId("safety-words")).toBeVisible({ timeout: 15_000 });
  const first = await page.getByTestId("safety-words").textContent();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Look", exact: true }).click();
  await expect(page.getByTestId("safety-words")).toBeVisible({ timeout: 15_000 });
  const again = await page.getByTestId("safety-words").textContent();
  expect(again).not.toEqual(first);
  await expect(fresh.getByTestId("safety-words")).toHaveText(again!, { timeout: 15_000 });
});

test("an entry that asks first shows no code either, and who may only fill it in sees no secrets", async ({ browser }) => {
  const [a, b] = makeUsers(["rpa", "rpb"]);
  const { page: alice } = await person(browser, a);
  const { page: bob } = await person(browser, b);

  const sheet = await newEntry(alice);
  await sheet.getByLabel("Website or app").fill("Guarded");
  await sheet.getByRole("button", { name: "Add a code or a note" }).click();
  await sheet.getByLabel("One-time code").fill("JBSWY3DPEHPK3PXP");
  await sheet.getByRole("button", { name: "More choices" }).click();
  await sheet.getByRole("switch", { name: /Ask for my vault password first/ }).click();
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await row(alice, "Guarded").click();
  await expect(alice.getByText("This one asks for your vault password first.")).toBeVisible();
  await expect(alice.getByText(/^\d{3} ?\d{3}$/)).toHaveCount(0);
  // Not from the line in the list either: copying asks, and a wrong one copies nothing.
  await alice.getByRole("button", { name: "Copy the password for Guarded" }).click();
  const ask = alice.getByRole("dialog", { name: "Your vault password" });
  await ask.getByLabel("Vault password").fill("not this one");
  await ask.getByRole("button", { name: "Open it" }).click();
  await expect(ask.getByText("isn't right")).toBeVisible({ timeout: 30_000 });
  await alice.keyboard.press("Escape");
  await expect(ask).toHaveCount(0);
  await expect(alice.getByTestId("pill").getByText("Password copied")).toHaveCount(0);
  await alice.getByRole("button", { name: "Open it" }).click();
  await ask.getByLabel("Vault password").fill(MASTER);
  await ask.getByRole("button", { name: "Open it" }).click();
  await expect(alice.getByRole("article", { name: "Guarded" }).getByTestId("totp-code")).toHaveText(/^\d{3} \d{3}$/, { timeout: 30_000 });

  // Fill-only.
  await go(alice, "family");
  await alice.getByTestId("family-offer").click();
  await alice.getByRole("dialog").getByLabel("Name").fill("House");
  await alice.getByRole("button", { name: "Make it" }).click();
  await alice.getByTestId("add-person").click();
  await alice.getByRole("radio", { name: b.username }).click();
  await alice.getByRole("dialog").getByLabel("They").selectOption("fill");
  await alice.getByRole("button", { name: `Add ${b.username}` }).click();
  await alice.getByRole("button", { name: "They're the same" }).click();
  await expect(alice.getByTestId("member-row").filter({ hasText: b.username })).toBeVisible({ timeout: 30_000 });
  await alice.getByRole("button", { name: "What's in it" }).click();
  await addLogin(alice, { title: "Tv login", username: "tv", password: "Fill-Only-Secret-1!", otp: "JBSWY3DPEHPK3PXP" });
  await synced(alice);

  await synced(bob);
  await go(bob, "family");
  await bob.getByTestId("invitation").getByRole("button", { name: "Yes" }).click();
  await expect(bob.getByTestId("shared-group")).toBeVisible({ timeout: 30_000 });
  await synced(bob);
  await go(bob, "all");
  await row(bob, "Tv login").click({ timeout: 30_000 });
  const view = bob.getByRole("article", { name: "Tv login" });
  await expect(view).toContainText("so you can fill it, not see it");
  await expect(view.getByRole("button", { name: /password|code/i })).toHaveCount(0);
  await expect(view.getByTestId("setup-key")).toHaveCount(0);
  await bob.getByRole("button", { name: "More for Tv login" }).click().catch(() => undefined);
  await expect(bob.getByRole("menuitem", { name: /Earlier versions|Send it once/ })).toHaveCount(0);
  await bob.keyboard.press("Escape");
  await go(bob, "codes");
  await expect(row(bob, "Tv login")).toHaveCount(0);
});

test("an interrupted attachment upload resumes, and nothing's sent twice", async ({ browser }) => {
  const [u] = makeUsers(["resume"]);
  // On WebKit a service worker's requests never reach page.route, so nothing could be interrupted.
  const ctx = await signedIn(browser, u, { serviceWorkers: "block" });
  const page = await ctx.newPage();
  await onboard(page);
  await addLogin(page, { title: "With a file", username: "ana" });
  const view = page.getByRole("article", { name: "With a file" });
  const sent: number[] = [];
  let failed = false;
  await page.route(/\/attachments\/[^/]+\/chunks\/\d+$/, async (route) => {
    const n = Number(/chunks\/(\d+)$/.exec(route.request().url())![1]);
    if (route.request().method() === "PUT") {
      if (n === 1 && !failed) {
        failed = true;
        return route.abort();
      }
      sent.push(n);
    }
    return route.continue();
  });
  const buffer = Buffer.alloc(2 * 1024 * 1024 + 7000, 7);
  const file = { name: "big.bin", mimeType: "application/octet-stream", buffer };
  await view.getByLabel("Attach a file").setInputFiles(file);
  await expect.poll(() => failed, { timeout: 30_000 }).toBe(true);
  await page.waitForTimeout(800);
  await view.getByLabel("Attach a file").setInputFiles([]);
  await view.getByLabel("Attach a file").setInputFiles(file);
  await expect(view.getByRole("button", { name: "Download big.bin" })).toBeVisible({ timeout: 60_000 });
  expect([...sent].sort()).toEqual([0, 1, 2]);
});

test("a Google Authenticator transfer QR imports from a picture of it", async ({ browser }) => {
  const [u] = makeUsers(["migrate"]);
  const { page } = await person(browser, u);
  // One account, "acct", secret bytes "Hello!", made by hand per the published format.
  const secret = Buffer.from("Hello!\xde\xad\xbe\xef", "latin1");
  const name = Buffer.from("acct");
  const otp = Buffer.concat([Buffer.from([0x0a, secret.length]), secret, Buffer.from([0x12, name.length]), name, Buffer.from([0x20, 1, 0x28, 1, 0x30, 2])]);
  const payload = Buffer.concat([Buffer.from([0x0a, otp.length]), otp, Buffer.from([0x10, 1, 0x18, 1, 0x20, 0])]);
  const link = `otpauth-migration://offline?data=${encodeURIComponent(payload.toString("base64"))}`;
  const image = await QRCode.toBuffer(link, { width: 400 });
  await go(page, "transfer");
  await page.getByLabel("From a QR image").setInputFiles({ name: "qr.png", mimeType: "image/png", buffer: image });
  await expect(page.getByText(/acct/).first()).toBeVisible({ timeout: 15_000 });
});

test("the login to Promptly itself is offered at the end of setting up, with its warning", async ({ browser }) => {
  const [u] = makeUsers(["family"]);
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  await page.goto("/passwords");
  await proveSheet(page, await choosePassword(page));
  await page.getByRole("button", { name: /Save my Promptly login/ }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toContainText("the login you need to reach your server");
  await sheet.getByLabel("Username or email").fill(u.username);
  await sheet.getByLabel(/^Password/).fill(u.password);
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await expect(row(page, "Promptly")).toBeVisible();
});

test("a recovery reminder comes round after six months, not on day one", async ({ browser }) => {
  const [u] = makeUsers(["reminder"]);
  const { page } = await person(browser, u);
  await expect(page.getByText("Do you still have your recovery sheet")).toHaveCount(0);
  execFileSync("docker", ["exec", "-i", BACKEND, "python"], {
    encoding: "utf8",
    input: `
import asyncio, uuid
from datetime import timedelta
from sqlalchemy import select
import app.db_models
from app.database import SessionLocal
from app.passwords.models import PwAccount
async def main():
    async with SessionLocal() as db:
        a = await db.scalar(select(PwAccount).where(PwAccount.user_id == uuid.UUID("${u.id}")))
        a.kit_confirmed_at = a.kit_confirmed_at - timedelta(days=200)
        await db.commit()
asyncio.run(main())
`,
  });
  await page.reload();
  await unlock(page);
  await go(page, "all");
  await expect(page.getByText("Do you still have your recovery sheet?")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Check", exact: true }).click();
  await expect(page.getByText("It's been half a year")).toBeVisible();
  await page.getByRole("button", { name: "Check", exact: true }).click();
  await page.getByRole("dialog").getByLabel("Your vault password").fill(MASTER);
  await page.getByRole("button", { name: /I have the sheet/ }).click();
  await expect(page.getByTestId("pill")).toContainText("half a year", { timeout: 30_000 });
  await go(page, "all");
  await expect(page.getByText("Do you still have your recovery sheet?")).toHaveCount(0);
});

test("a typed document can get its reminder too", async ({ browser }) => {
  const [u] = makeUsers(["docrem"]);
  const { page } = await person(browser, u);
  const sheet = await newEntry(page, "ID");
  await sheet.getByLabel("Name", { exact: true }).fill("Licence");
  await sheet.getByLabel("Runs out").fill("2032-02-02");
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await row(page, "Licence").click();
  const view = page.getByRole("article", { name: "Licence" });
  await view.getByRole("button", { name: "Remind me" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Set reminder" }).click();
  await expect(view.getByTestId("reminder-status")).toContainText(/Calendar|remind/i, { timeout: 15_000 });
});
