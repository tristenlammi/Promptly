// A chat in Rooms opens at its latest message: however much is new, on a
// phone and on a computer, after you were far back in it last time, and when
// something in it gets taller just as it opens. Where the new ones begin is
// still marked further up.
import { type Page } from "@playwright/test";

import { expect, run, stamp, test } from "../fixtures";
import { BASE_URL, storageStateFile } from "../lib/stack";

const log = (page: Page) => page.getByRole("log");

async function bearer(page: Page): Promise<string> {
  const first = page.waitForRequest((r) => !!r.headers()["authorization"] && r.url().includes("/api/"));
  await page.goto("/rooms/");
  return (await first).headers()["authorization"];
}

/** How far the view is from the end of the chat, once it has settled. */
async function fromTheEnd(page: Page): Promise<number> {
  await page.waitForTimeout(700);
  return log(page).evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight));
}

/** A group of alice and bob, and a way for alice to write in it. */
async function chat(alice: Page, name: string) {
  const headers = { Authorization: await bearer(alice) };
  const made = await alice.request.post("/api/rooms/spaces", { headers, data: { name } });
  expect(made.ok(), await made.text()).toBe(true);
  const { id, room_id: room } = await made.json();
  const added = await alice.request.post(`/api/rooms/spaces/${id}/members`, { headers, data: { user_ids: [run.users.bob.id] } });
  expect(added.ok(), await added.text()).toBe(true);
  const say = async (body: string) => {
    const r = await alice.request.post(`/api/rooms/rooms/${room}/messages`, { headers, data: { body } });
    expect(r.ok(), await r.text()).toBe(true);
    return (await r.json()).seq as number;
  };
  return { room, say };
}

for (const [where, look] of [
  ["a phone", { viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true }],
  ["a computer", { viewport: { width: 1280, height: 800 } }],
] as const) {
  test(`with a lot that is new it opens at the latest, on ${where}`, async ({ alice, bob, browser }) => {
    const { room, say } = await chat(alice, `Open ${where} ${stamp}`);
    await say(`Read before ${stamp}`);
    await bob.goto(`/rooms/r/${room}`);
    await expect(log(bob).getByText(`Read before ${stamp}`)).toBeVisible();
    await bob.waitForTimeout(1200); // it's read
    await bob.goto("/files");
    for (let i = 1; i <= 60; i++) await say(`New ${i}, ${stamp}\nand a line under it`);

    const ctx = await browser.newContext({ baseURL: BASE_URL, storageState: storageStateFile("bob"), serviceWorkers: "block", ...look });
    try {
      const page = await ctx.newPage();
      await page.goto(`/rooms/r/${room}`);
      await expect(log(page).getByText(`New 60, ${stamp}`)).toBeInViewport({ timeout: 20_000 });
      expect(await fromTheEnd(page)).toBeLessThan(3);
      await expect(page.getByRole("button", { name: /go to the latest/i })).toHaveCount(0);

      // Up from there: the line stands above the first new one.
      const line = log(page).getByRole("separator", { name: "New messages" });
      await expect
        .poll(
          async () => {
            await log(page).hover();
            await log(page).evaluate((el) => el.scrollTo(0, 0));
            return line.count();
          },
          { timeout: 20_000 },
        )
        .toBe(1);
      expect(await line.evaluate((el) => el.nextElementSibling?.textContent)).toContain(`New 1, ${stamp}`);
    } finally {
      await ctx.close();
    }
  });
}

test("something that gets taller as it opens doesn't leave it above the latest", async ({ alice, bob }) => {
  const { room, say } = await chat(alice, `Taller ${stamp}`);
  for (let i = 1; i <= 25; i++) await say(`Line ${i}, ${stamp}\nand a line under it`);
  // Nothing is new to him: this is only about what grows.
  const read = await bob.request.post(`/api/rooms/rooms/${room}/read`, { headers: { Authorization: await bearer(bob) }, data: { seq: 1_000_000 } });
  expect(read.ok(), await read.text()).toBe(true);
  // Between the page going down and its "scrolled" event, a message grows once.
  await bob.addInitScript(() => {
    let done = false;
    document.addEventListener(
      "scroll",
      (e) => {
        const el = e.target as HTMLElement;
        if (done || el.getAttribute?.("role") !== "log") return;
        done = true;
        const row = [...el.querySelectorAll<HTMLElement>("[data-id]")].pop();
        if (row) row.style.paddingBottom = "260px";
        document.documentElement.dataset.grew = "1";
      },
      true,
    );
  });
  await bob.goto(`/rooms/r/${room}`);
  await expect(log(bob).getByText(`Line 25, ${stamp}`)).toBeVisible();
  await expect(bob.locator("html[data-grew]")).toHaveCount(1);
  expect(await fromTheEnd(bob)).toBeLessThan(3);

  // Going up by hand still leaves it where you put it, whatever grows.
  await log(bob).hover();
  await bob.mouse.wheel(0, -500);
  await bob.waitForTimeout(500);
  await log(bob).evaluate((el) => ([...el.querySelectorAll<HTMLElement>("[data-id]")].pop()!.style.paddingBottom = "400px"));
  expect(await fromTheEnd(bob)).toBeGreaterThan(400);
});

test("a link goes to its message, and the next time it opens at the latest again", async ({ alice, bob }) => {
  const other = await chat(alice, `Other ${stamp}`);
  await other.say(`Elsewhere ${stamp}`);
  const { room, say } = await chat(alice, `Back ${stamp}`);
  const seqs: number[] = [];
  for (let i = 1; i <= 160; i++) seqs.push(await say(`Note ${i}, ${stamp}`));
  // A link to one message goes to that one.
  await bob.goto(`/rooms/r/${room}?m=${seqs[3]}`);
  await expect(log(bob).getByText(`Note 4, ${stamp}`, { exact: true })).toBeInViewport({ timeout: 20_000 });
  // To another chat and back, in the same page.
  await bob.getByText(`Other ${stamp}`).first().click();
  await expect(log(bob).getByText(`Elsewhere ${stamp}`)).toBeVisible();
  await bob.getByText(`Back ${stamp}`).first().click();
  await expect(log(bob).getByText(`Note 160, ${stamp}`, { exact: true })).toBeInViewport({ timeout: 20_000 });
  expect(await fromTheEnd(bob)).toBeLessThan(3);
});
