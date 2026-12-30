// Your own Home page, in the real page against a pretend Home Assistant
// (lib/fakeHA.ts), and its cards on Today.
// Until it's changed the page is worked out from what the home has. In
// Customise a card goes where it is dragged, a corner makes it larger, only
// what is in the way moves, and each kind of screen keeps its own; it is saved
// for this person in this home. A page saved before there was a grid is still
// their page. Pressing a card opens it in a window over the page: a sensor's
// graph over a day, a week and a month. A TV that is off is off, and nothing
// to warn about. And any card can lie on Today, where it works the same.
import { type Locator, type Page } from "@playwright/test";

import { expect, stamp, test } from "../fixtures";
import { aBigHouse, area, aTinyHouse, device, entry, FakeHA, lamp, PAST, speaker, state, thermometer, TOKEN } from "../lib/fakeHA";
import { bearer, call, HomeTest, shot as picture } from "../lib/home";

test.describe.configure({ mode: "serial" });

const shot = (page: Page, name: string) => picture(page, name, true);
const board = (page: Page, which = "home") => page.getByTestId(`${which}-board`);
const tile = (page: Page, id: string, which = "home") => board(page, which).locator(`[data-tile="${id}"]`);
/** The cards on the board, in the order one reads them. */
const cards = (page: Page) => board(page).locator("[data-tile]").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.tile!));
/** Where it lies on the board, however far the page is scrolled. */
const lies = (l: Locator) =>
  l.evaluate((el) => {
    const [a, b] = [el.getBoundingClientRect(), el.closest('[data-testid$="-board"]')!.getBoundingClientRect()];
    return { x: Math.round(a.x - b.x), y: Math.round(a.y - b.y), width: Math.round(a.width), height: Math.round(a.height) };
  });
const settled = (page: Page) => page.waitForTimeout(450);
const customise = async (page: Page) => {
  await page.getByRole("button", { name: "Customise", exact: true }).first().click();
  await settled(page);
};
const done = async (page: Page) => {
  await page.getByRole("button", { name: "Done", exact: true }).first().click();
  await settled(page);
};
/** Take it by its middle or its corner, so far from where it is. */
async function pull(page: Page, at: Locator, by: "middle" | "corner", dx: number, dy: number, drop = true) {
  await at.scrollIntoViewIfNeeded();
  const b = (await at.boundingBox())!;
  const [x, y] = by === "middle" ? [b.x + b.width / 2, b.y + b.height / 2] : [b.x + b.width - 2, b.y + b.height - 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 6 });
  await page.mouse.move(x + dx, y + dy, { steps: 6 });
  if (!drop) return;
  await page.mouse.up();
  await settled(page);
}
type Kept = { id: string; type: string; size: string; title?: string; key?: string; at?: Record<string, number[]> };
const layout = async (t: HomeTest) => ((await (await t.api("GET", `/home/${t.homeId}/layout`)).json()) as { widgets: Kept[] | null }).widgets;
const noScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

const lampName = `Lamp ${stamp}`;
const house = () =>
  new FakeHA({
    areas: [area("lounge", "Lounge"), area("kitchen", "Kitchen")],
    devices: ["d1", "d2", "d4"].map((d) => device(d, "lounge")).concat([device("d3", "kitchen"), device("d5", "kitchen"), device("d6")]),
    registry: [entry("light.lamp", "d1"), entry("light.strip", "d2"), entry("switch.kettle", "d3"), entry("sensor.temp", "d4"), entry("media_player.speaker", "d5"), entry("lock.front", "d6"), entry("scene.cosy", null, "homeassistant", { area_id: "lounge" })],
    states: [
      lamp("light.lamp", lampName, true), state("light.strip", "off", "Strip", { supported_color_modes: ["onoff"], color_mode: null }), state("switch.kettle", "off", "Kettle"),
      thermometer("sensor.temp", "Temperature", "21.5"), state("scene.cosy", "2026-01-01T00:00:00+00:00", "Cosy", { entity_id: ["light.lamp"] }),
      speaker("media_player.speaker", "Speaker", "playing", { media_title: "A song", media_artist: "A band" }), state("lock.front", "locked", "Front door"),
    ],
  });

