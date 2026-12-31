// Rooms, what a group and a message can do, with everybody's own page open:
// starting a group (and being offered the one you have), a topic only its
// people see, a message picked up with a finger, a mouse and the keyboard,
// messages written without a connection arriving once and in order, a poll
// that becomes a plan, and where you are, shared and stopped again.
import AxeBuilder from "@axe-core/playwright";
import { type Browser, type Page } from "@playwright/test";

import { expect, run, stamp, test } from "../fixtures";
import { seriousFindings } from "../lib/axe";
import { BASE_URL, storageStateFile } from "../lib/stack";

test.describe.configure({ mode: "serial" });

const log = (page: Page) => page.getByRole("log");
const box = (page: Page) => page.getByRole("textbox", { name: /^Message/ }).first();
const row = (page: Page, words: string) => log(page).locator("[data-id]", { hasText: words }).first();
const title = `Trip ${stamp}`;
let main = "";
let space = "";

async function bearer(page: Page): Promise<string> {
  const seen = page.waitForRequest((r) => !!r.headers()["authorization"] && r.url().includes("/api/"));
  await page.goto("/rooms/");
  return (await seen).headers()["authorization"];
}

/** One of the group's chats, in the list of its places. */
const place = (page: Page, name: RegExp) => page.getByRole("navigation", { name: `In ${title}` }).getByRole("button", { name });

/** (On a phone Enter begins a new line, so with the button.) */
async function say(page: Page, words: string) {
  await box(page).fill(words);
  await page.getByRole("button", { name: "Send", exact: true }).click();
}

async function phone(browser: Browser, who: "alice" | "bob" | "dana") {
  const ctx = await browser.newContext({ baseURL: BASE_URL, storageState: storageStateFile(who), viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: "block" });
  return { ctx, page: await ctx.newPage() };
}

/** A real finger on the glass (Chromium's own touch events). */
async function finger(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const at = (type: "touchStart" | "touchMove" | "touchEnd", x = 0, y = 0) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  return {
    swipe: async (x: number, y: number, dx: number) => {
      await at("touchStart", x, y);
      for (let i = 1; i <= 8; i++) {
        await at("touchMove", x + (dx * i) / 8, y);
        await page.waitForTimeout(16);
      }
      await at("touchEnd");
    },
    hold: async (x: number, y: number) => {
      await at("touchStart", x, y);
      await page.waitForTimeout(600);
      await at("touchEnd");
    },
    tap: async (x: number, y: number) => {
      await at("touchStart", x, y);
      await at("touchEnd");
    },
  };
}

/** The middle of a message's own bubble. */
async function middle(page: Page, words: string) {
  const b = (await row(page, words).locator(".rm-bub").first().boundingBox())!;
  return { x: b.x + Math.min(b.width / 2, 60), y: b.y + b.height / 2 };
}

test("a group with two others; the same people again and it offers the one you have", async ({ alice, bob, dana }) => {
  test.setTimeout(120_000);
  await alice.goto("/rooms/");
  const start = async () => {
    await alice.getByRole("button", { name: "New chat" }).first().click();
    const d = alice.getByRole("dialog", { name: "New chat" });
    for (const who of ["bob", "dana"] as const) {
      await d.getByRole("searchbox").fill(run.users[who].username);
      await d.getByRole("list", { name: "People" }).getByRole("button", { name: new RegExp(run.users[who].username) }).click();
    }
    await d.getByLabel("What's it called?").fill(title);
    await d.getByRole("button", { name: "Start the group" }).click();
  };
  await start();
  // Earlier runs left a group of the same three: it says so, and another can be started.
  const offered = alice.getByRole("dialog", { name: "You have a group with them" });
  await expect(offered.or(alice.getByRole("button", { name: `About ${title}` }))).toBeVisible({ timeout: 15_000 });
  if (await offered.isVisible()) await offered.getByRole("button", { name: "Start another one" }).click();
  await expect(alice.getByRole("button", { name: `About ${title}` })).toBeVisible({ timeout: 15_000 });
  main = new URL(alice.url()).pathname.split("/").pop()!;

  await start();
  await expect(offered).toBeVisible({ timeout: 15_000 });
  await offered.getByRole("button", { name: new RegExp(title) }).click();
  await expect(alice).toHaveURL(new RegExp(main));

  // It's in the others' lists by itself, and what's said there arrives.
  await say(alice, `Who's in? ${stamp}`);
  for (const page of [bob, dana]) {
    await page.goto("/rooms/");
    await page.getByRole("link", { name: new RegExp(title) }).click();
    await expect(row(page, `Who's in? ${stamp}`)).toBeVisible({ timeout: 15_000 });
  }
});

