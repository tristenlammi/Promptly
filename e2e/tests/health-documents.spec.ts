import type { Page } from "@playwright/test";

import { expect, ready, stamp, test } from "../fixtures";

/** Attach a report in the Ask panel beside Health. The model's side is covered by the
 *  backend tests: here, that the file goes up and is sent with the message. */

async function bearer(page: Page): Promise<string> {
  const seen = page.waitForRequest((r) => !!r.headers()["authorization"] && r.url().includes("/api/"));
  await page.goto("/files");
  await ready(page);
  return (await seen).headers()["authorization"];
}

test("a report attached in the Ask panel goes with the message", async ({ alice: page }) => {
  test.setTimeout(90_000);
  const auth = await bearer(page);
  const headers = { Authorization: auth };
  await page.request.post("/api/items/store/health", { headers });
  const made = await page.request.post("/api/items", { headers, data: { kind: "health" } });
  const fileId = (await made.json()).file_id as string;
  // Installed apps add tools to every chat: don't leave it for the other tests.
  try {

    let sent: { content?: string; attachment_ids?: string[]; looking_at?: { kind?: string; id?: string } } = {};
    page.on("request", (r) => {
      if (r.method() === "POST" && /\/api\/chat\/conversations\/[^/]+\/messages$/.test(r.url())) sent = r.postDataJSON();
    });

    await page.goto(`/apps/health/${fileId}`);
    await page.getByRole("button", { name: "Ask about your health" }).first().click();
    const ask = page.getByRole("complementary", { name: "Ask" });
    const name = `bloods-${stamp}.txt`;
    await ask.locator('input[type="file"]').setInputFiles({
      name,
      mimeType: "text/plain",
      buffer: Buffer.from("Collected 28 Oct 2026 08:15\nFerritin 18 ug/L (30-500)\n"),
    });
    const chip = ask.getByRole("button", { name: `Leave out ${name}` });
    await expect(chip).toBeVisible({ timeout: 20_000 });

    // Just the file, with nothing typed.
    await ask.getByRole("button", { name: "Send" }).click();
    await expect.poll(() => sent.attachment_ids?.length, { timeout: 20_000 }).toBe(1);
    expect(sent.looking_at).toMatchObject({ kind: "item", id: fileId });
    await expect(chip).toHaveCount(0);
    await expect(ask.getByText(name).first()).toBeVisible();
  } finally {
    await page.request.delete("/api/items/store/health", { headers });
  }
});
