import { type Locator, type Page } from "@playwright/test";

import { expect, test } from "../fixtures";

/** Today as a grid: a tile goes where it is put, a corner makes it larger or
 *  smaller, only what is in the way moves, and it is all still so after a reload. */

const iso = (days: number) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);
const suggestions = () =>
  Array.from({ length: 7 }, (_, i) => ({
    id: `00000000-0000-4000-8000-00000000000${i}`, kind: i % 2 ? "task" : "event", about: "mail", title: `Thing ${i + 1}`, day: iso(i + 1), end: iso(i + 1), time: "", end_time: "", place: "", note: "", url: "/mail", from: "Kate",
  }));

/** The page as it is, with a few tiles that always have something to say. */
async function today(page: Page) {
  const left = { items: suggestions() };
  await page.route(/\/api\/today(\?|$)/, async (route) => {
    const real = await (await route.fetch()).json();
    await route.fulfill({
      json: {
        ...real,
        brief: null,
        suggestions: { on: true, items: left.items, more: 0 },
        sections: {
          ...real.sections,
          study: { file_id: "s", url: "/today", due: 4, new: 1, review: 3, done_today: 0, streak: 2, studied_today: false },
          journal: { file_id: "j", url: "/today", wrote_today: false, words_today: 0, mood: null, streak: 6, total: 80 },
        },
      },
    });
  });
  await page.route(/\/api\/suggestions\/[^/]+\/(accept|dismiss)/, async (route) => {
    const id = route.request().url().split("/").at(-2);
    left.items = left.items.filter((s) => s.id !== id);
    await route.fulfill({ json: { url: "/calendar", undo: true } });
  });
  await page.goto("/today");
  await expect(page.getByRole("region", { name: "Suggestions" })).toBeVisible({ timeout: 20_000 });
}

const reset = async (page: Page) => {
  await page.getByRole("button", { name: "Customise" }).first().click();
  await page.getByRole("button", { name: "Put it back as it came" }).click();
  await page.getByRole("button", { name: "Done", exact: true }).first().click();
};
const boxOf = async (l: Locator) => (await l.boundingBox())!;
/** Where it lies on the board, however far the page is scrolled. */
const lies = (l: Locator) =>
  l.evaluate((el) => {
    const [a, b] = [el.getBoundingClientRect(), el.closest('[data-testid="today-board"]')!.getBoundingClientRect()];
    return { x: Math.round(a.x - b.x), y: Math.round(a.y - b.y), width: Math.round(a.width), height: Math.round(a.height) };
  });
const settled = (page: Page) => page.waitForTimeout(450);
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, drop = true) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 6 });
  await page.mouse.move(to.x, to.y, { steps: 6 });
  if (drop) await page.mouse.up();
}
const middle = (b: { x: number; y: number; width: number; height: number }) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
const kept = (page: Page) => page.waitForResponse((r) => r.url().includes("/me/preferences") && r.request().method() === "PATCH");

test("a tile goes where it is put, grows by its corner, and stays so", async ({ alice: page }) => {
  await today(page);
  await reset(page);
  const tile = (key: string) => page.locator(`[data-tile="${key}"]`);
  await page.getByRole("button", { name: "Customise" }).first().click();
  await settled(page);
  /** By its middle or its corner, so far from where it is. */
  const pull = async (key: string, by: "middle" | "corner", dx: number, dy: number) => {
    // In the middle: near the edge the board scrolls along with what is in hand.
    await tile(key).evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
    const b = await boxOf(tile(key));
    const from = by === "middle" ? middle(b) : { x: b.x + b.width - 2, y: b.y + b.height - 2 };
    const saved = kept(page);
    await drag(page, from, { x: from.x + dx, y: from.y + dy });
    await saved;
    await settled(page);
    return lies(tile(key));
  };

  // Moved down by two: the gap it leaves stays a gap.
  const [first, study] = [await lies(tile("journal")), await lies(tile("study"))];
  const moved = await pull("journal", "middle", 0, 168);
  expect(moved.y).toBe(first.y + 168);
  expect(moved.x).toBe(first.x);
  if (study.y + study.height <= first.y || study.x !== first.x) expect(await lies(tile("study"))).toEqual(study);

  // Pulled by its corner, then further than it goes.
  const larger = await pull("journal", "corner", -90, 84);
  expect(larger.width).toBeLessThan(moved.width - 80);
  expect(larger.height).toBe(moved.height + 84);
  const least = await pull("journal", "corner", -500, -500);
  expect(least.width).toBeGreaterThan(150);
  expect(least.height).toBe(154);

  // Undo, one step at a time, and Escape while it is in hand.
  let saved = kept(page);
  await page.getByRole("button", { name: "Undo" }).click();
  await saved;
  await settled(page);
  expect(await lies(tile("journal"))).toEqual(larger);
  const at = middle(await boxOf(tile("journal")));
  await drag(page, at, { x: at.x + 200, y: at.y - 100 }, false);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await settled(page);
  expect(await lies(tile("journal"))).toEqual(larger);

  // The same with the keys.
  saved = kept(page);
  await tile("journal").getByRole("button", { name: /^Journal: move/ }).press("ArrowDown");
  await saved;
  await settled(page);
  expect((await lies(tile("journal"))).y).toBe(larger.y + 84);

  await page.getByRole("button", { name: "Done", exact: true }).first().click();
  await settled(page);
  const places = () => page.locator("[data-tile]").evaluateAll((all) => all.map((el) => `${(el as HTMLElement).dataset.tile} ${(el as HTMLElement).style.gridArea}`).sort());
  const before = await places();
  await page.reload();
  await expect(tile("journal")).toBeVisible({ timeout: 20_000 });
  await settled(page);
  expect(await places()).toEqual(before);
  await reset(page);
});

test("suggestions: one or five, and the next comes up", async ({ alice: page }) => {
  await today(page);
  await reset(page);
  const strip = page.getByRole("region", { name: "Suggestions" });
  const shown = strip.getByRole("button", { name: /^Not this one: / });
  await expect(shown).toHaveCount(3);
  await strip.getByRole("button", { name: "Not this one: Thing 1" }).click();
  await expect(shown).toHaveCount(3);
  await expect(strip.getByText("Thing 4")).toBeVisible();

  const tile = page.locator('[data-tile="suggestions"]');
  const size = async (by: number) => {
    await page.getByRole("button", { name: "Customise" }).first().click();
    await settled(page);
    await tile.scrollIntoViewIfNeeded();
    const b = await boxOf(tile);
    const saved = kept(page);
    await drag(page, { x: b.x + b.width - 2, y: b.y + b.height - 2 }, { x: b.x + b.width - 2, y: b.y + b.height - 2 + by });
    await saved;
    await page.getByRole("button", { name: "Done", exact: true }).first().click();
    await settled(page);
  };
  await size(-600);
  await expect(shown).toHaveCount(1);
  await expect(strip.getByText("5 more")).toBeVisible();
  await strip.getByRole("button", { name: "Remind me: Thing 2" }).click();
  await expect(strip.getByText("Thing 3")).toBeVisible();
  await expect(shown).toHaveCount(1);
  await size(500);
  await expect(shown).toHaveCount(5);
  await reset(page);
});
