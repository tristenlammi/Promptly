import type { Page } from "@playwright/test";

import { dock, expect, ready, stamp, test } from "../fixtures";
import { invite, join, phone, skipSetup } from "../lib/joining";
import { inBackend } from "../lib/stack";

/** A new person's first days on Today: say hi, a photo, a first question; gone
 *  when it's closed, and then one quiet offer at a time. */

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

/** As if everything they've done on Today so far was this many days ago. */
function daysLater(name: string, days: number) {
  inBackend(`
from datetime import datetime, timedelta
from sqlalchemy import select
from app.auth.models import User
from app.invites.models import MemberSetup
ago = timedelta(days=${days})
row = await db.scalar(select(MemberSetup).join(User, User.id == MemberSetup.user_id).where(User.username == "${name}"))
row.created_at -= ago
if row.first_until:
    row.first_until -= ago
row.offers = {k: {**v, "at": (datetime.fromisoformat(v["at"]) - ago).isoformat()} if v.get("at") else v for k, v in row.offers.items()}
`);
}

const tile = (page: Page) => page.getByTestId("today-beginning");

test("the first days: say hi, add a photo, close it", async ({ dana: admin, browser }) => {
  test.setTimeout(240_000);
  const name = `Ida${stamp}`;
  const page = await phone(browser);
  await join(page, await invite(admin, name), name);
  await skipSetup(page);
  await expect(tile(page)).toBeVisible();

  // Rooms is in the phone's bar, and the AI is called Ask there.
  await expect(dock(page).getByRole("link", { name: "Ask", exact: true })).toHaveAttribute("href", "/chat");
  await expect(dock(page).getByRole("link", { name: /^Rooms/ })).toBeVisible();

  // One tap says hi; Undo takes it back.
  const face = tile(page).getByRole("button", { name: /^Say hi to / }).first();
  const who = (await face.getAttribute("aria-label"))!.replace("Say hi to ", "");
  await face.click();
  await expect(tile(page).getByRole("link", { name: `You said hi to ${who}. Open Rooms` })).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(tile(page).getByRole("button", { name: `Say hi to ${who}` })).toBeVisible();

  // A photo goes into Photos, and that part is done.
  await page.getByTestId("beginning-photo").setInputFiles({ name: `first-${stamp}.png`, mimeType: "image/png", buffer: PNG });
  await expect(page).toHaveURL(/\/photos/);
  await expect(async () => {
    await page.goto("/today");
    await expect(tile(page)).toBeVisible({ timeout: 5_000 });
    await expect(tile(page).getByRole("button", { name: "Add a photo" })).toHaveCount(0);
  }).toPass({ timeout: 60_000 });

  // Closed is closed, also after a reload.
  await tile(page).getByRole("button", { name: "Close this for good" }).click();
  await expect(tile(page)).toHaveCount(0);
  await page.reload();
  await ready(page);
  await expect(page.locator("#board")).toBeVisible();
  await expect(tile(page)).toHaveCount(0);
  await expect(page.getByTestId("today-offer")).toHaveCount(0);

  // Some days on, one thing is offered; a no is for good, and the next one waits.
  daysLater(name, 9);
  await page.reload();
  const offer = page.getByTestId("today-offer");
  await expect(offer).toBeVisible({ timeout: 20_000 });
  const first = await offer.getAttribute("data-offer");
  await offer.getByRole("button", { name: "No thanks. Don't offer this again" }).click();
  await expect(offer).toHaveCount(0);
  daysLater(name, 4);
  await page.reload();
  await expect(offer).toBeVisible({ timeout: 20_000 });
  expect(await offer.getAttribute("data-offer")).not.toBe(first);
  await page.context().close();
});

test("it goes by itself after a week, and someone who was here before never sees it", async ({ dana: admin, browser, alice }) => {
  test.setTimeout(180_000);
  await alice.goto("/today");
  await ready(alice);
  await expect(alice.locator("#board")).toBeVisible();
  await expect(tile(alice)).toHaveCount(0);
  await expect(alice.getByTestId("today-offer")).toHaveCount(0);

  const name = `Jo${stamp}`;
  const page = await phone(browser);
  await join(page, await invite(admin, name), name);
  await skipSetup(page);
  await expect(tile(page)).toBeVisible();
  daysLater(name, 8);
  await page.reload();
  await ready(page);
  await expect(page.locator("#board")).toBeVisible();
  await expect(page.getByTestId("today-offer")).toBeVisible({ timeout: 20_000 });
  await expect(tile(page)).toHaveCount(0);
  await page.context().close();
});
