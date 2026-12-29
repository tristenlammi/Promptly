// Your own Home page, in the real page against a pretend Home Assistant
// (lib/fakeHA.ts).
// Until it's customised the page is worked out from what the home has. In
// "Customise this page" widgets are added from the gallery, resized by their
// corner and dragged (with the mouse, a finger, and the keyboard); "Done"
// saves it for this person in this home, so it's there after a reload and
// nobody else's page changes. A device that leaves the home says so on its
// widget; "Put it back as it came" does that. And a page someone made before
// the redesign is still their page.
import { type Locator, type Page } from "@playwright/test";

import { expect, stamp, test } from "../fixtures";
import { area, device, entry, FakeHA, lamp, speaker, state, thermometer, TOKEN } from "../lib/fakeHA";
import { bearer, call, HomeTest, shot as picture } from "../lib/home";

test.describe.configure({ mode: "serial" });

const shot = (page: Page, name: string) => picture(page, name.replace(".png", ""), true);

/** The widgets on the board, top to bottom, by what they are. */
const kinds = (page: Page) => page.getByTestId("home-board").locator(":scope > [data-widget]").evaluateAll((els) => els.map((e) => e.getAttribute("data-widget")));
/** The names of the widgets while customising, in order. */
const names = (page: Page) => page.getByRole("list", { name: "Your widgets" }).locator(":scope > [data-id]").evaluateAll((els) => els.map((e) => (e.getAttribute("aria-label") ?? "").split(",")[0]));
const widget = (page: Page, name: string) => page.getByRole("listitem", { name: new RegExp(`^${name}, `) });

const middle = async (at: Locator): Promise<[number, number]> => {
  await at.scrollIntoViewIfNeeded();
  const b = (await at.boundingBox())!;
  return [b.x + b.width / 2, b.y + b.height / 2];
};

/** Drag ``from`` onto ``to`` with a pointer, in small steps as a hand does. */
async function drag(page: Page, from: Locator, to: Locator) {
  // In the middle of the page: near its top or bottom edge it scrolls along while you drag.
  await from.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2 + 8, a.y + a.height / 2 + 8, { steps: 3 });
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 15 });
  await page.waitForTimeout(400);
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 - 2, { steps: 3 });
  await page.mouse.up();
}

