// M4: import, export, the check-up, attachments, in the browser.
import { execFileSync } from "node:child_process";

import { expect, type Page, test } from "@playwright/test";

import { addLogin, BACKEND, go, makeUsers, MASTER, onboard, opened, otherWaysIn, row, signedIn } from "./helpers";

/** Bring in passwords, at "Another file". */
async function bring(page: Page, file: { name: string; mimeType: string; buffer: Buffer }) {
  await go(page, "transfer");
  await page.getByRole("button", { name: /^Another file/ }).click();
  await page.getByLabel("Choose a file to import").setInputFiles(file);
}

test("import a browser CSV with preview and dedupe, export encrypted, re-import in a new account", async ({ browser }) => {
  const [u, u2] = makeUsers(["imp", "imp2"]);
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  await onboard(page);
  const csv = "name,url,username,password,note\nGitHub,https://github.com/login,ana,gh-Pass-1,hello\nBank,https://bank.example,me,bank-Pass-2,\nBank,https://bank.example,me,bank-Pass-2,\n";
  const csvFile = { name: "passwords.csv", mimeType: "text/csv", buffer: Buffer.from(csv) };
  await bring(page, csvFile);
  await expect(page.getByTestId("import-summary")).toHaveText("2 are new");
  await expect(page.getByText("1 is here already and gets left alone.")).toBeVisible();
  await page.getByRole("button", { name: "Bring them in" }).click();
  await expect(page.getByTestId("import-done")).toHaveText("All 2 are in", { timeout: 30_000 });
  await expect(page.getByText("Now delete the file you exported")).toBeVisible();
  await page.getByRole("button", { name: "Show my vault" }).click();
  await expect(row(page, "GitHub")).toBeVisible();

  // The same file again adds nothing.
  await bring(page, csvFile);
  await expect(page.getByTestId("import-summary")).toHaveText("Nothing new in there");
  await page.getByRole("button", { name: "Back", exact: true }).last().click();

  // A file nobody can read says so.
  await page.getByLabel("Choose a file to import").setInputFiles({ name: "cat.png", mimeType: "image/png", buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0xff, 0xfe]) });
  await expect(page.getByText("We can't read that file")).toBeVisible();

  // Encrypted export.
  await go(page, "settings/backup");
  const backup = page.getByTestId("backup");
  await backup.getByLabel("Your vault password").fill(MASTER);
  await backup.getByLabel("A password for this file").fill("export-file-password");
  await backup.getByLabel("Type it again").fill("export-file-password");
  const dl = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save the file" }).click();
  const file = await (await dl).createReadStream();
  const chunks: Buffer[] = [];
  for await (const c of file) chunks.push(c as Buffer);
  const exported = Buffer.concat(chunks);
  const text = exported.toString("utf8");
  expect(text).toContain("promptly-pw-export");
  expect(text).not.toContain("gh-Pass-1");
  expect(text).not.toContain("github");

  // The plain one needs typing EXPORT.
  await page.getByText("Moving to another app").click();
  await page.getByRole("button", { name: "Save without a lock…" }).click();
  const plain = page.getByRole("dialog", { name: "Save without a lock?" });
  await plain.getByLabel("Your vault password").fill(MASTER);
  await expect(plain.getByRole("button", { name: "Only logins, as CSV" })).toBeDisabled();
  await plain.getByLabel("Type EXPORT to go on").fill("EXPORT");
  const dl2 = page.waitForEvent("download");
  await plain.getByRole("button", { name: "Only logins, as CSV" }).click();
  expect((await dl2).suggestedFilename()).toMatch(/\.csv$/);

  // Activity notes the export, with no names.
  await go(page, "activity");
  await expect(page.getByText("Backup or copy saved").first()).toBeVisible();
  await ctx.close();

  // Opens in another account with the file's own password.
  const ctx2 = await signedIn(browser, u2);
  const p2 = await ctx2.newPage();
  await onboard(p2);
  await bring(p2, { name: "vault.json", mimeType: "application/json", buffer: exported });
  await p2.getByLabel(/This Promptly file has a password/).fill("wrong one");
  await p2.getByRole("button", { name: "Open it" }).click();
  await expect(p2.getByText("didn't open")).toBeVisible({ timeout: 30_000 });
  // Still the same file: only the password again.
  await p2.getByLabel(/This Promptly file has a password/).fill("export-file-password");
  await p2.getByRole("button", { name: "Open it" }).click();
  await expect(p2.getByTestId("import-summary")).toHaveText("2 are new", { timeout: 30_000 });
  await p2.getByRole("button", { name: "Bring them in" }).click();
  await p2.getByRole("button", { name: "Show my vault" }).click();
  await expect(row(p2, "GitHub")).toBeVisible();
  await ctx2.close();
});

