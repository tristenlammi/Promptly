// Plan 13.5: hostile text wherever text can come from, in the real vault UI. Nothing here
// may run. Each payload tries to set a flag, and each screen it shows on is opened.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { expect, type Page, test } from "@playwright/test";

import { BACKEND, go, makeUsers, newEntry, onboard, opened, row, signedIn } from "./helpers";

test.describe.configure({ timeout: 300_000 });

const P = (tag: string) => `<img src=x onerror="window.__xss=(window.__xss||[]).concat('${tag}')"><svg onload="window.__xss='${tag}'"><script>window.__xss='${tag}'</script>"'\`><a href="javascript:window.__xss='${tag}'">x</a>`;

async function clean(page: Page, where: string) {
  await page.waitForTimeout(250);
  expect(await page.evaluate(() => (window as unknown as { __xss?: unknown }).__xss), `script ran on ${where}`).toBeUndefined();
  // Rendered as text: no element made from the payload exists.
  expect(await page.locator("img[src='x'], svg[onload], a[href^='javascript:']").count(), `markup made on ${where}`).toBe(0);
}

test("payloads in every field of an item show as text on every screen", async ({ browser }) => {
  const [u] = makeUsers(["xss"]);
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" && /Content Security Policy/.test(m.text())) errors.push(m.text());
  });
  await onboard(page);

  for (const kind of ["Login", "Note", "Card", "Name and address", "Wi-Fi", "API key", "SSH key", "Bank account", "ID"] as const) {
    const sheet = await newEntry(page, kind);
    if (kind === "Login") await sheet.getByRole("button", { name: "Add a code or a note" }).click();
    await sheet.getByRole("button", { name: "More choices" }).click();
    await sheet.getByRole("button", { name: "Add a field" }).click();
    // Every text box in the editor gets the payload.
    const boxes = sheet.locator("input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=date]):not([type=number]):not([type=range]), textarea");
    const n = await boxes.count();
    for (let i = 0; i < n; i++) {
      const box = boxes.nth(i);
      if ((await box.isEditable()) && !/^One-time code/.test((await box.evaluate((e) => (e as HTMLInputElement).labels?.[0]?.textContent ?? "")))) await box.fill(P(`${kind}-${i}`)).catch(() => undefined);
    }
    await sheet.getByRole("button", { name: "Save", exact: true }).click();
    await expect(sheet).toHaveCount(0);
    await clean(page, `the list with a ${kind}`);
  }
  // Each of them opened, and its card with it.
  const entries = page.getByRole("list", { name: "Items" }).locator(".pw-row-open");
  await expect(entries).toHaveCount(9);
  for (let i = 0; i < 9; i++) {
    await entries.nth(i).click();
    await expect(page.getByRole("article")).toContainText("onerror");
    await clean(page, `entry ${i}`);
  }

  for (const screen of ["codes", "cards", "other", "check-up", "check-up/better", "duplicates", "trash", "archive", "activity", "devices", "family", "sends", "aliases", "generator"]) {
    await go(page, screen);
    await clean(page, screen);
  }

  // A vault name, and a folder name.
  await go(page, "family");
  await page.getByRole("button", { name: /New shared vault/ }).click();
  await page.getByRole("dialog").getByLabel("Name").fill(P("vault"));
  await page.getByRole("dialog").getByRole("button", { name: "Make it" }).click();
  await expect(page.getByTestId("shared-vault")).toBeVisible();
  await clean(page, "a shared vault");

  // Searching those entries.
  await go(page, "all");
  await page.keyboard.press("Control+K");
  await page.keyboard.type("onerror");
  await expect(entries.first()).toBeVisible();
  await clean(page, "search");
  await page.keyboard.press("Escape");
  expect(errors, "CSP had to step in, meaning markup got into the page").toEqual([]);
});

