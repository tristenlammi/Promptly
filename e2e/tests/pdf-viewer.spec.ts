import fs from "node:fs";

import type { Page } from "@playwright/test";

import { expect, ready, stamp, test } from "../fixtures";
import { pdf, pdfForm } from "../lib/files";

/** The PDF editor: fill in a form and save it as a new version; search; change
 *  words; sign; mark up; black out; delete a page; restore from the history. */

const isBuild = (id: string) => (r: { request: () => { method: () => string }; url: () => string }) =>
  r.request().method() === "POST" && r.url().endsWith(`/api/files/${id}/pdf/build`);

async function bearer(page: Page): Promise<string> {
  const seen = page.waitForRequest((r) => !!r.headers()["authorization"] && r.url().includes("/api/"));
  await page.goto("/files");
  await ready(page);
  return (await seen).headers()["authorization"];
}

async function upload(page: Page, auth: string, name: string, file: string): Promise<string> {
  const r = await page.request.post("/api/files/", {
    headers: { Authorization: auth },
    multipart: { scope: "mine", file: { name, mimeType: "application/pdf", buffer: fs.readFileSync(file) } },
  });
  expect(r.ok()).toBeTruthy();
  return (await r.json()).id as string;
}

test("a PDF form is filled in and saved as a new version", async ({ alice: page }) => {
  test.setTimeout(120_000);
  const auth = await bearer(page);
  const id = await upload(page, auth, `e2e-form-${stamp}.pdf`, pdfForm(`e2e-form-${stamp}.pdf`));
  await page.goto(`/files/f/${id}`);
  const preview = page.getByRole("dialog").filter({ has: page.locator("#preview-title") });
  await expect(preview.getByText("Page 1 of 1")).toBeVisible({ timeout: 20_000 });

  // Fill the field.
  const field = preview.locator(".annotationLayer input").first();
  await expect(field).toBeVisible({ timeout: 20_000 });
  await field.fill("Ada Lovelace");
  await field.press("Tab");
  const save = preview.getByRole("button", { name: /Save$/ });
  await expect(save).toBeEnabled();

  // Esc while there are changes asks first.
  await preview.locator(".pdfViewer").click({ position: { x: 20, y: 20 } });
  await page.keyboard.press("Escape");
  const ask = page.getByRole("dialog", { name: "Discard your changes?" });
  await expect(ask).toBeVisible();
  await ask.getByRole("button", { name: "Cancel" }).click();

  // Save → a new version.
  const saved = page.waitForResponse(isBuild(id));
  await save.click();
  expect((await saved).ok()).toBeTruthy();
  await expect(save).toBeDisabled({ timeout: 20_000 });

  const versions = await (await page.request.get(`/api/files/${id}/versions`, { headers: { Authorization: auth } })).json();
  expect(versions.kind).toBe("pdf");
  expect(versions.versions.map((v: { source: string }) => v.source)).toEqual(["edit"]);

  // Reopened, the filled-in value is there.
  await page.reload();
  await expect(preview.locator(".annotationLayer input").first()).toHaveValue("Ada Lovelace", { timeout: 20_000 });
});