test("a topic is for the same people, and the list says what was said there", async ({ alice, bob }) => {
  const auth = await bearer(alice);
  const boot = await (await alice.request.get("/api/rooms/bootstrap", { headers: { Authorization: auth } })).json();
  space = boot.spaces.find((s: { main_room_id: string }) => s.main_room_id === main).id;
  await alice.goto(`/rooms/r/${main}`);
  await alice.getByRole("button", { name: `About ${title}` }).click();
  await alice.getByRole("button", { name: /^Make a topic/ }).click();
  const d = alice.getByRole("dialog", { name: "New topic" });
  await d.getByRole("textbox").fill("Packing");
  await d.getByRole("button", { name: "Make it" }).click();
  await expect(place(alice, /^Packing/)).toHaveAttribute("aria-current", "page", { timeout: 15_000 });
  await say(alice, `Sunscreen ${stamp}`);

  // Bob, in the list: the group says where it was said.
  await bob.goto("/rooms/");
  const line = bob.getByRole("link", { name: new RegExp(title) });
  await expect(line).toContainText(`Sunscreen ${stamp}`, { timeout: 15_000 });
  await line.click();
  await place(bob, /^Packing/).click();
  await expect(row(bob, `Sunscreen ${stamp}`)).toBeVisible();
  expect(space).toBeTruthy();
});

test("with a finger: swipe to answer, twice for a heart, hold and it lifts", async ({ alice, browser }) => {
  test.setTimeout(120_000);
  const words = `Beach at nine? ${stamp}`;
  await alice.goto(`/rooms/r/${main}`);
  await say(alice, words);
  await expect(row(alice, words)).toBeVisible();
  const { ctx, page } = await phone(browser, "bob");
  try {
    await page.goto(`/rooms/r/${main}`);
    await expect(row(page, words)).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(500);
    const f = await finger(page);
    let p = await middle(page, words);
    await f.swipe(p.x, p.y, 120);
    await expect(page.getByText(/^Answer to/)).toContainText(words);
    await say(page, `Yes! ${stamp}`);
    // The answer carries what it answers, for both.
    for (const who of [alice, page]) await expect(row(who, `Yes! ${stamp}`)).toContainText(words, { timeout: 15_000 });

    await page.waitForTimeout(600);
    p = await middle(page, words);
    await f.tap(p.x, p.y);
    await page.waitForTimeout(90);
    await f.tap(p.x, p.y);
    await expect(row(alice, words).getByRole("button", { name: /❤/ })).toBeVisible({ timeout: 15_000 });

    await page.waitForTimeout(600);
    p = await middle(page, words);
    await f.hold(p.x, p.y);
    const lifted = page.getByRole("dialog", { name: new RegExp("^Message: Beach at nine") });
    await expect(lifted).toBeVisible();
    // Letting go over a button that came up under the finger chooses nothing.
    await page.waitForTimeout(500);
    await expect(lifted).toBeVisible();
    for (const name of ["Reply", "Forward", "Make it a task", "Keep for everyone", "Copy", "Ask Promptly"]) await expect(lifted.getByRole("button", { name, exact: true })).toBeVisible();
    const { violations } = await new AxeBuilder({ page }).include('[role="dialog"]').withTags(["wcag2a", "wcag2aa"]).analyze();
    expect(await seriousFindings(page, "a lifted message", violations)).toEqual([]);

    // Ask Promptly: it says what it will see, before anything is sent.
    await lifted.getByRole("button", { name: "Ask Promptly" }).tap();
    await expect(page.getByText("Promptly will see the words of these two messages, and nothing else here.")).toBeVisible();
    await box(page).fill("");
    await expect(page.getByText(/^Promptly will see/)).toHaveCount(0);
  } finally {
    await ctx.close();
  }
});