test("a malicious import shows as text, and a hostile link is never live", async ({ browser }) => {
  const [u] = makeUsers(["xssimp"]);
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  await onboard(page);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-xss-"));
  const file = path.join(dir, "chrome.csv");
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
  fs.writeFileSync(
    file,
    `name,url,username,password,note\n${q(P("imp-name"))},${q("javascript:window.__xss='url'")},${q(P("imp-user"))},${q("Pw-1!")},${q(P("imp-note"))}\n${q("Bad url")},${q("data:text/html,<script>parent.__xss=1</script>")},u,p,n\n`,
  );
  await go(page, "transfer");
  await page.getByRole("button", { name: /^Another file/ }).click();
  await page.getByLabel("Choose a file to import").setInputFiles(file);
  await page.waitForTimeout(800);
  await clean(page, "the import preview");
  await page.getByRole("button", { name: "Bring them in" }).click();
  await expect(page.getByTestId("import-done")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Show my vault" }).click();
  await clean(page, "the list after importing");
  await row(page, "Bad url").click();
  await clean(page, "the item");
  // Whatever's shown for those addresses, neither is a link you can click into a script.
  expect(await page.locator("a[href^='data:'], a[href^='javascript:']").count()).toBe(0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("hostile mail stays text in the check-up", async ({ browser }) => {
  const [u] = makeUsers(["xssmail"]);
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  await onboard(page);
  const subject = `Your password was changed ${P("mail-subject")}`;
  execFileSync("docker", ["exec", "-i", BACKEND, "python"], {
    encoding: "utf8",
    input: `
import asyncio, uuid
from datetime import datetime, timezone
import app.db_models
from app.database import SessionLocal
from app.mail.models import MailAccount, MailFolder, MailMessage
async def main():
    async with SessionLocal() as db:
        acc = MailAccount(user_id=uuid.UUID("${u.id}"), email=f"{uuid.uuid4().hex[:8]}@example.com", imap_host="localhost", imap_port=993, imap_security="ssl", smtp_host="localhost", smtp_port=465, smtp_security="ssl", username="x", secret_encrypted="x")
        db.add(acc)
        await db.flush()
        f = MailFolder(account_id=acc.id, path="INBOX", name="Inbox", role="inbox")
        db.add(f)
        await db.flush()
        db.add(MailMessage(account_id=acc.id, folder_id=f.id, uid=7, thread_key=uuid.uuid4().hex, subject=${JSON.stringify(subject)}, from_name=${JSON.stringify(P("mail-from"))}, from_addr="security@instagram.com", sent_at=datetime.now(timezone.utc), body_text="x"))
        await db.commit()
asyncio.run(main())
`,
  });
  const sheet = await newEntry(page);
  await sheet.getByLabel("Website or app").fill("instagram.com");
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await go(page, "check-up");
  await expect(page.getByTestId("mail-alerts")).toContainText("onerror");
  await clean(page, "a security email");
});

test("a Send's contents can't run on the public page", async ({ browser }) => {
  const [u] = makeUsers(["xsssend"]);
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  await onboard(page);
  await go(page, "sends");
  await page.getByRole("button", { name: "New link" }).click();
  await page.getByLabel("What is it?").fill(P("send-title"));
  await page.getByLabel("What to send").fill(P("send-text"));
  await page.getByRole("button", { name: "Make the link" }).click();
  const link = (await page.getByTestId("send-link").textContent())!.trim();
  const stranger = await (await browser.newContext()).newPage();
  await stranger.goto(link);
  await stranger.getByRole("button", { name: "Open" }).click();
  await expect(stranger.getByTestId("send-text")).toContainText("onerror");
  await clean(stranger, "the public Send page");
  // A hostile id or fragment reads as an incomplete link.
  const bad = await (await browser.newContext()).newPage();
  await bad.goto(`/passwords/send/${encodeURIComponent("<img src=x onerror=alert(1)>")}#<script>`);
  await expect(bad.getByText("This link is incomplete")).toBeVisible();
  await clean(bad, "a hostile Send link");
});
