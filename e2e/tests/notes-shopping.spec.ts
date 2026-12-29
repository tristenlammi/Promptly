import { expect, test } from "../fixtures";
import { card, line, notesReady, scan } from "../lib/notes";

/** The one shopping list, on a phone: things typed into the line go on it,
 *  Start shopping shows one aisle at a time, ticks without reception are
 *  kept and sent later, and finishing it can be undone. */

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

type Item = { text: string; checked: boolean; aisle: string | null };

test("shopping, one aisle at a time", async ({ alice: page }) => {
  test.setTimeout(150_000);
  const auth = await notesReady(page);
  const headers = { Authorization: auth };
  // Whatever an earlier spec called "Shopping" isn't today's list.
  for (const n of ((await (await page.request.get("/api/notes?limit=200", { headers })).json()).notes as { id: string; title: string; is_owner: boolean }[]).filter((x) => x.is_owner && /^(shopping|groceries)/i.test(x.title)))
    await page.request.delete(`/api/notes/${n.id}/forever`, { headers });
  await page.reload();

  await page.getByRole("textbox", { name: "Write anything" }).fill("oat milk, bananas and dishwasher tablets");
  await page.getByRole("button", { name: "Add 3 things to Shopping" }).click();
  const shopping = card(page, "Shopping");
  await expect(line(shopping, "Bananas")).toBeVisible();
  const items = async (): Promise<Item[]> => {
    const id = (await (await page.request.get("/api/notes/shopping", { headers })).json()).note_id;
    return id ? (await (await page.request.get(`/api/notes/${id}`, { headers })).json()).note.items : [];
  };
  await expect.poll(async () => (await items()).map((i) => `${i.text}:${i.aisle}`).sort().join()).toBe("Bananas:produce,Dishwasher tablets:household,Oat milk:dairy");

  await shopping.getByRole("button", { name: "Start shopping" }).tap();
  const shop = page.getByRole("dialog", { name: /^Shopping:/ });
  await expect(shop).toHaveAccessibleName("Shopping: Fruit and veg");
  await expect(line(shop, "Oat milk")).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(await scan(page, "shopping", "[role=dialog]")).toEqual([]);

  // The last thing of an aisle: the next one comes by itself. No reception.
  await page.context().setOffline(true);
  await line(shop, "Bananas").tap();
  await expect(shop).toHaveAccessibleName("Shopping: Milk, cheese and eggs");
  await line(shop, "Oat milk").tap();
  await expect(shop).toHaveAccessibleName("Shopping: Cleaning and home");
  await page.context().setOffline(false);
  await expect.poll(async () => (await items()).filter((i) => i.checked).map((i) => i.text).sort().join(), { timeout: 30_000 }).toBe("Bananas,Oat milk");

  await line(shop, "Dishwasher tablets").tap();
  await expect(shop.getByText("That’s everything")).toBeVisible();
  await shop.getByRole("button", { name: "Finish the shop" }).tap();
  await expect(shop).toHaveCount(0);
  await expect(page).toHaveURL(/\/notes\/?$/);
  await expect.poll(async () => (await items()).length).toBe(0);
  await page.getByRole("button", { name: "Undo" }).tap();
  await expect.poll(async () => (await items()).filter((i) => i.checked).length).toBe(3);
});