test("the check-up finds weak, reused and breached, through the server's proxy", async ({ browser, browserName }) => {
  const [u] = makeUsers(["sec"]);
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  await onboard(page);
  await addLogin(page, { title: "Weak One", password: "password" });
  await addLogin(page, { title: "Reused A", password: "same-Long-Passw0rd-xyz-1!" });
  await addLogin(page, { title: "Reused B", password: "same-Long-Passw0rd-xyz-1!" });

  const toHibp: string[] = [];
  page.on("request", (r) => {
    if (!r.url().startsWith("http://localhost")) toHibp.push(r.url());
  });
  let sent = "";
  page.on("request", (r) => {
    if (r.url().endsWith("/breach/range")) sent = r.postData() ?? "";
  });

  await go(page, "check-up");
  const rows = page.getByTestId("to-change-row");
  await expect(rows).toHaveCount(3);
  // The server asks the real leak service, which now and then is slow or refuses. That isn't
  // what this test is about, so a refusal gets another go.
  const leaked = rows.filter({ hasText: "Weak One" }).getByText(/leak/i);
  for (let tries = 0; tries < 3 && !(await leaked.isVisible()); tries++) {
    await page.getByRole("button", { name: "Check again now" }).click();
    await leaked.waitFor({ timeout: 30_000 }).catch(() => undefined);
  }
  await expect(leaked).toBeVisible();
  await expect(rows.first()).toContainText("Weak One");
  await expect(rows.filter({ hasText: "Reused A" })).toContainText(/Reused B|same/i);
  // Playwright's WebKit doesn't hand over what was sent.
  if (browserName !== "webkit") expect(JSON.parse(sent).prefix).toHaveLength(5);
  // The browser itself never talked to the breach service.
  expect(toHibp).toEqual([]);
  await page.getByRole("button", { name: "Open Weak One" }).click();
  await expect(page.getByRole("article")).toBeVisible();
  await ctx.close();
});

test("attachments: encrypted upload, download to another device, delete", async ({ browser }) => {
  const [u] = makeUsers(["att"]);
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  const secret = await onboard(page);
  await addLogin(page, { title: "With File" });
  const payload = Buffer.alloc(2_500_000, "CANARYATTACHMENT");
  await page.getByLabel("Attach a file").setInputFiles({ name: "passport.pdf", mimeType: "application/pdf", buffer: payload });
  await expect(page.getByText("passport.pdf")).toBeVisible({ timeout: 60_000 });
  // On the server it's chunks of noise, with the name nowhere near them.
  const onDisk = execFileSync("docker", ["exec", BACKEND, "sh", "-c", "find /app/uploads/passwords -name '*.bin' | wc -l; grep -rl CANARYATTACHMENT /app/uploads/passwords | wc -l; find /app/uploads -name '*passport*' | wc -l"], { encoding: "utf8" }).trim().split(/\s+/);
  expect(Number(onDisk[0])).toBeGreaterThanOrEqual(3);
  expect(onDisk[1]).toBe("0");
  expect(onDisk[2]).toBe("0");

  const ctx2 = await signedIn(browser, u);
  const p2 = await ctx2.newPage();
  await p2.goto("/passwords");
  await otherWaysIn(p2, "Use my recovery sheet");
  const sheet = p2.getByRole("dialog", { name: "Use my recovery sheet" });
  await sheet.getByLabel("Secret Key").fill(secret);
  await sheet.getByLabel("Vault password").fill(MASTER);
  await sheet.getByRole("button", { name: "Open", exact: true }).click();
  await opened(p2);
  await row(p2, "With File").click();
  const dl = p2.waitForEvent("download");
  await p2.getByRole("button", { name: "Download passport.pdf" }).click();
  const stream = await (await dl).createReadStream();
  const parts: Buffer[] = [];
  for await (const c of stream) parts.push(c as Buffer);
  expect(Buffer.concat(parts).equals(payload)).toBe(true);
  await ctx2.close();

  await page.getByRole("button", { name: "Remove passport.pdf" }).click();
  await page.getByRole("dialog").getByRole("button", { name: /^Remove/ }).click();
  await expect(page.getByText("passport.pdf")).toHaveCount(0);
  await ctx.close();
});
