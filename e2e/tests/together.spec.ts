import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import type { Page } from "@playwright/test";

import { expect, ready, test } from "../fixtures";
import { BACKEND, E2E_ROOT } from "../lib/stack";

/** Everything about a trip, an event and a person, on their own pages: found by
 *  itself, each person's own view, and "Add" / "Not this" for what might belong. */

function seed(action: "setup" | "remove"): { trip: string; contact: string; event: string } {
  const out = execFileSync("docker", ["exec", "-i", BACKEND, "python", "-", action], { input: fs.readFileSync(path.join(E2E_ROOT, "seed", "together.py"), "utf8"), encoding: "utf8" });
  return JSON.parse(out.split(/\r?\n/).find((l) => l.startsWith("E2E_RESULT "))!.slice("E2E_RESULT ".length));
}

let ids: ReturnType<typeof seed>;
test.beforeAll(() => {
  ids = seed("setup");
});
test.afterAll(() => {
  seed("remove");
});

const openTrip = async (page: Page) => {
  const [file, trip] = ids.trip.split(":");
  await page.goto(`/apps/trip/${file}?trip=${trip}`);
  await expect(page.getByTestId("trip-overview")).toBeVisible({ timeout: 20_000 });
};
const group = (page: Page, key: string) => page.getByTestId(`together-${key}`);

test("a trip shows what belongs to it, and learns yes and no", async ({ alice }) => {
  await openTrip(alice);
  await expect(alice.getByTestId("together-next")).toContainText("Bali: buy travel insurance");
  await expect(group(alice, "mail")).toContainText("Reservation QX7K2P confirmed");
  await expect(group(alice, "mail")).toContainText("Has booking number QX7K2P");
  await expect(group(alice, "files")).toContainText("Bali travel insurance.pdf");
  await expect(group(alice, "money")).toContainText("$2,100 so far");
  // The newsletter, the bill and the tax return aren't about the trip.
  for (const other of ["Bali from $399 return", "Your bill is ready", "Tax return 2026.pdf"]) await expect(alice.getByText(other)).toHaveCount(0);

  const tips = group(alice, "might").locator("li").filter({ hasText: "Bali tips" });
  await expect(tips).toContainText("Only you will see it here");
  await tips.getByRole("button", { name: "Add" }).click();
  await expect(tips).toHaveCount(0);
  await alice.getByRole("button", { name: "Not this: Ubud walking map.pdf" }).click();
  await expect(alice.getByText("Ubud walking map.pdf")).toHaveCount(0);
  await alice.reload();
  await group(alice, "mail").getByRole("button", { name: "See all" }).click();
  await expect(group(alice, "mail")).toContainText("Bali tips");
  await expect(group(alice, "files")).toContainText("Bali travel insurance.pdf");
  await expect(alice.getByText("Ubud walking map.pdf")).toHaveCount(0);
});

test("someone the trip is shared with sees their own things, not mine", async ({ bob }) => {
  await openTrip(bob);
  await expect(group(bob, "mail")).toContainText("Booking confirmed: morning yoga in Ubud");
  await expect(group(bob, "notes")).toContainText("Bali: what to eat");
  await expect(group(bob, "notes")).toContainText("Bali playlist");
  for (const hers of ["Reservation QX7K2P", "Bali tips", "Bali presents for Bob", "insurance.pdf", "buy travel insurance"]) await expect(bob.getByText(hers)).toHaveCount(0);
});

test("an event and a person have theirs, and Ctrl+K opens the pages", async ({ alice }) => {
  await alice.goto(`/calendar?event=${ids.event}`);
  await expect(group(alice, "trips")).toContainText("Bali trip");
  await expect(group(alice, "mail")).toContainText("Cooking class booking confirmed");

  const [file, contact] = ids.contact.split(":");
  await alice.goto(`/people/c/${file}/${contact}`);
  await expect(alice.getByTestId("together-next")).toContainText("Give Sam Okafor the ladder back");
  await expect(group(alice, "mail")).toContainText("Saturday football");
  await expect(alice.getByTestId("together-next")).toContainText("Bali trip");

  await alice.goto("/chat");
  await ready(alice);
  await alice.keyboard.press("Control+k");
  await alice.getByRole("dialog").getByRole("textbox").first().fill("bali");
  await alice.getByTestId("palette-pages").getByRole("button", { name: /Bali trip/ }).click();
  await expect(alice.getByTestId("trip-overview")).toBeVisible({ timeout: 20_000 });
});