test("the Home page is laid out your own way, saved for you alone, and reset puts it back", async ({ alice, bob, dana, browser }) => {
  test.setTimeout(180_000);
  const t = await HomeTest.start(alice, dana);
  const bAuth = await bearer(bob);
  const lampName = `Lamp ${stamp}`;
  const ha = new FakeHA({
    areas: [area("lounge", "Lounge"), area("kitchen", "Kitchen")],
    devices: ["d1", "d2", "d4"].map((d) => device(d, "lounge")).concat([device("d3", "kitchen"), device("d5", "kitchen"), device("d6")]),
    registry: [entry("light.lamp", "d1"), entry("light.strip", "d2"), entry("switch.kettle", "d3"), entry("sensor.temp", "d4"), entry("media_player.speaker", "d5"), entry("lock.front", "d6"), entry("scene.cosy", null, "homeassistant", { area_id: "lounge" })],
    states: [
      lamp("light.lamp", lampName, true), state("light.strip", "off", "Strip", { supported_color_modes: ["onoff"], color_mode: null }), state("switch.kettle", "off", "Kettle"),
      thermometer("sensor.temp", "Temperature", "21.5"), state("scene.cosy", "2026-01-01T00:00:00+00:00", "Cosy", { entity_id: ["light.lamp"] }),
      speaker("media_player.speaker", "Speaker", "playing", { media_title: "A song", media_artist: "A band" }), state("lock.front", "locked", "Front door"),
    ],
  });
  try {
    await t.connect(ha);
    const homeId = t.homeId;
    const aAuth = t.aAuth;
    expect(await (await call(alice, aAuth, "GET", `/home/${homeId}/layout`)).json()).toEqual({ widgets: null });

    // ---- the page as it comes: what the home has, then every room
    await alice.goto("/home");
    const board = alice.getByTestId("home-board");
    await expect(board.getByRole("button", { name: /^Lounge: 1 light, 21.5°/ })).toBeVisible({ timeout: 30_000 });
    await expect(board.getByRole("button", { name: /^Kitchen: / })).toBeVisible();
    expect(await kinds(alice)).toEqual(["scenes", "device", "music", "rest", "automations"]);
    await shot(alice, "hwidgets-01-default-desktop.png");

    // ---- customising: from the page as it is
    await alice.getByRole("button", { name: "More", exact: true }).click();
    await alice.getByRole("menuitem", { name: "Customise this page" }).click();
    await expect(alice.getByRole("heading", { name: "Make it yours" })).toBeVisible();
    expect(await names(alice)).toEqual(["Scenes", "Front door", "Music", "Rooms", "Automations"]);
    // Nothing on the page can be switched by accident while it's being arranged.
    const askedBefore = ha.did.length;
    await alice.mouse.click(...(await middle(alice.locator('[data-room="lounge"]'))));
    expect(ha.did.length).toBe(askedBefore);
    // (A tap says what the card shows instead.)
    await expect(alice.getByRole("dialog")).toContainText("What this card shows");
    await alice.keyboard.press("Escape");
    await expect(alice.getByRole("dialog")).toHaveCount(0);
    await expect(alice.getByRole("heading", { name: "Make it yours" })).toBeVisible();

    // Add the lamp as a widget of its own, above the rooms, and pull its corner to twice the width.
    const gallery = alice.getByRole("dialog", { name: "Add to your page" });
    await alice.getByRole("button", { name: "Add", exact: true }).click();
    await gallery.getByRole("tab", { name: "Lights" }).click();
    await gallery.getByRole("button", { name: `Add ${lampName}`, exact: true }).click();
    await expect(gallery.getByRole("button", { name: `${lampName} is on your page. Take it off` })).toBeVisible();
    // Favourites: a group picked by hand. The lock can go in; the group's one switch never touches it.
    await gallery.getByRole("tab", { name: "More" }).click();
    await gallery.getByRole("button", { name: /^Favourites/ }).click();
    const pick = alice.getByRole("dialog", { name: "Which devices?" });
    await expect(pick.getByLabel("Name")).toHaveValue("Favourites");
    for (const name of ["Kettle", "Strip", "Front door"]) await pick.getByRole("checkbox", { name: new RegExp(`^${name}`) }).click();
    await pick.getByRole("button", { name: "Add 3" }).click();
    await expect(alice.getByRole("dialog")).toHaveCount(0);
    expect(await names(alice)).toEqual(["Scenes", "Front door", "Music", lampName, "Favourites", "Rooms", "Automations"]);
    const corner = await middle(alice.getByRole("button", { name: `Resize ${lampName}` }));
    await alice.mouse.move(...corner);
    await alice.mouse.down();
    await alice.mouse.move(corner[0] + 170, corner[1], { steps: 8 });
    await alice.mouse.up();
    await expect(alice.getByRole("listitem", { name: new RegExp(`^${lampName}, wide`) })).toBeVisible();
    await shot(alice, "hwidgets-02-edit-desktop.png");

    // Drag with the pointer: the lamp up to where the front door is.
    await drag(alice, widget(alice, lampName), widget(alice, "Front door"));
    await expect.poll(async () => { const l = await names(alice); return l.indexOf(lampName) < l.indexOf("Front door"); }).toBe(true);
    // ...and with the keyboard: Favourites up two places, and it keeps the keyboard.
    const was = (await names(alice)).indexOf("Favourites");
    await widget(alice, "Favourites").focus();
    await alice.keyboard.press("ArrowUp");
    await alice.waitForTimeout(100);
    await alice.keyboard.press("ArrowUp");
    await expect.poll(async () => (await names(alice)).indexOf("Favourites")).toBe(was - 2);
    // Take the scenes off, think again, and take them off after all.
    await alice.getByRole("button", { name: "Take off Scenes" }).click();
    await alice.getByRole("button", { name: "Undo" }).first().click();
    expect(await names(alice)).toContain("Scenes");
    await alice.getByRole("button", { name: "Take off Scenes" }).click();
    const order = await names(alice);
    expect(order).not.toContain("Scenes");
    await alice.getByRole("button", { name: "Done" }).click();
    await expect(alice.getByRole("heading", { name: "Make it yours" })).toHaveCount(0);

    // ---- the page, their way
    const lamp = alice.locator('[data-widget="device"]').getByRole("switch", { name: new RegExp(`^${lampName}`) });
    await expect(lamp).toBeVisible();
    await expect(alice.locator('[data-widget="device"]').getByRole("slider", { name: new RegExp(lampName) })).toBeVisible();
    const favourites = alice.getByRole("region", { name: "Favourites" });
    await expect(favourites.getByRole("button", { name: "Front door, Locked" })).toBeVisible();
    await expect(alice.locator('[data-widget="music"]')).toContainText("A song");
    await shot(alice, "hwidgets-03-custom-desktop.png");

    // The widgets work: one switch for the favourites (never the lock), and pause from the music widget.
    await favourites.getByRole("switch", { name: "Everything in Favourites" }).click();
    await expect
      .poll(() => [...ha.did].sort())
      .toEqual(["light.turn_on light.strip", "switch.turn_on switch.kettle"]);
    await alice.locator('[data-widget="music"]').getByRole("button", { name: /^Pause/ }).click();
    await expect.poll(() => ha.on("media_player.speaker")).toEqual(["media_pause"]);
    expect(ha.on("lock.front")).toEqual([]);

    // ---- saved on the server, for alice alone
    const saved = (await (await call(alice, aAuth, "GET", `/home/${homeId}/layout`)).json()).widgets as { type: string; size: string; title?: string }[];
    expect(await kinds(alice)).toEqual(saved.map((w) => w.type));
    expect(saved.find((w) => w.title === lampName)?.size).toBe("m");
    await alice.reload();
    await expect(lamp).toBeVisible({ timeout: 30_000 });
    expect(await kinds(alice)).toEqual(saved.map((w) => w.type));
    for (const [page, auth] of [[bob, bAuth], [dana, t.dAuth]] as const) {
      expect((await call(page, auth, "GET", `/home/${homeId}/layout`)).status()).toBe(404);
      expect((await call(page, auth, "PUT", `/home/${homeId}/layout`, { widgets: [] })).status()).toBe(404);
    }

    // ---- on a phone: two columns, a finger holds a widget and drags it
    const phoneCtx = await browser.newContext({ storageState: await alice.context().storageState(), viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const phone = await phoneCtx.newPage();
    try {
      await phone.goto("/home");
      await expect(phone.locator('[data-widget="device"]').getByRole("switch", { name: new RegExp(`^${lampName}`) })).toBeVisible({ timeout: 30_000 });
      await shot(phone, "hwidgets-04-custom-phone.png");
      await phone.getByRole("button", { name: "More", exact: true }).click();
      await phone.getByRole("menuitem", { name: "Customise this page" }).click();
      const first = await names(phone);
      await shot(phone, "hwidgets-05-edit-phone.png");
      const from = (await widget(phone, first[1]).boundingBox())!;
      const to = (await widget(phone, first[0]).boundingBox())!;
      const client = await phoneCtx.newCDPSession(phone);
      const touch = (type: "touchStart" | "touchMove" | "touchEnd", x: number, y: number) => client.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
      const [x, y] = [from.x + from.width / 2, from.y + Math.min(from.height / 2, 60)];
      await touch("touchStart", x, y);
      await phone.waitForTimeout(350); // held: a quick swipe scrolls the page instead
      for (let i = 1; i <= 12; i++) await touch("touchMove", x + ((to.x + to.width / 2 - x) * i) / 12, y + ((to.y + 40 - y) * i) / 12);
      await phone.waitForTimeout(350);
      await touch("touchMove", to.x + to.width / 2, to.y + 38);
      await touch("touchEnd", 0, 0);
      await expect.poll(async () => (await names(phone)).slice(0, 2)).toEqual([first[1], first[0]]);
      // No sideways scroll: nothing is wider than the phone.
      expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
      await phone.waitForTimeout(200); // the click that ends a drag is swallowed for a moment
      await phone.getByRole("button", { name: "Cancel" }).click(); // not saved
      await expect(phone.getByRole("heading", { name: "Make it yours" })).toHaveCount(0);
      expect(await kinds(phone)).toEqual(saved.map((w) => w.type));
    } finally {
      await phoneCtx.close();
    }

    // ---- the lamp leaves the home: its widget says so, and can be taken off there and then
    ha.remove("light.lamp");
    const goneCard = alice.locator('[data-widget="device"]').filter({ hasText: lampName });
    await expect(goneCard).toContainText("This device is no longer in this home", { timeout: 20_000 });
    await shot(alice, "hwidgets-06-gone-desktop.png");
    await goneCard.getByRole("button", { name: "Take off" }).click();
    await expect(goneCard).toHaveCount(0);
    await expect.poll(async () => JSON.stringify((await (await call(alice, aAuth, "GET", `/home/${homeId}/layout`)).json()).widgets)).not.toContain("light.lamp");

    // ---- back as it came
    await alice.getByRole("button", { name: "More", exact: true }).click();
    await alice.getByRole("menuitem", { name: "Customise this page" }).click();
    await alice.getByRole("button", { name: "Put it back as it came" }).click();
    await expect(alice.getByRole("heading", { name: "Make it yours" })).toHaveCount(0);
    expect(await kinds(alice)).toEqual(["scenes", "device", "music", "rest", "automations"]);
    expect(await (await call(alice, aAuth, "GET", `/home/${homeId}/layout`)).json()).toEqual({ widgets: null });

    // ---- one device's widget can show another device, on this person's page alone.
    await call(alice, aAuth, "PUT", `/home/${homeId}/layout`, { widgets: [{ id: "k", type: "device", size: "m", title: "Kettle", key: `${t.boxId}/switch.kettle` }, { id: "r", type: "rest", size: "l" }] });
    await alice.reload();
    await alice.getByRole("button", { name: "More", exact: true }).click();
    await alice.getByRole("menuitem", { name: "Customise this page" }).click();
    await widget(alice, "Kettle").focus();
    await alice.keyboard.press("Enter");
    const which = alice.getByRole("dialog");
    await expect(which).toContainText("Only on your page.");
    await expect(which.getByRole("radio", { checked: true })).toContainText("Kettle");
    await which.getByRole("radio", { name: /^Temperature/ }).click();
    await expect(which).toHaveCount(0);
    expect(await names(alice)).toEqual(["Temperature", "Rooms"]);
    await alice.getByRole("button", { name: "Done" }).click();
    await expect(alice.locator('[data-widget="device"]')).toContainText("21.5°");

    // ---- a page made before the redesign, as it was saved then: every widget, in the same order
    const b = t.boxId;
    const old = [
      { id: "w1", type: "device", size: "m", title: "Kettle", key: `${b}/switch.kettle` },
      { id: "w2", type: "room", size: "l", title: "Lounge", area: "lounge" },
      { id: "w3", type: "group", size: "l", title: "Bedtime", items: [`${b}/light.strip`, `${b}/lock.front`] },
      { id: "w4", type: "music", size: "m", title: "Music" },
      { id: "w5", type: "scenes", size: "m", title: "Scenes", items: [`${b}/scene.cosy`] },
      { id: "w6", type: "rest", size: "l" },
    ];
    expect((await call(alice, aAuth, "PUT", `/home/${homeId}/layout`, { widgets: old })).ok()).toBe(true);
    await alice.reload();
    await expect(alice.getByRole("region", { name: "Bedtime" })).toBeVisible({ timeout: 30_000 });
    expect(await kinds(alice)).toEqual(old.map((w) => w.type));
    await expect(alice.getByRole("region", { name: "Lounge" }).getByRole("switch", { name: /^Strip/ })).toBeVisible(); // the whole room, on the page
    await expect(board.getByRole("button", { name: /^Kitchen: .*Open$/ })).toBeVisible(); // under Rooms: it has no widget of its own
    await expect(board.getByRole("button", { name: /^Lounge: .*Open$/ })).toHaveCount(0);
    await shot(alice, "hwidgets-07-carried-over.png");
    // Opening it to customise and pressing Done changes nothing.
    await alice.getByRole("button", { name: "More", exact: true }).click();
    await alice.getByRole("menuitem", { name: "Customise this page" }).click();
    await expect(alice.getByRole("heading", { name: "Make it yours" })).toBeVisible();
    expect(await names(alice)).toEqual(["Kettle", "Lounge", "Bedtime", "Music", "Scenes", "Rooms"]);
    await alice.getByRole("button", { name: "Done" }).click();
    await expect(alice.getByRole("heading", { name: "Make it yours" })).toHaveCount(0);
    expect((await (await call(alice, aAuth, "GET", `/home/${homeId}/layout`)).json()).widgets).toEqual(old);

    // ---- Home Assistant is disconnected and connected again: the same page, though it's a new connection.
    expect((await call(alice, aAuth, "DELETE", `/home/${homeId}/boxes/${b}`)).ok()).toBe(true);
    expect((await call(alice, aAuth, "POST", "/home/connect", { address: `http://host.docker.internal:${ha.port}`, token: TOKEN, home_id: homeId })).ok()).toBe(true);
    await alice.reload();
    await expect(alice.getByRole("region", { name: "Bedtime" }).getByRole("button", { name: "Front door, Locked" })).toBeVisible({ timeout: 30_000 });
    expect(await kinds(alice)).toEqual(old.map((w) => w.type));
  } finally {
    await t.end(ha);
  }
});
