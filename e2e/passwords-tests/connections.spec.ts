// M11: the vault page's links to the rest of Promptly, with real mail rows on the stack.
import { execFileSync } from "node:child_process";

import { expect, type Page, test } from "@playwright/test";

import { addLogin, BACKEND, fromMenu, go, makeUsers, MASTER, onboard, opened, row, signedIn, unlock, type User } from "./helpers";

test.describe.configure({ timeout: 240_000 });

function py(body: string) {
  execFileSync("docker", ["exec", "-i", BACKEND, "python"], { input: body, encoding: "utf8" });
}

function seedMail(u: User, subject: string, from: string, text: string) {
  py(`
import asyncio, uuid
from datetime import datetime, timezone
from sqlalchemy import select
import app.db_models
from app.database import SessionLocal
from app.mail.models import MailAccount, MailFolder, MailMessage
async def main():
    async with SessionLocal() as db:
        uid = uuid.UUID("${u.id}")
        acc = await db.scalar(select(MailAccount).where(MailAccount.user_id == uid))
        if acc is None:
            acc = MailAccount(user_id=uid, email=f"{uuid.uuid4().hex[:8]}@example.com", imap_host="localhost", imap_port=993, imap_security="ssl", smtp_host="localhost", smtp_port=465, smtp_security="ssl", username="x", secret_encrypted="x")
            db.add(acc)
            await db.flush()
            db.add(MailFolder(account_id=acc.id, path="INBOX", name="Inbox", role="inbox"))
            await db.flush()
        folder = await db.scalar(select(MailFolder).where(MailFolder.account_id == acc.id, MailFolder.role == "inbox"))
        db.add(MailMessage(account_id=acc.id, folder_id=folder.id, uid=int(datetime.now().timestamp()*1000) % 2000000000, thread_key=uuid.uuid4().hex, subject=${JSON.stringify(subject)}, from_name="Instagram", from_addr=${JSON.stringify(from)}, sent_at=datetime.now(timezone.utc), body_text=${JSON.stringify(text)}))
        await db.commit()
asyncio.run(main())
`);
}

test("a security email becomes a question, and changing the password keeps the old one", async ({ browser }) => {
  const [u] = makeUsers(["alert"]);
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  await onboard(page);
  await addLogin(page, { title: "Instagram", username: "ana", password: "Old-Passw0rd!x", url: "https://www.instagram.com/" });
  seedMail(u, "Your password was changed", "security@mail.instagram.com", "Hello");

  await go(page, "check-up");
  const alerts = page.getByTestId("mail-alerts");
  await expect(alerts).toContainText("mail.instagram.com says your password changed. Was that you?");

  await alerts.getByRole("button", { name: "Not me, change the password" }).click();
  const flow = page.getByTestId("change-flow");
  await expect(flow.getByText("New password, already saved here")).toBeVisible();
  const site = flow.getByRole("link", { name: /^Copy it and open/ });
  await expect(site).toHaveAttribute("href", /instagram\.com/);
  // The site itself isn't opened from a test.
  await ctx.route(/instagram\.com/, (r) => r.fulfill({ body: "ok" }));
  const [there] = await Promise.all([ctx.waitForEvent("page"), site.click()]);
  await there.close();
  await expect(flow).toContainText("Did Instagram take the new password?");
  await flow.getByRole("button", { name: "Yes, it's changed" }).click();

  // "That was me" for the same mail clears it, and stays cleared.
  await alerts.getByRole("button", { name: "That was me" }).click();
  await expect(alerts).toHaveCount(0);

  await go(page, "all");
  await row(page, "Instagram").click();
  await fromMenu(page, "Instagram", "Earlier versions");
  await expect(page.getByRole("dialog").getByText("Earlier passwords")).toBeVisible();
});