test("search, change words, mark up, delete a page, and restore from the history", async ({ alice: page }) => {
  test.setTimeout(150_000);
  const auth = await bearer(page);
  const name = `e2e-pages-${stamp}.pdf`;
  const id = await upload(page, auth, name, pdf(name, ["Tenancy terms", "Rent and deposit", "Break clause"]));
  await page.goto(`/files/f/${id}`);
  const preview = page.getByRole("dialog").filter({ has: page.locator("#preview-title") });
  await expect(preview.getByText("Page 1 of 3")).toBeVisible({ timeout: 20_000 });

  // Search finds text on page 3.
  await preview.getByRole("button", { name: "Search in the PDF" }).click();
  await preview.getByLabel("Find in this PDF").fill("break");
  await expect(preview.getByText("1 of 1")).toBeVisible({ timeout: 15_000 });
  await preview.getByRole("button", { name: "Close search" }).click();
  await expect(preview.getByText("Page 3 of 3")).toBeVisible();

  // Change the words on it.
  const sheet = (n: number) => preview.locator(`.page[data-page-number="${n}"]`);
  await preview.getByRole("button", { name: "Change words and pictures" }).click();
  await sheet(3).getByRole("button", { name: "Change: Break clause" }).click();
  await sheet(3).getByLabel("Words on the page").fill("Break clause: two months");
  await preview.getByRole("button", { name: "Select", exact: true }).click();
  // The page is drawn again with them.
  await expect(sheet(3).locator(".textLayer")).toContainText("two months", { timeout: 20_000 });

  // A note, undone and done again.
  await preview.getByRole("button", { name: "Note", exact: true }).click();
  await sheet(3).click({ position: { x: 120, y: 300 } });
  await sheet(3).getByLabel("Note", { exact: true }).last().fill("Check this clause");
  await page.keyboard.press("Escape");
  const note = sheet(3).locator('[data-mark="note"]');
  await expect(note).toHaveCount(1);
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await expect(note).toHaveCount(0);
  await page.keyboard.press("Control+y");
  await page.keyboard.press("Control+y");
  await expect(note).toHaveCount(1);

  // Delete page 2.
  await preview.getByRole("button", { name: "Pages", exact: true }).click();
  const rail = preview.getByRole("complementary", { name: "Pages" });
  await rail.getByRole("button", { name: "Page 2", exact: true }).click();
  await rail.getByRole("button", { name: "Delete page" }).click();
  await expect(preview.getByText(/Page \d of 2/)).toBeVisible();

  const saved = page.waitForResponse(isBuild(id));
  await preview.getByRole("button", { name: /Save$/ }).click();
  expect((await saved).ok()).toBeTruthy();

  // Reopened: two pages, the new words, and the note with what it says.
  await page.reload();
  await expect(preview.getByText("Page 1 of 2")).toBeVisible({ timeout: 20_000 });
  await sheet(2).scrollIntoViewIfNeeded();
  await expect(sheet(2).locator(".textLayer")).toContainText("Break clause: two months", { timeout: 20_000 });
  await sheet(2).locator('[data-mark="note"]').click({ timeout: 20_000 });
  await expect(sheet(2).getByRole("dialog", { name: "Note" }).getByLabel("Note", { exact: true })).toHaveValue("Check this clause");
  await page.keyboard.press("Escape");

  // History: restore the three-page original.
  await preview.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Version history" }).click();
  const panel = page.getByRole("complementary", { name: "Version history" });
  await panel.getByRole("button", { name: /Before an edit/ }).click();
  await expect(panel.getByText("This version has 3 pages; the file now has 2.")).toBeVisible({ timeout: 15_000 });
  await panel.getByRole("button", { name: "Restore this version" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Restore", exact: true }).click();
  await expect(preview.getByText("Page 1 of 3")).toBeVisible({ timeout: 20_000 });
});

test("a signature is kept, and what is blacked out is gone from the new PDF", async ({ alice: page }) => {
  test.setTimeout(120_000);
  const auth = await bearer(page);
  const name = `e2e-black-${stamp}.pdf`;
  const id = await upload(page, auth, name, pdf(name, ["Account 4711 secret"]));
  // One kept from an earlier run would be offered instead, so it goes before the page asks for them.
  const headers = { Authorization: auth };
  for (const s of await (await page.request.get("/api/files/pdf-signatures", { headers })).json()) await page.request.delete(`/api/files/pdf-signatures/${s.id}`, { headers });
  await page.goto(`/files/f/${id}`);
  const preview = page.getByRole("dialog").filter({ has: page.locator("#preview-title") });
  await expect(preview.getByText("Page 1 of 1")).toBeVisible({ timeout: 20_000 });
  const sheet = preview.locator('.page[data-page-number="1"]');
  await expect(sheet.locator(".textLayer")).toContainText("Account", { timeout: 20_000 });

  // Type a signature and put it down.
  await preview.getByRole("button", { name: "Sign", exact: true }).click();
  const make = page.getByRole("dialog", { name: "Your signature" });
  await make.getByRole("tab", { name: "Type" }).click();
  await make.getByLabel("Your name").fill("Alice Example");
  await make.getByRole("button", { name: "Use it" }).click();
  await expect(make).toBeHidden({ timeout: 15_000 });
  await sheet.click({ position: { x: 220, y: 420 } });
  await expect(sheet.locator('[data-mark="signature"]')).toHaveCount(1);
  await page.keyboard.press("Escape");

  // Black the words out.
  const box = (await sheet.boundingBox())!;
  const k = box.width / 612;
  await preview.getByRole("button", { name: "More tools" }).click();
  await page.getByRole("menuitem", { name: "Black out" }).click();
  await page.mouse.move(box.x + 60 * k, box.y + 40 * k);
  await page.mouse.down();
  await page.mouse.move(box.x + 400 * k, box.y + 90 * k, { steps: 6 });
  await page.mouse.up();
  const built = page.waitForResponse(isBuild(id));
  await preview.getByRole("button", { name: /Save$/ }).click();
  await page.getByRole("dialog", { name: "Black out for good?" }).getByRole("button", { name: "Save as a new PDF" }).click();
  const made = await (await built).json();
  expect(made.file_id).toBeTruthy();

  const words = await page.request.post(`/api/files/${made.file_id}/pdf/words`, {
    headers: { Authorization: auth },
    data: { index: 0, revision: (await (await page.request.get(`/api/files/${made.file_id}/pdf`, { headers: { Authorization: auth } })).json()).revision },
  });
  const seen = await words.json();
  expect(JSON.stringify(seen.blocks)).not.toContain("4711");
  expect(seen.marks.map((m: { type: string }) => m.type)).toEqual(["signature"]);

  // Next time it is one click.
  await preview.getByRole("button", { name: "Sign", exact: true }).click();
  await expect(page.getByRole("button", { name: "Use this signature" }).first()).toBeVisible();
});
