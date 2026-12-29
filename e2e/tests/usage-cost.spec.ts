import fs from "node:fs";
import path from "node:path";

import type { Page } from "@playwright/test";

import { expect, ready, stamp, test } from "../fixtures";

// The Usage screens say what kind of figure each cost is. The fake model
// reports tokens and no cost, like a direct provider: with no price on file
// its cost is Unknown (never $0); once an admin prices it, new calls show as
// estimates. Set USAGE_SHOTS=<folder> to keep screenshots of each state.
const SHOTS = process.env.USAGE_SHOTS;
async function shot(page: Page, name: string, at?: string): Promise<void> {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  if (at) await page.getByText(at, { exact: true }).first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

async function bearer(page: Page, to = "/chat"): Promise<string> {
  const seen = page.waitForRequest((r) => !!r.headers()["authorization"] && r.url().includes("/api/"));
  await page.goto(to);
  await ready(page);
  return (await seen).headers()["authorization"];
}

async function chat(page: Page, text: string): Promise<void> {
  await page.goto("/chat");
  await ready(page);
  await page.getByPlaceholder(/^Message Promptly/).fill(text);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.locator(".promptly-message:not(.flex-row-reverse)").last()).toContainText(/Echo #\d+/);
}

const usage = (page: Page) => page.locator("#section-usage");

test.describe.serial("usage and cost", () => {
  test.setTimeout(120_000);

  test("a model with no price shows as Unknown, and as an estimate once it has one", async ({ alice, dana }) => {
    const adminAuth = await bearer(dana, "/admin");
    const aliceAuth = await bearer(alice);
    const headers = { Authorization: adminAuth };

    // Start from "no price" for the fake model, whatever an earlier run left.
    const providers = await (await dana.request.get("/api/models", { headers })).json();
    const mock = providers.find((p: { name: string }) => p.name === "E2E Mock");
    expect(mock, "the E2E Mock provider").toBeTruthy();
    for (const m of ["e2e-mock-chat", "e2e-mock-tools", "e2e-mock-vision", "*"]) {
      await dana.request.delete(`/api/admin/usage/prices/${mock.id}/${encodeURIComponent(m)}`, { headers });
    }
    await dana.request.patch("/api/admin/app-settings", {
      headers,
      data: { display_currency: null, display_currency_rate: null },
    });

    await chat(alice, `usage check one ${stamp}`);

    // The ledger has the call, and its cost is unknown: not zero.
    // (The row is written as the reply's stream ends, a moment after its last word shows.)
    const byModel = async () =>
      (await (await alice.request.get("/api/usage/me/by-model?days=7", { headers: { Authorization: aliceAuth } })).json()) as {
        model_id: string;
        calls_window: number;
        prompt_tokens_window: number;
        unknown_cost_calls_window: number;
        estimated_cost_usd_window: number;
      }[];
    await expect.poll(async () => (await byModel()).find((r) => r.model_id === "e2e-mock-chat")?.unknown_cost_calls_window ?? 0).toBeGreaterThan(0);
    const mine = (await byModel()).find((r) => r.model_id === "e2e-mock-chat")!;
    expect(mine.calls_window).toBeGreaterThan(0);
    expect(mine.prompt_tokens_window).toBeGreaterThan(0);
    expect(mine.unknown_cost_calls_window).toBeGreaterThan(0);

    await alice.goto("/settings/you/usage");
    await ready(alice);
    const panel = usage(alice);
    await expect(panel.getByRole("heading", { name: "Usage & cost" })).toBeVisible();
    await expect(panel.getByText("Costs are in US dollars", { exact: false })).toBeVisible();
    // "Unknown" on a fresh server; "… + unknown" where an earlier run left priced calls too.
    await expect(panel.locator("[data-cost-kind]").filter({ hasText: /unknown/i }).first()).toBeVisible();
    await expect(panel.getByText(/had no known cost and (is|are) not in the total/)).toBeVisible();
    await expect(panel.getByRole("cell", { name: "Chat replies" })).toBeVisible();
    // The old claims are gone.
    await expect(panel.getByText("AUD")).toHaveCount(0);
    await expect(panel.locator('[title*="Estimated from provider list pricing"]')).toHaveCount(0);
    await shot(alice, "01-usage-unknown-cost-top");
    await shot(alice, "01-usage-unknown-cost-tables", "What it was for");

    // The admin prices the model and sets a second currency.
    await dana.goto("/settings/server/costs");
    await ready(dana);
    const prices = dana.getByRole("region", { name: "Model prices" });
    await expect(prices).toBeVisible();
    await expect(prices.getByText(/no price, so what (it costs|they cost) is recorded as unknown/)).toBeVisible();
    await shot(dana, "02-admin-prices-unknown", "Model prices");

    const row = prices.getByRole("row").filter({ hasText: /E2E Mock Chat|e2e-mock-chat/ }).first();
    await row.getByRole("spinbutton", { name: /^Input price/ }).fill("2");
    await row.getByRole("spinbutton", { name: /^Output price/ }).fill("8");
    await row.getByRole("button", { name: "Save" }).click();
    await expect(row.getByText("Your price")).toBeVisible();

    const money = dana.getByRole("region", { name: "Currency and spending limit" });
    await money.getByLabel("Second currency").fill("AUD");
    await money.getByLabel("1 USD equals").fill("1.5");
    await money.getByRole("button", { name: "Save" }).click();
    await expect(money.getByText("Saved.")).toBeVisible();
    await shot(dana, "03-admin-prices-set", "Model prices");

    await chat(alice, `usage check two ${stamp}`);

    await expect.poll(async () => (await byModel()).find((r) => r.model_id === "e2e-mock-chat")?.estimated_cost_usd_window ?? 0).toBeGreaterThan(0);
    const priced = (await byModel()).find((r) => r.model_id === "e2e-mock-chat")!;
    // History isn't rewritten: the earlier call is still unknown.
    expect(priced.unknown_cost_calls_window).toBeGreaterThan(0);
    const summary = await (await alice.request.get("/api/usage/me/summary?days=7", { headers: { Authorization: aliceAuth } })).json();
    expect(summary.estimated_cost_usd_window).toBeGreaterThan(0);
    expect(summary.display_currency).toBe("AUD");

    await alice.goto("/settings/you/usage");
    await ready(alice);
    await expect(usage(alice).locator('[data-cost-kind="estimated"]').first()).toContainText("est.");
    await expect(usage(alice).getByText(/is an estimate \(tokens x the price on file\)/)).toBeVisible();
    await expect(usage(alice).getByText("1 USD = 1.5 AUD, a rate set by your admin, not a live one.", { exact: false })).toBeVisible();
    await shot(alice, "04-usage-estimated-cost-top");
    await shot(alice, "04-usage-estimated-cost-tables", "What it was for");

    await dana.goto("/settings/server/costs");
    await ready(dana);
    await expect(dana.getByText("What it was for").first()).toBeVisible();
    // Everything on the screen has its numbers before it is photographed.
    await expect(dana.getByRole("cell", { name: "E2E Mock Chat" }).first()).toBeVisible();
    await expect(dana.getByText("Loading…")).toHaveCount(0);
    await expect(dana.locator(".animate-spin")).toHaveCount(0);
    await shot(dana, "05-admin-analytics-top");
    await shot(dana, "05-admin-analytics-tables", "What it was for");

    // Leave the server as it was found.
    await dana.request.delete(`/api/admin/usage/prices/${mock.id}/e2e-mock-chat`, { headers });
    await dana.request.patch("/api/admin/app-settings", {
      headers,
      data: { display_currency: null, display_currency_rate: null },
    });
  });
});
