import path from "node:path";

import { expect, run, stamp, test } from "../fixtures";
import { E2E_ROOT } from "../lib/stack";
import { bearer, call } from "../lib/home";

/** Who is at home: an admin's one switch opens and closes House, at once. */
const SHOTS = process.env.LIVES_HERE_SHOTS ?? path.join(E2E_ROOT, "test-results");

test("an admin says who lives here: without it there is no House, and nobody gives it to themself", async ({ alice, bob, dana }) => {
  const plumber = `Plumber ${stamp}`;
  const mine = await bearer(alice);
  const made = await call(alice, mine, "POST", "/people/house", { card: { first: plumber, phones: [{ label: "Mobile", value: `04${String(Date.now()).slice(-8)}` }] } });
  expect(made.ok(), await made.text()).toBe(true);
  const card = (await made.json()).id;

  const lives = dana.getByRole("switch", { name: new RegExp(`${run.users.bob.username} lives here`) });
  try {
    const his = await bearer(bob);
    const book = await (await call(bob, his, "POST", "/items/open/contacts")).json();
    const house = bob.getByRole("tab", { name: "House", exact: true });
    await bob.goto(`/apps/contacts/${book.file_id}`);
    await expect(house).toBeVisible({ timeout: 20_000 });
    await house.click();
    await expect(bob.getByText(plumber).first()).toBeVisible();

    await dana.goto("/settings/server/people");
    await expect(lives).toHaveAttribute("aria-checked", "true", { timeout: 20_000 });
    await lives.click();
    await expect(lives).toHaveAttribute("aria-checked", "false");
    await dana.waitForTimeout(500);
    await dana.screenshot({ path: path.join(SHOTS, "admin-lives-here.png") });

    await bob.reload();
    // Nobody else in it: the page for an empty book; with people of their own, the tabs.
    await expect(bob.getByText("The people you know").or(bob.getByRole("tab", { name: "Everyone" }))).toBeVisible({ timeout: 20_000 });
    await expect(house).toHaveCount(0);
    await expect(bob.getByText(plumber)).toHaveCount(0);
    await bob.screenshot({ path: path.join(SHOTS, "guest-contacts.png") });
    expect((await call(bob, his, "GET", "/people/house")).status()).toBe(403);
    expect((await call(bob, his, "PATCH", "/auth/me/preferences", { lives_here: true })).ok()).toBe(false);
  } finally {
    await call(alice, mine, "DELETE", `/people/house/${card}`);
    if ((await lives.count()) && (await lives.getAttribute("aria-checked")) === "false") await lives.click();
  }
  await expect(lives).toHaveAttribute("aria-checked", "true");
});
