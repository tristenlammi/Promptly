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
  // Left by a run that was cut short: with two haircuts it asks which one.
  const span = [0, 60].map((d) => encodeURIComponent(new Date(Date.now() + d * 86_400_000).toISOString()));
  const list = await (await page.request.get(`/api/calendar/events?start=${span[0]}&end=${span[1]}`, { headers })).json();
  for (const e of (Array.isArray(list) ? list : list.events) as { title: string; event_id: string }[]) {
    if (e.title === "Haircut") await page.request.delete(`/api/calendar/events/${e.event_id}`, { headers });
  }
  const day = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
  const made = await page.request.post("/api/calendar/events", {
    headers,
    data: { title: "Haircut", start: `${day}T10:00`, end: `${day}T10:30`, timezone: "UTC" },
  });
  expect(made.ok(), await made.text()).toBe(true);
  const id = (await made.json()).event.event_id as string;
  try {
    await page.locator('button[aria-haspopup="listbox"]').first().click();
    await page.getByRole("option", { name: /E2E Mock Tools/ }).click();
    await composer(page).fill("Move my haircut to Thursday at 4 and tell bob");
    await page.getByRole("button", { name: "Send message" }).click();

    const did = page.getByRole("button", { name: /Moved Haircut and told/ });
    await expect(did).toBeVisible();
    await expect(page.locator(".promptly-message:not(.flex-row-reverse)").last()).toContainText("Tool said: Sent to");

    // Really done, once, and the half hour kept.
    const after = (await (await page.request.get(`/api/calendar/events/${id}`, { headers })).json()).event;
    const [start, end] = [new Date(after.series_start), new Date(after.series_end)];
    expect(start.toLocaleString("en-AU", { timeZone: after.tz, weekday: "long", hour: "numeric", hourCycle: "h23" })).toMatch(/Thursday.*16/);
    expect(end.getTime() - start.getTime()).toBe(30 * 60_000);
    await bob.goto("/rooms");
    await expect(bob.getByText("The haircut is on Thursday at 4 now.").first()).toBeVisible();

    await did.click();
    for (const [name, width, height] of [["desktop", 1366, 860], ["phone", 390, 844]] as const) {
      await page.setViewportSize({ width, height });
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), colorScheme === "dark");
        await expect(did).toBeVisible();
        await page.waitForTimeout(500); // the menu slides away on a phone
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(wide).toBeLessThanOrEqual(0);
        if (shots) await page.screenshot({ path: `${shots}/moved-and-told-${name}-${colorScheme}.png` });
      }
    }
  } finally {
    await page.request.delete(`/api/calendar/events/${id}`, { headers });
  }
});
