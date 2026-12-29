// One message, two apps: "Move my haircut to Thursday and tell bob". The chat
// is sent with only the tools those words need, finds the event by its name,
// moves it, sends the message, and says so on one line.
import { expect, ready, test } from "../fixtures";
import type { Page } from "@playwright/test";

const shots = process.env.E2E_SHOTS_DIR;
const composer = (page: Page) => page.getByPlaceholder(/^Message Promptly/);

async function auth(page: Page): Promise<string> {
  const seen = page.waitForRequest((r) => r.url().includes("/api/") && !!r.headers().authorization);
  await page.goto("/chat");
  await ready(page);
  return (await seen).headers().authorization;
}

test("moves an event and tells someone, from one message", async ({ alice: page, bob }) => {
  const headers = { Authorization: await auth(page) };
  const day = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
  const made = await page.request.post("/api/calendar/events", {
    headers,
    data: { title: "Haircut", start: `${day}T10:00`, end: `${day}T10:30`, timezone: "UTC" },
  });
  expect(made.ok(), await made.text()).toBe(true);
  const id = (await made.json()).id as string;
  try {
    await page.locator('button[aria-haspopup="listbox"]').first().click();
    await page.getByRole("option", { name: /E2E Mock Tools/ }).click();
    await composer(page).fill("Move my haircut to Thursday at 4 and tell bob");
    await page.getByRole("button", { name: "Send message" }).click();

    const did = page.getByRole("button", { name: /Moved Haircut and told/ });
    await expect(did).toBeVisible();
    await expect(page.locator(".promptly-message:not(.flex-row-reverse)").last()).toContainText("Tool said: Sent to");

    // Really done, once, and the half hour kept.
    const after = await (await page.request.get(`/api/calendar/events/${id}`, { headers })).json();
    expect(after.start).toMatch(/T16:00/);
    expect(after.end).toMatch(/T16:30/);
    expect(new Date(after.start.slice(0, 10)).getUTCDay()).toBe(4);
    await bob.goto("/rooms");
    await expect(bob.getByText("The haircut is on Thursday at 4 now.").first()).toBeVisible();

    await did.click();
    for (const [name, width, height] of [["desktop", 1366, 860], ["phone", 390, 844]] as const) {
      await page.setViewportSize({ width, height });
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        await expect(did).toBeVisible();
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(wide).toBeLessThanOrEqual(0);
        if (shots) await page.screenshot({ path: `${shots}/moved-and-told-${name}-${colorScheme}.png` });
      }
    }
  } finally {
    await page.request.delete(`/api/calendar/events/${id}`, { headers });
  }
});