test("the Home page is a grid of your own: a card goes where it is put, and only you see it", async ({ alice, bob, dana, browser }) => {
  test.setTimeout(240_000);
  const t = await HomeTest.start(alice, dana);
  const bAuth = await bearer(bob);
  const ha = house();
  try {
    await t.connect(ha);
    expect(await layout(t)).toBeNull();

    // ---- as it comes: the temperature with its graph, scenes, the door, music, the rooms.
    await alice.goto("/home");
    await expect(board(alice).getByRole("button", { name: /^Lounge: 1 light, 21.5°/ })).toBeVisible({ timeout: 30_000 });
    await expect(board(alice).getByRole("button", { name: /^Kitchen: / })).toBeVisible();
    const came = await cards(alice);
    for (const id of ["temp0", "scenes", "door0", "music", "automations"]) expect(came).toContain(id);
    await shot(alice, "hgrid-01-as-it-comes");

    // ---- Customise: nothing is switched by accident; a press says what the card shows.
    await customise(alice);
    const before = ha.did.length;
    const lounge = alice.locator("[data-tile]").filter({ hasText: "Lounge" }).first();
    const l = (await lounge.boundingBox())!;
    await alice.mouse.click(l.x + l.width / 2, l.y + l.height / 2);
    await expect(alice.getByRole("dialog")).toContainText("What this card shows");
    await alice.keyboard.press("Escape");
    await expect(alice.getByRole("dialog")).toHaveCount(0);
    await expect(alice.getByRole("button", { name: "Done", exact: true })).toBeVisible(); // the window closed, not Customise
    expect(ha.did.length).toBe(before);

    // Add the lamp as a card of its own, and a group picked by hand. The lock can go in; the group's switch never touches it.
    await alice.getByRole("button", { name: "Add a card" }).click();
    const gallery = alice.getByRole("dialog", { name: "Add a card" });
    await gallery.getByRole("tab", { name: "Lights" }).click();
    await gallery.getByRole("button", { name: `Add ${lampName}`, exact: true }).click();
    await expect(gallery.getByRole("button", { name: `${lampName} is there already. Take it off` })).toBeVisible();
    await gallery.getByRole("tab", { name: "More" }).click();
    await gallery.getByRole("button", { name: /^Favourites/ }).click();
    const pick = alice.getByRole("dialog", { name: "Which devices?" });
    await expect(pick.getByLabel("Name")).toHaveValue("Favourites");
    for (const name of ["Kettle", "Strip", "Front door"]) await pick.getByRole("checkbox", { name: new RegExp(`^${name}`) }).click();
    await pick.getByRole("button", { name: "Add 3" }).click();
    await expect(alice.getByRole("dialog")).toHaveCount(0);
    await expect.poll(async () => (await layout(t))?.some((w) => w.title === "Favourites")).toBe(true);
    const mine = (await layout(t))!;
    const lampId = mine.find((w) => w.title === lampName)!.id;
    const favId = mine.find((w) => w.title === "Favourites")!.id;

    // ---- to an empty place further down: it lies there, and nothing else has moved.
    await settled(alice);
    const others = async () => Object.fromEntries(await Promise.all((await cards(alice)).filter((id) => id !== lampId).map(async (id) => [id, await lies(tile(alice, id))])));
    const was = await others();
    const from = await lies(tile(alice, lampId));
    const bottom = Math.max(...(Object.values(was) as { y: number; height: number }[]).map((b) => b.y + b.height));
    const down = Math.ceil((bottom - from.y) / 84) * 84 + 84;
    await tile(alice, lampId).scrollIntoViewIfNeeded();
    await pull(alice, tile(alice, lampId), "middle", 0, Math.min(down, 250));
    let to = await lies(tile(alice, lampId));
    expect(to.x).toBe(from.x);
    expect(to.y).toBeGreaterThan(from.y);
    // ...and back with Undo, and Escape while it is in hand.
    await alice.getByRole("button", { name: "Undo" }).first().click();
    await settled(alice);
    expect(await lies(tile(alice, lampId))).toEqual(from);
    expect(await others()).toEqual(was);
    await pull(alice, tile(alice, lampId), "middle", 160, 170, false);
    await alice.keyboard.press("Escape");
    await alice.mouse.up();
    await settled(alice);
    expect(await lies(tile(alice, lampId))).toEqual(from);
    // By its corner: larger; and far too large or small stops where it still looks like something.
    await pull(alice, tile(alice, lampId), "corner", 100, 84);
    to = await lies(tile(alice, lampId));
    expect(to.width).toBeGreaterThan(from.width);
    expect(to.height).toBe(from.height + 84);
    await pull(alice, tile(alice, lampId), "corner", -900, -900);
    expect((await lies(tile(alice, lampId))).width).toBeGreaterThan(150);
    // With the keys: down one, and wider.
    const y = (await lies(tile(alice, lampId))).y;
    await tile(alice, lampId).getByRole("button", { name: /: move with the arrow keys/ }).press("ArrowDown");
    await settled(alice);
    expect((await lies(tile(alice, lampId))).y).toBe(y + 84);
    await tile(alice, lampId).getByRole("button", { name: /: move with the arrow keys/ }).press("Shift+ArrowRight");
    await settled(alice);
    await shot(alice, "hgrid-02-customise");
    // Scenes off, thought again, off after all.
    await alice.getByRole("button", { name: "Take Scenes off" }).click();
    await expect(tile(alice, "scenes")).toHaveCount(0);
    await alice.getByRole("button", { name: "Undo" }).first().click();
    await expect(tile(alice, "scenes")).toHaveCount(1);
    await alice.getByRole("button", { name: "Take Scenes off" }).click();
    await expect(tile(alice, "scenes")).toHaveCount(0);
    await done(alice);

    // ---- it works: one switch for the favourites (never the lock), and pause.
    await tile(alice, favId).getByRole("switch", { name: "Everything in Favourites" }).click();
    await expect.poll(() => [...ha.did].sort()).toEqual(["light.turn_on light.strip", "switch.turn_on switch.kettle"]);
    await expect(alice.getByRole("dialog")).toHaveCount(0); // using a control doesn't open the card
    await tile(alice, "music").getByRole("button", { name: /^Pause/ }).click();
    await expect.poll(() => ha.on("media_player.speaker")).toEqual(["media_pause"]);
    await tile(alice, lampId).getByRole("switch").first().click();
    await expect.poll(() => ha.on("light.lamp")).toEqual(["turn_off"]);
    expect(ha.on("lock.front")).toEqual([]);

    // ---- saved for alice alone, and still so after a reload.
    const saved = (await layout(t))!;
    expect(saved.find((w) => w.id === lampId)!.at!.wide).toHaveLength(4);
    const places = async () => Object.fromEntries(await Promise.all((await cards(alice)).map(async (id) => [id, await lies(tile(alice, id))])));
    const now = await places();
    await alice.reload();
    await expect(tile(alice, lampId)).toBeVisible({ timeout: 30_000 });
    await settled(alice);
    expect(await places()).toEqual(now);
    for (const [page, auth] of [[bob, bAuth], [dana, t.dAuth]] as const) {
      expect((await call(page, auth, "GET", `/home/${t.homeId}/layout`)).status()).toBe(404);
      expect((await call(page, auth, "PUT", `/home/${t.homeId}/layout`, { widgets: [] })).status()).toBe(404);
    }

    // ---- a phone keeps its own: a finger holds a card and puts it elsewhere, and the computer's stays.
    const ctx = await browser.newContext({ storageState: await alice.context().storageState(), viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const phone = await ctx.newPage();
    try {
      await phone.goto("/home");
      await expect(tile(phone, lampId)).toBeVisible({ timeout: 30_000 });
      await customise(phone);
      const [a, b] = await cards(phone);
      const [p, q] = [(await tile(phone, a).boundingBox())!, (await tile(phone, b).boundingBox())!];
      const client = await ctx.newCDPSession(phone);
      const touch = (type: "touchStart" | "touchMove" | "touchEnd", x: number, yy: number) => client.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y: yy }] });
      const [x, yy] = [p.x + p.width / 2, p.y + p.height / 2];
      const goes = q.y > p.y ? q.y - p.y : 168;
      await touch("touchStart", x, yy);
      await phone.waitForTimeout(350); // held: a quick swipe scrolls the page instead
      for (let i = 1; i <= 12; i++) await touch("touchMove", x, yy + (goes * i) / 12);
      await phone.waitForTimeout(250);
      await touch("touchEnd", 0, 0);
      await settled(phone);
      await expect.poll(async () => (await layout(t))!.some((w) => w.at?.phone)).toBe(true);
      expect(await noScroll(phone)).toBe(true);
      await shot(phone, "hgrid-03-phone-customise");
      const after = (await layout(t))!;
      expect(Object.fromEntries(after.filter((w) => w.at?.wide).map((w) => [w.id, w.at!.wide]))).toEqual(Object.fromEntries(saved.filter((w) => w.at?.wide).map((w) => [w.id, w.at!.wide])));
    } finally {
      await ctx.close();
    }

    // ...and the phone's stays when the computer, open all along, changes its own.
    await customise(alice);
    await tile(alice, lampId).getByRole("button", { name: /: move with the arrow keys/ }).press("ArrowDown");
    await settled(alice);
    await done(alice);
    await expect.poll(async () => (await layout(t))!.find((w) => w.id === lampId)!.at!.wide[1]).toBe(saved.find((w) => w.id === lampId)!.at!.wide[1] + 1);
    expect((await layout(t))!.some((w) => w.at?.phone)).toBe(true);

    // ---- the lamp leaves the home: its card says so, and can be taken off there and then.
    ha.remove("light.lamp");
    await expect(tile(alice, lampId)).toContainText("This device is no longer in this home", { timeout: 20_000 });
    await tile(alice, lampId).getByRole("button", { name: "Take off" }).click();
    await expect(tile(alice, lampId)).toHaveCount(0);
    await expect.poll(async () => (await layout(t))!.some((w) => w.id === lampId)).toBe(false);

    // ---- back as it came.
    await customise(alice);
    await alice.getByRole("button", { name: "Put it back as it came" }).click();
    await expect(tile(alice, "scenes")).toHaveCount(1);
    await done(alice);
    await expect.poll(() => layout(t)).toBeNull();
  } finally {
    await t.end(ha);
  }
});

