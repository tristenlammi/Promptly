// "Seen" in Rooms, with everybody's own page open: the reader's picture stands
// left of the word, under the last of your messages they have read. It goes
// down as they read on, and stays when they answer. In a group everyone's
// picture is there, the word says when that's all of them, and a press tells
// who. Also when everything new is on the screen at once and nothing scrolls.
import { type Locator, type Page } from "@playwright/test";

import { expect, run, stamp, test } from "../fixtures";

const log = (page: Page) => page.getByRole("log");
const box = (page: Page) => page.getByRole("textbox", { name: /^Message/ }).first();
const seen = (page: Page): Locator => log(page).locator(".rm-seen");

async function bearer(page: Page): Promise<string> {
  const first = page.waitForRequest((r) => !!r.headers()["authorization"] && r.url().includes("/api/"));
  await page.goto("/rooms/");
  return (await first).headers()["authorization"];
}

async function say(page: Page, words: string) {
  await box(page).fill(words);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(log(page).getByText(words)).toBeVisible();
}

async function group(page: Page, auth: string, name: string, people: string[]): Promise<{ id: string; room_id: string }> {
  const headers = { Authorization: auth };
  const made = await page.request.post("/api/rooms/spaces", { headers, data: { name } });
  expect(made.ok(), await made.text()).toBe(true);
  const it = await made.json();
  const added = await page.request.post(`/api/rooms/spaces/${it.id}/members`, { headers, data: { user_ids: people } });
  expect(added.ok(), await added.text()).toBe(true);
  return it;
}

/** The words the mark stands right under. */
const above = (mark: Locator) => mark.evaluate((el) => el.closest("[data-id], .rm-seen")?.previousElementSibling?.textContent ?? "");

test("in a chat of two the picture is left of Seen, goes down, and stays when they answer", async ({ alice, bob }) => {
  const auth = await bearer(alice);
  const r = await alice.request.post("/api/rooms/dms", { headers: { Authorization: auth }, data: { user_ids: [run.users.bob.id] } });
  const dm = (await r.json()).id;
  // What other tests left unread would have him begin further up.
  await bob.request.post(`/api/rooms/rooms/${dm}/read`, { headers: { Authorization: await bearer(bob) }, data: { seq: 1_000_000 } });
  await bob.goto("/files");
  await alice.goto(`/rooms/r/${dm}`);
  const one = `Shall we swim? ${stamp}`;
  await say(alice, one);
  await expect(seen(alice).last()).toHaveText(/^(Sent|Delivered)$/);
  await expect(seen(alice).last().locator("[data-face]")).toHaveCount(0);

  await bob.goto(`/rooms/r/${dm}`);
  const mark = seen(alice).last();
  await expect(mark.getByText("Seen", { exact: true })).toBeVisible({ timeout: 20_000 });
  const face = mark.locator(`[data-face="${run.users.bob.id}"]`);
  await expect(face).toBeVisible();
  // (Once it has come up.)
  await expect
    .poll(async () => {
      const [pic, word] = [await face.boundingBox(), await mark.getByText("Seen", { exact: true }).boundingBox()];
      const gap = word!.x - (pic!.x + pic!.width);
      return gap >= 0 && gap < 10 && Math.abs(pic!.y + pic!.height / 2 - (word!.y + word!.height / 2)) < 3;
    })
    .toBe(true);

  // One more, which he reads as it comes: there is one picture, and it is under that one.
  const two = `At the pool ${stamp}`;
  await say(alice, two);
  await expect(log(alice).locator("[data-face]")).toHaveCount(1);
  await expect.poll(() => above(seen(alice).last())).toContain(two);

  // His answer comes under it, and what she can know of her message is still there.
  const back = `Bring towels ${stamp}`;
  await say(bob, back);
  await expect(log(alice).getByText(back)).toBeVisible({ timeout: 20_000 });
  await expect(log(alice).locator("[data-face]")).toHaveCount(1);
  await expect(seen(alice).last().getByText("Seen", { exact: true })).toBeVisible();
});

test("what fits on the screen is read as the chat opens, though nothing scrolls", async ({ alice, bob }) => {
  const auth = await bearer(alice);
  // A short chat: one he has been in, and with something new since.
  const { room_id: room } = await group(alice, auth, `Short ${stamp}`, [run.users.bob.id]);
  await bob.goto(`/rooms/r/${room}`);
  await expect(box(bob)).toBeVisible();
  await alice.goto(`/rooms/r/${room}`);
  await say(alice, `First ${stamp}`);
  await expect(seen(alice).last().getByText("Seen", { exact: true })).toBeVisible({ timeout: 20_000 });
  await bob.goto("/files");
  // Much that is new, but not more than fits: more than 70% of what he sees of the chat.
  const list = `To bring, ${stamp}:${"\n- something".repeat(38)}`;
  const sent = await alice.request.post(`/api/rooms/rooms/${room}/messages`, { headers: { Authorization: auth }, data: { body: list } });
  expect(sent.ok()).toBe(true);
  await expect(seen(alice).last()).toHaveText(/^(Sent|Delivered)$/);
  await bob.setViewportSize({ width: 1100, height: 1500 });
  await bob.goto(`/rooms/r/${room}`);
  await expect(log(bob).getByText("New", { exact: true })).toBeVisible();
  const [part, over] = await log(bob).evaluate((el) => {
    let at: Element = el;
    while (at.parentElement && at.scrollHeight <= at.clientHeight && !/auto|scroll/.test(getComputedStyle(at).overflowY)) at = at.parentElement;
    const line = [...el.querySelectorAll("*")].find((e) => e.textContent === "New")!;
    return [(at.scrollHeight - line.getBoundingClientRect().top + at.getBoundingClientRect().top) / at.clientHeight, at.scrollHeight - at.clientHeight];
  });
  expect(part, "how much of it is new").toBeGreaterThan(0.7);
  expect(over, "nothing to scroll").toBeLessThanOrEqual(0);
  await expect(seen(alice).last().getByText("Seen", { exact: true })).toBeVisible({ timeout: 20_000 });
});

test("in a group everyone's picture is there, and a press tells who", async ({ alice, bob, dana }) => {
  const auth = await bearer(alice);
  const { room_id: room } = await group(alice, auth, `Pool ${stamp}`, [run.users.bob.id, run.users.dana.id]);
  await alice.goto(`/rooms/r/${room}`);
  await say(alice, `Who drives? ${stamp}`);
  await expect(seen(alice).last()).toHaveText(/^(Sent|Delivered)$/);

  await bob.goto(`/rooms/r/${room}`);
  const mark = seen(alice).last();
  await expect(mark.getByText("Seen", { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(mark.locator("[data-face]")).toHaveCount(1);

  await dana.goto(`/rooms/r/${room}`);
  await expect(mark.getByText("Seen by everyone", { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(mark.locator("[data-face]")).toHaveCount(2);

  // Somebody else writes: it doesn't take that away.
  await say(bob, `I can ${stamp}`);
  await expect(log(alice).getByText(`I can ${stamp}`)).toBeVisible({ timeout: 20_000 });
  await expect(mark.getByText("Seen by everyone", { exact: true })).toBeVisible();

  await mark.click();
  const who = alice.getByRole("dialog", { name: "Seen by" });
  await expect(who.getByText(/bob/i).first()).toBeVisible();
  await expect(who.getByText(/dana/i).first()).toBeVisible();
});