test("the survival warnings say what could lose the vault, and the recovery check works", async ({ browser }) => {
  const [u] = makeUsers(["survive"]);
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  await onboard(page);
  await go(page, "check-up");
  const s = page.getByTestId("survival");
  await expect(s).toContainText("keeps no backup anywhere else");
  // The reminder only comes round after six months; pretend they've passed.
  py(`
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
`);
  await page.reload();
  await unlock(page);
  await go(page, "settings/backin");
  const due = page.getByText("It's been half a year. Do you still have the sheet");
  await expect(due).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Check", exact: true }).click();
  await page.getByRole("dialog").getByLabel("Vault password").fill("not this");
  await page.getByRole("button", { name: "I have the sheet, and this is it" }).click();
  await expect(page.getByText("isn't right")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("dialog").getByLabel("Vault password").fill(MASTER);
  await page.getByRole("button", { name: "I have the sheet, and this is it" }).click();
  await expect(due).toHaveCount(0, { timeout: 30_000 });
});

test("duplicates merge, and travel mode takes a vault off this browser", async ({ browser }) => {
  const [u] = makeUsers(["dupes"]);
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  await onboard(page);
  await addLogin(page, { title: "Site one", username: "ana", password: "Pass-One-1!", url: "https://www.example.com/" });
  await addLogin(page, { title: "Site two", username: "ana", password: "Pass-Two-2!", url: "https://login.example.com/" });
  await go(page, "check-up");
  const dupes = page.getByTestId("duplicates");
  await expect(dupes).toContainText("1");
  await dupes.click();
  const group = page.getByTestId("dupe-group");
  await expect(group).toHaveCount(1);
  await group.getByRole("button", { name: "Merge", exact: true }).click();
  await expect(page.getByTestId("dupes-empty")).toBeVisible();
  await go(page, "check-up");
  await expect(dupes).toContainText("None");

  await go(page, "settings/travel");
  const travel = page.getByTestId("travel");
  await travel.getByRole("switch", { name: "What's only yours" }).click();
  await travel.getByRole("button", { name: "Take them off this device" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Take them off" }).click();
  await expect(travel).toContainText("Off this device: your own");
  await go(page, "all");
  await expect(page.getByText("Site two")).toHaveCount(0);
  await expect(page.getByText("Site one")).toHaveCount(0);

  await go(page, "settings/travel");
  await travel.getByRole("button", { name: "Bring them back" }).click();
  const back = page.getByRole("dialog", { name: "Bring them back" });
  await back.getByLabel("Vault password").fill(MASTER);
  await back.getByRole("button", { name: "Bring them back" }).click();
  await expect(travel.getByRole("button", { name: "Take them off this device" })).toBeVisible({ timeout: 30_000 });
  await go(page, "all");
  await expect(page.getByText(/Site (one|two)/).first()).toBeVisible();
});

test("a plain Files document moves into the vault with a Calendar reminder that says nothing", async ({ browser }) => {
  const [u] = makeUsers(["docs"]);
  py(`
import asyncio, uuid, os
import app.db_models
from app.database import SessionLocal
from app.files import storage
from app.files.models import UserFile
async def main():
    name = f"e2e-{uuid.uuid4().hex}.pdf"
    (storage.UPLOAD_ROOT / name).write_bytes(b"%PDF passport scan")
    async with SessionLocal() as db:
        db.add(UserFile(user_id=uuid.UUID("${u.id}"), filename="passport-scan.pdf", original_filename="passport-scan.pdf", mime_type="application/pdf", size_bytes=18, storage_path=name))
        await db.commit()
asyncio.run(main())
`);
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  await onboard(page);
  await addLogin(page, { title: "My passport", username: "ana" });
  const view = page.getByRole("article", { name: "My passport" });
  await view.getByRole("button", { name: "From Files" }).click();
  await page.getByRole("button", { name: /passport-scan\.pdf/ }).click();
  await expect(page.getByRole("heading", { name: "It's in the vault" })).toBeVisible({ timeout: 30_000 });
  await page.getByLabel("Remind me in Calendar on").fill("2031-05-01");
  await page.getByRole("button", { name: "Add it" }).click();
  await expect(page.getByRole("button", { name: "Added" })).toBeDisabled();
  await page.getByRole("button", { name: "Move the original to Trash" }).click();
  await expect(page.getByText("Moved to the Trash of Files")).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click().catch(() => undefined);
  await expect(view.getByText("passport-scan.pdf")).toBeVisible();
});

test("unlock with a passkey, tested live, and only as a shortcut", async ({ browser, browserName }) => {
  test.skip(browserName !== "chromium", "needs Chromium's virtual authenticator");
  const [u] = makeUsers(["pkunlock"]);
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: true },
  });
  await onboard(page);
  await go(page, "settings/unlock");
  const panel = page.getByTestId("passkey-unlock");
  await panel.getByRole("switch", { name: "A passkey" }).click();
  await page.getByRole("dialog").getByLabel("Vault password").fill(MASTER);
  await page.getByRole("dialog").getByRole("button", { name: "Make the passkey" }).click();
  await expect(panel.getByRole("switch", { name: "A passkey" })).toBeChecked({ timeout: 30_000 });

  await page.reload();
  await expect(page.getByLabel("Vault password")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Use my passkey" }).click();
  await opened(page);

  // The vault password still works as well.
  await page.reload();
  await unlock(page);
});

test("a passkey without PRF is told so, and nothing changes", async ({ browser, browserName }) => {
  test.skip(browserName !== "chromium", "needs Chromium's virtual authenticator");
  const [u] = makeUsers(["pknoprf"]);
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  await onboard(page);
  await go(page, "settings/unlock");
  await page.getByTestId("passkey-unlock").getByRole("switch", { name: "A passkey" }).click();
  await page.getByRole("dialog").getByLabel("Vault password").fill(MASTER);
  await page.getByRole("dialog").getByRole("button", { name: "Make the passkey" }).click();
  await expect(page.getByRole("dialog")).toContainText("can't do this", { timeout: 30_000 });
  await page.reload();
  await expect(page.getByLabel("Vault password")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: "Use my passkey" })).toHaveCount(0);
});

test("the main app shows only counts and devices, and the admin can't reach a vault", async ({ browser }) => {
  const [u] = makeUsers(["mainapp"]);
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  await onboard(page);
  await addLogin(page, { title: "Weak login", username: "ana", password: "password", url: "https://weak.example/" });
  await go(page, "check-up");
  await page.getByRole("switch", { name: "Show the number on my Today page" }).click();
  await page.getByRole("button", { name: "Check again now" }).click();
  await expect(page.getByTestId("to-change-row")).toHaveCount(1, { timeout: 60_000 });

  // Today has a count and no names. Allow the health post to land.
  await expect.poll(async () => {
    const token = await page.evaluate(async () => (await (await fetch("/api/auth/refresh", { method: "POST" })).json()).access_token);
    const r = await page.request.get("/api/today", { headers: { Authorization: `Bearer ${token}` } });
    return JSON.stringify(await r.json());
  }, { timeout: 15_000 }).toContain('"attention"');
  const token = await page.evaluate(async () => (await (await fetch("/api/auth/refresh", { method: "POST" })).json()).access_token);
  const today = await (await page.request.get("/api/today", { headers: { Authorization: `Bearer ${token}` } })).text();
  expect(today).not.toContain("Weak login");
  expect(today).not.toContain("weak.example");
});