test("a page from before there was a grid is carried over: every card, in its order, and nothing is rewritten", async ({ alice, dana }) => {
  test.setTimeout(150_000);
  const t = await HomeTest.start(alice, dana);
  const ha = house();
  try {
    await t.connect(ha);
    const b = t.boxId;
    const old = [
      { id: "w1", type: "device", size: "m", title: "Kettle", key: `${b}/switch.kettle` },
      { id: "w2", type: "room", size: "l", title: "Lounge", area: "lounge" },
      { id: "w3", type: "group", size: "l", title: "Bedtime", items: [`${b}/light.strip`, `${b}/lock.front`] },
      { id: "w4", type: "music", size: "m", title: "Music" },
      { id: "w5", type: "scenes", size: "m", title: "Scenes", items: [`${b}/scene.cosy`] },
      { id: "w6", type: "rest", size: "l" },
    ];
    expect((await t.api("PUT", `/home/${t.homeId}/layout`, { widgets: old })).ok()).toBe(true);
    await alice.goto("/home");
    await expect(tile(alice, "w3").getByText("Bedtime")).toBeVisible({ timeout: 30_000 });
    for (const w of old.slice(0, 5)) await expect(tile(alice, w.id)).toBeVisible();
    expect((await cards(alice)).slice(0, 2).sort()).toEqual(["w1", "w2"]); // still first
    await expect(tile(alice, "w2").getByRole("switch", { name: /^Strip/ })).toBeVisible(); // the whole room, on the page
    await expect(board(alice).getByRole("button", { name: /^Kitchen: .*Open$/ })).toBeVisible(); // by way of "every other room"
    await expect(board(alice).getByRole("button", { name: /^Lounge: .*Open$/ })).toHaveCount(1);
    await shot(alice, "hgrid-04-carried-over");
    // Looking at it, and opening Customise, changes nothing of what was saved.
    await customise(alice);
    await done(alice);
    const strip = (all: Kept[] | null) => all!.map(({ at: _at, ...w }) => w);
    expect(await layout(t)).toEqual(old);
    // The first card that is moved places them all, and they are all still there.
    await customise(alice);
    await pull(alice, tile(alice, "w1"), "middle", 0, 168);
    await done(alice);
    await expect.poll(async () => (await layout(t))!.filter((w) => w.at?.wide).length).toBeGreaterThanOrEqual(5);
    expect(strip(await layout(t))).toEqual(expect.arrayContaining(old));

    // Home Assistant is disconnected and connected again: the same page, though it's a new connection.
    expect((await t.api("DELETE", `/home/${t.homeId}/boxes/${b}`)).ok()).toBe(true);
    expect((await t.api("POST", "/home/connect", { address: `http://host.docker.internal:${ha.port}`, token: TOKEN, home_id: t.homeId })).ok()).toBe(true);
    await alice.reload();
    await expect(tile(alice, "w3").getByRole("button", { name: /^Front door, Locked/ })).toBeVisible({ timeout: 30_000 });
  } finally {
    await t.end(ha);
  }
});