test("the same with a mouse and with only the keyboard", async ({ alice }) => {
  const words = `Bring the kite ${stamp}`;
  await alice.goto(`/rooms/r/${main}`);
  await say(alice, words);
  await expect(row(alice, words)).toBeVisible();
  await alice.waitForTimeout(400);
  await row(alice, words).locator(".rm-bub").first().click({ button: "right" });
  const lifted = alice.getByRole("dialog", { name: /^Your message: Bring the kite/ });
  await expect(lifted).toBeVisible();
  await alice.keyboard.press("Escape");
  await expect(lifted).toHaveCount(0);

  // One stop with Tab, the arrows go through the messages, Enter lifts one.
  await box(alice).focus();
  for (let i = 0; i < 6 && !(await log(alice).evaluate((el) => el === document.activeElement)); i++) await alice.keyboard.press("Shift+Tab");
  await alice.keyboard.press("ArrowUp");
  await alice.keyboard.press("Enter");
  await expect(lifted).toBeVisible();
  await lifted.getByRole("button", { name: "Make it a task" }).press("Enter");
  await lifted.getByRole("button", { name: "No set time" }).press("Enter");
  await expect(lifted).toHaveCount(0);
  await expect(alice.getByRole("status").filter({ hasText: /task/i }).first()).toBeVisible({ timeout: 10_000 });
});

test("without a connection a message is there at once, and goes out later, once and in order", async ({ alice, bob }) => {
  test.setTimeout(90_000);
  await bob.goto(`/rooms/r/${main}`);
  await alice.goto(`/rooms/r/${main}`);
  await expect(box(alice)).toBeVisible();
  await expect(log(bob)).toBeVisible();
  await alice.context().setOffline(true);
  const said = [1, 2, 3].map((n) => `From the tunnel ${n} ${stamp}`);
  for (const w of said) {
    await say(alice, w);
    await expect(log(alice).getByText(w)).toBeVisible({ timeout: 1_000 });
  }
  await bob.waitForTimeout(1500);
  await expect(log(bob).getByText(/From the tunnel/)).toHaveCount(0);
  await alice.context().setOffline(false);
  await expect(log(bob).getByText(said[2])).toBeVisible({ timeout: 40_000 });
  await bob.waitForTimeout(1500);
  for (const page of [alice, bob]) expect((await log(page).getByText(new RegExp(`From the tunnel \\d ${stamp}`)).allInnerTexts()).map((t) => t.trim())).toEqual(said);
});