test("a temperature opens in a window with its day, week and month; a TV that is off is just off", async ({ alice, bob, dana }) => {
  test.setTimeout(150_000);
  const t = await HomeTest.start(alice, dana);
  const bAuth = await bearer(bob);
  const ha = aTinyHouse();
  try {
    await t.connect(ha);
    await alice.goto("/home");
    const garage = tile(alice, "temp0");
    const open = garage.getByRole("button", { name: "Garage, 27.3°. Open" });
    await expect(open).toBeVisible({ timeout: 30_000 });

    // ---- two TVs that can't be reached: no headline, nothing to look at, "Off".
    await expect(alice.getByRole("heading", { name: "All is well" })).toBeVisible();
    await expect(alice.locator("body")).not.toContainText(/isn't answering|not answering|Not heard from/);
    const living = board(alice).getByRole("button", { name: /^Living Room: .*Open$/ });
    await living.press("Enter");
    const window = alice.getByRole("dialog");
    await expect(window.getByRole("button", { name: "Living Room TV 2, Off. Open" })).toBeVisible();
    // A room is in the address, and Escape closes only what is on top.
    await expect(alice).toHaveURL(/room=/);
    await window.getByRole("button", { name: "Living Room TV 2, Off. Open" }).click();
    await expect(window.last()).toContainText("It's off.");
    await alice.keyboard.press("Escape");
    await expect(window).toHaveCount(1);
    await expect(window.getByRole("heading", { name: "Living Room", exact: true })).toBeVisible();
    await alice.keyboard.press("Escape");
    await expect(window).toHaveCount(0);
    await expect(alice).not.toHaveURL(/room=/);
    // The room's address opens it by itself.
    await alice.goto("/home?room=living");
    await expect(window.getByRole("heading", { name: "Living Room", exact: true })).toBeVisible({ timeout: 20_000 });
    await window.getByRole("button", { name: "Close" }).click();
    await expect(window).toHaveCount(0);

    // ---- on the card: the last day, read along with the pointer.
    const line = garage.getByRole("slider");
    await expect(line).toBeVisible();
    const b = (await line.boundingBox())!;
    await alice.mouse.move(b.x + b.width * 0.3, b.y + b.height / 2, { steps: 4 });
    await expect(line).toHaveAttribute("aria-valuetext", /°, .*\d+:\d\d/);
    const there = await line.getAttribute("aria-valuetext");
    await alice.mouse.move(b.x + b.width * 0.7, b.y + b.height / 2, { steps: 4 });
    await expect(line).not.toHaveAttribute("aria-valuetext", there!);
    await expect(window).toHaveCount(0);

    // ---- pressed: large, with three ranges; the keys read it too.
    await line.click();
    await expect(window).toContainText("27.3°");
    const big = window.getByRole("slider");
    const range = (name: string) => window.getByRole("radio", { name });
    await expect(range("24 hours")).toHaveAttribute("aria-checked", "true");
    await expect(big).toBeVisible();
    await expect(window).toContainText("Lowest");
    await expect(window).toContainText("Highest");
    await big.focus();
    await alice.keyboard.press("ArrowLeft");
    const one = await big.getAttribute("aria-valuetext");
    await alice.keyboard.press("ArrowLeft");
    await expect(big).not.toHaveAttribute("aria-valuetext", one!);
    for (const name of ["1 week", "1 month"]) {
      await range(name).click();
      await expect(range(name)).toHaveAttribute("aria-checked", "true");
      await expect(big).toHaveAttribute("aria-label", new RegExp(name));
      const g = (await big.boundingBox())!;
      await alice.mouse.move(g.x + g.width * 0.5, g.y + g.height / 2, { steps: 4 });
      await expect(big).toHaveAttribute("aria-valuetext", /° to .*°/); // the lowest and highest of that hour or day
      await shot(alice, `hgrid-05-${name.replace(" ", "-")}`);
    }
    await window.getByRole("button", { name: "As a list" }).click();
    await expect(window.getByRole("table").or(window.getByRole("list")).first()).toBeVisible();
    // Escape, the X, and a press beside it.
    await alice.keyboard.press("Escape");
    await expect(window).toHaveCount(0);
    await open.press("Enter");
    await expect(window).toBeVisible();
    await window.getByRole("button", { name: "Close" }).click();
    await expect(window).toHaveCount(0);
    await expect(open).toBeFocused(); // the keyboard is back where it was
    await open.press("Enter");
    await expect(window).toBeVisible();
    await alice.mouse.click(12, 400);
    await expect(window).toHaveCount(0);

    // ---- only questions, only about what this home has; and nobody outside it may ask.
    const asked = ha.got.filter((m) => PAST.includes(m.type));
    expect(asked.length).toBeGreaterThan(0);
    const known = [...ha.states.keys()];
    expect(asked.flatMap((m) => [...(m.entity_ids ?? []), ...(m.statistic_ids ?? [])]).filter((id) => !known.includes(id))).toEqual([]);
    expect(ha.did).toEqual([]);
    expect(ha.refused).toEqual([]);
    const url = `/home/${t.homeId}/boxes/${t.boxId}/history/sensor.garage_temperature?range=day`;
    expect((await t.api("GET", url)).ok()).toBe(true);
    expect((await call(bob, bAuth, "GET", url)).status()).toBe(404);
    expect((await call(dana, t.dAuth, "GET", url)).status()).toBe(404);

    // ---- a home that only just began: what there is, and that it isn't all. Then away: said calmly.
    ha.days = 3;
    ha.set("sensor.garage_temperature", "27.4");
    await ha.down();
    await expect(alice.getByRole("heading", { name: "Can't reach your home" })).toBeVisible({ timeout: 60_000 });
    await garage.getByRole("button", { name: /^Garage.*Open$/ }).press("Enter");
    await expect(window).toBeVisible();
    await alice.keyboard.press("Escape");
    await shot(alice, "hgrid-06-away");
  } finally {
    await t.end(ha);
  }
});

test("a card of the home lies on Today, switches a lamp there and opens there; without a home Today asks nothing", async ({ alice, bob, dana }) => {
  test.setTimeout(240_000);
  const t = await HomeTest.start(alice, dana);
  const bAuth = await bearer(bob);
  const ha = aTinyHouse();
  const prefs = (page: Page, auth: string, data: object) => call(page, auth, "PATCH", "/auth/me/preferences", data);
  try {
    // ---- before there is one: nothing of Home is asked for or loaded on Today.
    const asked: string[] = [];
    bob.on("request", (r) => void (/\/api\/home\b|HomeTile|AddFromHome|\/home-[\w-]+\.js/.test(r.url()) && asked.push(new URL(r.url()).pathname)));
    await bob.goto("/today");
    await expect(board(bob, "today").locator("[data-tile]").first()).toBeVisible({ timeout: 20_000 });
    await bob.waitForTimeout(3000);
    // (Whether Home is on at all is what the list of apps asks, on every page.)
    expect(asked.filter((u) => !/\/api\/home\/available$/.test(u))).toEqual([]);

    await t.connect(ha);
    await prefs(alice, t.aAuth, { today_home: [], today_grid: { wide: null, narrow: null, phone: null } });
    await alice.goto("/today");
    await customise(alice);
    await alice.getByRole("button", { name: "From your home" }).click();
    const gallery = alice.getByRole("dialog", { name: "From your home" });
    await gallery.getByRole("button", { name: "Add Lamp 1", exact: true }).click();
    await gallery.getByRole("button", { name: "Add Garage", exact: true }).click();
    await expect(gallery.getByRole("button", { name: "Garage is there already. Take it off" })).toBeVisible();
    await alice.keyboard.press("Escape");
    await expect(gallery).toHaveCount(0);
    await expect(alice.getByRole("button", { name: "Done", exact: true })).toBeVisible();
    const ours = board(alice, "today").locator('[data-tile^="home-"]');
    await expect(ours).toHaveCount(2);
    // It is a tile like the others: put somewhere, taken off, and back with Undo in its place.
    const lampTile = ours.filter({ hasText: "Lamp 1" });
    await pull(alice, lampTile, "middle", 0, 168);
    const at = await lies(lampTile);
    await alice.getByRole("button", { name: "Take Lamp 1 off" }).click();
    await expect(ours).toHaveCount(1);
    await alice.getByRole("button", { name: "Undo" }).first().click();
    await expect(ours).toHaveCount(2);
    await settled(alice);
    expect(await lies(lampTile)).toEqual(at);
    await done(alice);
    await alice.reload();
    await expect(lampTile.getByRole("switch", { name: /Lamp 1/ })).toBeVisible({ timeout: 30_000 });
    await settled(alice);
    expect(await lies(lampTile)).toEqual(at);

    // ---- it works right there, and opens the same window without leaving Today.
    await lampTile.getByRole("switch", { name: /Lamp 1/ }).click();
    await expect.poll(() => ha.did).toEqual(["light.turn_off light.lamp_1"]);
    await expect(alice.getByRole("dialog")).toHaveCount(0);
    ha.set("light.lamp_1", "on", { brightness: 255 });
    await expect(lampTile.getByRole("switch", { name: /Lamp 1/ })).toHaveAttribute("aria-checked", "true", { timeout: 15_000 });
    await ours.filter({ hasText: "Garage" }).getByRole("button", { name: /^Garage, .*Open$/ }).press("Enter");
    const window = alice.getByRole("dialog");
    await window.getByRole("radio", { name: "1 week" }).click();
    await expect(window.getByRole("slider")).toHaveAttribute("aria-label", /1 week/);
    await expect(window.getByRole("switch", { name: "Show on Today" })).toHaveAttribute("aria-checked", "true");
    await alice.keyboard.press("Escape");
    await expect(window).toHaveCount(0);
    await expect(alice).toHaveURL(/\/today/);
    await shot(alice, "hgrid-07-today");
    // On a new tab of the browser too.
    await alice.goto("/start");
    await expect(board(alice, "today").locator('[data-tile^="home-"]').getByRole("switch", { name: /Lamp 1/ })).toBeVisible({ timeout: 30_000 });

    // ---- somebody else's settings can name a home, and still they see nothing of it.
    const theirs = ((await (await call(alice, t.aAuth, "GET", "/auth/me")).json()) as { settings: { today_home: { home: string; widget: { title?: string } }[] } }).settings.today_home;
    expect(theirs).toHaveLength(2);
    expect((await prefs(bob, bAuth, { today_home: theirs })).ok()).toBe(true);
    await bob.goto("/today");
    const his = board(bob, "today").locator('[data-tile^="home-"]');
    await expect(his.first()).toContainText("You're not in this home any more.", { timeout: 30_000 });
    await expect(bob.locator("body")).not.toContainText("27.3");
    await his.first().getByRole("button", { name: "Take off" }).click();
    await expect(his).toHaveCount(1);
  } finally {
    await prefs(bob, bAuth, { today_home: [] });
    await prefs(alice, t.aAuth, { today_home: [], today_grid: { wide: null, narrow: null, phone: null } });
    await t.end(ha);
  }
});

test("every kind of card fits at every size, and what can be pressed can be reached", async ({ alice, dana }) => {
  test.setTimeout(240_000);
  const t = await HomeTest.start(alice, dana);
  const ha = aBigHouse();
  try {
    await t.connect(ha);
    const b = t.boxId;
    const dev = (id: string) => ({ type: "device", key: `${b}/${id}` });
    const kinds: Record<string, object> = {
      temperature: dev("sensor.garage_temperature"), power: dev("sensor.oven_power"), energy: dev("sensor.energy_today"), lamp: dev("light.living_floor"), air: dev("climate.living"), tv: dev("media_player.living_tv"), speaker: dev("media_player.living"),
      lock: dev("lock.front"), blind: dev("cover.living_blind"), fan: dev("fan.bedroom"), plug: dev("switch.kettle"), room: { type: "room", area: "living" }, scenes: { type: "scenes" }, music: { type: "music" }, lights: { type: "lights" }, doors: { type: "doors" }, batteries: { type: "batteries" }, automations: { type: "automations" },
      group: { type: "group", title: "Favourites", items: ["light.living_floor", "light.kitchen_bench", "switch.kettle", "lock.front"].map((id) => `${b}/${id}`) },
    };
    const sizes = { wide: [[2, 2], [2, 4], [3, 1], [3, 3], [4, 1], [4, 2], [6, 2], [6, 3], [6, 5], [12, 1], [12, 3]], phone: [[2, 1], [2, 2], [2, 4], [4, 1], [4, 2], [4, 3], [4, 6]] };
    const wrong: string[] = [];
    for (const screen of ["wide", "phone"] as const) {
      await alice.setViewportSize(screen === "wide" ? { width: 1366, height: 860 } : { width: 390, height: 844 });
      const cols = screen === "wide" ? 12 : 4;
      for (const [name, what] of Object.entries(kinds)) {
        let [x, y, high] = [0, 0, 0];
        const widgets = sizes[screen].map(([w, h], i) => {
          if (x + w > cols) [x, y, high] = [0, y + high, 0];
          const at = [x, y, w, h];
          x += w;
          high = Math.max(high, h);
          return { id: `t${i}`, size: "s", ...what, at: { [screen]: at } };
        });
        expect((await t.api("PUT", `/home/${t.homeId}/layout`, { widgets })).ok()).toBe(true);
        await alice.goto("/home");
        await expect(tile(alice, "t0").locator(".hm-tile, .hm-scene").first()).toBeVisible({ timeout: 30_000 });
        await alice.waitForTimeout(900);
        const found = await board(alice).evaluate((el) => {
          const out: string[] = [];
          for (const at of el.querySelectorAll<HTMLElement>("[data-tile]")) {
            const card = at.querySelector<HTMLElement>(".hm-tile, .hm-scene")!;
            const size = `${card.offsetWidth}x${card.offsetHeight}`;
            if (card.scrollHeight > card.clientHeight + 1 || card.scrollWidth > card.clientWidth + 1) out.push(`${size} doesn't fit`);
            card.scrollIntoView({ block: "center" });
            for (const c of card.querySelectorAll<HTMLElement>('button:not(.hm-hit):not(:disabled), [role="slider"]')) {
              const r = c.getBoundingClientRect();
              if (!r.width || r.bottom > innerHeight) continue;
              if (!c.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))) out.push(`${size}: "${c.getAttribute("aria-label") ?? c.textContent}" is covered`);
            }
          }
          return out;
        });
        wrong.push(...found.map((f) => `${name} (${screen}) ${f}`));
        await alice.waitForTimeout(1200); // (a page a second is what one address may ask for)
      }
      expect(await noScroll(alice)).toBe(true);
    }
    expect(wrong).toEqual([]);
  } finally {
    await alice.setViewportSize({ width: 1366, height: 860 });
    await t.end(ha);
  }
});