test("a poll everyone answered becomes a plan everybody can answer", async ({ alice, bob, dana }) => {
  test.setTimeout(120_000);
  const q = `Which day? ${stamp}`;
  for (const page of [alice, bob, dana]) await page.goto(`/rooms/r/${main}`);
  await alice.getByRole("button", { name: "Add to your message" }).or(alice.locator(".rm-plus")).first().click();
  await alice.getByRole("group", { name: "Add to your message" }).getByRole("button", { name: "Poll" }).click();
  const ask = alice.getByRole("dialog", { name: "Ask everyone" });
  await ask.getByLabel("Question").fill(q);
  await ask.getByLabel("Answer 1").fill("Saturday at 6pm");
  await ask.getByLabel("Answer 2").fill("Sunday");
  await ask.getByRole("button", { name: /^(Ask|Send)/ }).last().click();
  for (const page of [alice, bob, dana]) {
    const poll = page.getByRole("group", { name: `Poll: ${q}` });
    await expect(poll).toBeVisible({ timeout: 20_000 });
    await poll.getByRole("button", { name: /^Saturday at 6pm/ }).click();
  }
  const poll = alice.getByRole("group", { name: `Poll: ${q}` });
  await poll.getByRole("button", { name: "Plan it" }).click({ timeout: 15_000 });
  const d = alice.getByRole("dialog", { name: "Plan something" });
  await expect(d.getByLabel("What time?")).toHaveValue("18:00");
  await expect(d.locator(".rm-days [aria-pressed=true], .rm-day-far[data-on]")).toContainText(/Sat|Today/);
  await d.getByLabel("What?").fill(`Dinner ${stamp}`);
  await d.getByRole("button", { name: "Send the plan" }).click();
  const plan = bob.getByRole("group", { name: `Plan: Dinner ${stamp}` });
  await expect(plan).toBeVisible({ timeout: 20_000 });
  await plan.getByRole("radio", { name: "Going" }).or(plan.getByRole("button", { name: "Going" })).first().click();
  await expect(alice.getByRole("group", { name: `Plan: Dinner ${stamp}` })).toContainText("2 going", { timeout: 20_000 });
  await expect(poll).toContainText("Planned for");
});

test("where you are, live, clearly on and stopped with one tap", async ({ alice, bob }) => {
  test.setTimeout(90_000);
  await alice.context().grantPermissions(["geolocation"], { origin: BASE_URL });
  await alice.context().setGeolocation({ latitude: -27.46, longitude: 153.02 });
  await alice.goto(`/rooms/r/${main}`);
  await bob.goto(`/rooms/r/${main}`);
  await alice.locator(".rm-plus").click();
  await alice.getByRole("group", { name: "Add to your message" }).getByRole("button", { name: "Location" }).click();
  await alice.getByRole("dialog", { name: "Where you are" }).getByRole("button", { name: /^For an hour/ }).click();
  await expect(alice.getByRole("group", { name: "You're sharing where you are" })).toBeVisible({ timeout: 20_000 });
  const seen = bob.getByRole("group", { name: `Where ${run.users.alice.username} is` });
  await expect(seen).toBeVisible({ timeout: 20_000 });
  await alice.getByRole("button", { name: /^Stop/ }).first().click();
  await expect(alice.getByRole("group", { name: "You're sharing where you are" })).toHaveCount(0, { timeout: 15_000 });
  await expect(seen).toHaveCount(0, { timeout: 15_000 });
  const auth = await bearer(alice);
  expect(JSON.stringify(await (await alice.request.get("/api/rooms/live", { headers: { Authorization: auth } })).json())).not.toContain(main);
});

test("on a phone, Back goes to the place in the list where you were", async ({ browser }) => {
  const { ctx, page } = await phone(browser, "alice");
  try {
    await page.goto("/rooms/");
    const line = page.getByRole("link", { name: new RegExp(title) });
    await expect(line).toBeVisible({ timeout: 20_000 });
    await line.tap();
    // A group with topics opens with the list of them.
    await place(page, /^Packing/).tap();
    await expect(row(page, `Sunscreen ${stamp}`)).toBeVisible();
    await page.goBack();
    await place(page, /^Chat/).tap();
    await expect(box(page)).toBeVisible();
    await page.goBack();
    await expect(place(page, /^Packing/)).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/rooms\/?$/);
    await expect(line).toBeInViewport();
  } finally {
    await ctx.close();
  }
});

test.afterAll(async ({ browser }) => {
  // The group goes again: the next run starts its own.
  if (!space) return;
  const ctx = await browser.newContext({ baseURL: BASE_URL, storageState: storageStateFile("alice") });
  const page = await ctx.newPage();
  const auth = await bearer(page);
  await page.request.delete(`/api/rooms/spaces/${space}`, { headers: { Authorization: auth } });
  await ctx.close();
});
