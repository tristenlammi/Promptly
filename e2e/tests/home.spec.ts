// Promptly Home in the real page, through the real connector, against a
// pretend Home Assistant that speaks the real one's websocket (lib/fakeHA.ts)
// with a token whose user isn't an administrator.
//
// From nothing: what's needed is typed in, wrong ones are explained, and the
// home is there, room by room, with what Home Assistant hides or repeats put
// right. A tap switches a lamp, a change at the lamp shows by itself, and
// what's added in Home Assistant appears. A room's temperature is the sensor
// somebody picked, and stays that one through a reload, a restart of Home
// Assistant and a new token. Nobody outside the home sees any of it. And all
// that connecting, being connected and leaving ever send is questions.
import { chromium } from "@playwright/test";

import { expect, test } from "../fixtures";
import { aHouse, device, entry, lamp, READS, TOKEN, type FakeHA } from "../lib/fakeHA";
import { bearer, call, HomeTest, shot } from "../lib/home";

test.describe.configure({ mode: "serial" });

test("a Home Assistant is connected, used, chosen from and let go of, and only ever asked for what somebody tapped", async ({ alice, bob, dana }) => {
  test.setTimeout(240_000);
  const t = await HomeTest.start(alice, dana);
  let ha: FakeHA | null = aHouse();
  try {
    const address = await ha.up();

    // ---- the first screen: wrong ones are explained, and nothing is kept.
    await alice.goto("/home");
    await expect(alice.getByRole("heading", { name: "Connect your home" })).toBeVisible({ timeout: 20_000 });
    const go = alice.getByRole("button", { name: "Connect", exact: true });
    const say = alice.getByRole("alert").filter({ hasText: /\w/ });
    await expect(go).toBeDisabled();
    await expect(alice.getByText("one that isn't an administrator")).toBeVisible();
    await alice.getByRole("button", { name: "How to make one" }).click();
    await expect(alice.getByText("Long-lived access tokens")).toBeVisible();
    await shot(alice, "01-connect");
    await alice.getByLabel("Its address").fill("http://localhost:8123");
    await alice.getByLabel("An access token").fill(TOKEN);
    await go.click();
    await expect(say).toContainText("“localhost” only works on the computer it's typed on");
    await alice.getByLabel("Its address").fill("http://host.docker.internal:9");
    await go.click();
    await expect(say).toContainText("Check the address, and that Home Assistant is running", { timeout: 30_000 });
    await alice.getByLabel("Its address").fill(address);
    await alice.getByLabel("An access token").fill(TOKEN.replace("good", "wrong"));
    await go.click();
    await expect(say).toContainText("Home Assistant doesn't accept that token");
    await shot(alice, "02-connect-wrong-token");
    expect(await t.homes()).toEqual([]);

    // ---- the right ones, and the home is there.
    await alice.getByLabel("An access token").fill(TOKEN);
    await go.click();
    const board = alice.getByTestId("home-board");
    const card = (room: string) => board.locator(`[data-room]`).filter({ hasText: room });
    // Two downlights hidden in their group are one light; the fridge isn't the kitchen's temperature.
    await expect(board.getByRole("button", { name: "Kitchen: 1 light, 22.4°. Open" })).toBeVisible({ timeout: 30_000 });
    // The Hue room that switches both lamps isn't a third one.
    await expect(board.getByRole("button", { name: "Lounge: 1 light. Open" })).toBeVisible();
    // Two sensors and nobody has said which: no number, and no nagging either.
    await expect(board.getByRole("button", { name: "Study: 2 things. Open" })).toBeVisible();
    await expect(alice.getByText("Choose a sensor")).toHaveCount(0);
    // A lock's battery is a diagnostic one, and is warned about.
    await expect(alice.getByRole("heading", { name: "Front door: battery is low" })).toBeVisible();
    await expect(alice.getByRole("group", { name: "At a glance" })).toContainText("Locked");
    await shot(alice, "03-dashboard");
    const id = await t.homes();
    expect(id).toHaveLength(1);
    t.homeId = id[0].id;
    t.boxId = id[0].boxes[0].id;
    expect(ha.did).toEqual([]);

    // ---- into a room; a tap switches a lamp, and the other side switches one back.
    const into = async (room: string) => {
      const out = alice.getByRole("button", { name: "Back to Home" });
      if (await out.count()) await out.click();
      await board.getByRole("button", { name: new RegExp(`^${room}: .*Open$`) }).click();
      await expect(alice.getByRole("heading", { name: room, exact: true })).toBeVisible();
    };
    await into("Lounge");
    const floor = alice.getByRole("switch", { name: /^Floor lamp/ });
    await expect(floor).toHaveAttribute("aria-checked", "true");
    await floor.click();
    await expect.poll(() => ha!.did).toEqual(["light.turn_off light.lamp"]);
    await expect(floor).toHaveAttribute("aria-checked", "false");
    ha.set("light.shelf", "on", { brightness: 255 });
    await expect(alice.getByRole("switch", { name: /^Shelf/ })).toHaveAttribute("aria-checked", "true", { timeout: 15_000 });
    // One speaker, though Home Assistant has it three times.
    await expect(alice.getByRole("button", { name: /^Lounge speaker/ }).first()).toBeVisible();
    await expect(alice.getByRole("button", { name: /^Lounge, / })).toHaveCount(0);
    await shot(alice, "04-room");

    // ---- something is added in Home Assistant: it's there, with nothing restarted or reloaded.
    ha.add({ device: device("d_new", "lounge"), entry: entry("light.reading", "d_new", "hue"), state: lamp("light.reading", "Reading lamp", false) });
    await expect(alice.getByRole("switch", { name: /^Reading lamp/ })).toBeVisible({ timeout: 20_000 });
    await alice.getByRole("button", { name: "Back to Home" }).click();
    await alice.getByRole("button", { name: "More", exact: true }).click();
    await alice.getByRole("menuitem", { name: "Add a device" }).click();
    await expect(alice.getByRole("dialog", { name: "Add a device" }).getByRole("link", { name: "Add it in Home Assistant" })).toHaveAttribute("href", address.replace("host.docker.internal", new URL(alice.url()).hostname));
    await shot(alice, "05-add-a-device");
    await alice.keyboard.press("Escape");

    // ---- which sensor is the study's: picked, by name, from what each reads now.
    await alice.getByRole("button", { name: "More", exact: true }).click();
    await alice.getByRole("menuitem", { name: "Customise this page" }).click();
    await expect(card("Study")).toContainText("Choose a sensor");
    await shot(alice, "06-customising");
    await alice.mouse.click(...(await middle(card("Study"))));
    const panel = alice.getByRole("dialog");
    await expect(panel).toContainText("What this card shows");
    await expect(panel).toContainText("Study");
    await shot(alice, "07-what-this-card-shows");
    await panel.getByRole("button", { name: /^Temperature/ }).click();
    const options = panel.getByRole("radio");
    // This room's first, "Nothing" is a choice, and 4.1° is plainly the fridge.
    await expect(options.nth(0)).toContainText("Nothing");
    await expect(options.nth(1)).toContainText("Desk sensor");
    await expect(options.nth(2)).toContainText("Window sensor");
    await expect(panel.getByRole("radio", { name: /Fridge temperature.*Kitchen.*4.1°/ })).toBeVisible();
    await expect(panel.getByRole("radio", { checked: true })).toHaveCount(0);
    await shot(alice, "08-pick-a-sensor");
    await panel.getByRole("radio", { name: /^Window sensor/ }).click();
    await expect(panel.getByRole("button", { name: /^Temperature/ })).toContainText("Window sensor, 23.9°");
    await alice.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(card("Study")).toContainText("23.9°");
    // The room's lamp leaves the shelf alone from now on.
    await alice.mouse.click(...(await middle(card("Lounge"))));
    await panel.getByRole("button", { name: /^Lights/ }).click();
    await panel.getByRole("switch", { name: "Shelf" }).click();
    await expect(panel.getByRole("switch", { name: "Shelf" })).toHaveAttribute("aria-checked", "false");
    await shot(alice, "09-which-lights");
    await alice.keyboard.press("Escape");
    // The top of the page: the battery isn't warned about any more, and that is said plainly first.
    await alice.getByRole("button", { name: /^The top of the page/ }).click();
    await panel.getByRole("button", { name: /^Warns about/ }).click();
    await panel.getByRole("switch", { name: "Warn about Front door Battery" }).click();
    await expect(panel.getByRole("alertdialog")).toContainText("Promptly won't say when it's running low");
    await shot(alice, "10-warnings");
    await panel.getByRole("button", { name: "Stop warning" }).click();
    await expect(panel.getByRole("switch", { name: "Warn about Front door Battery" })).toHaveAttribute("aria-checked", "false");
    await alice.keyboard.press("Escape");
    await alice.getByRole("button", { name: "Done" }).click();
    await expect(alice.getByRole("heading", { name: "All is well" })).toBeVisible({ timeout: 15_000 });
    // The room's lamp: only the ones that count.
    const before = ha.did.length;
    await board.getByRole("switch", { name: "All lights in Lounge" }).click();
    await expect.poll(() => ha!.did.length).toBeGreaterThan(before);
    await alice.waitForTimeout(800);
    expect(ha.on("light.shelf")).toEqual([]);
    expect(ha.on("light.reading")).toEqual(["turn_on"]);

    // ---- all of that is still so after a reload…
    const still = async () => {
      await expect(board.getByRole("button", { name: /^Study: 2?.*23.9°/ })).toBeVisible({ timeout: 60_000 });
      await expect(alice.getByRole("heading", { name: "All is well" }).or(alice.getByRole("heading", { name: "Back, and all is well" }))).toBeVisible({ timeout: 15_000 });
    };
    await alice.reload();
    await still();
    // …and after Home Assistant was restarted: the page says it's away, and comes back by itself.
    await ha.down();
    await expect(alice.getByRole("heading", { name: /Can't reach your home|Connecting to your home/ })).toBeVisible({ timeout: 30_000 });
    await expect(alice.getByRole("heading", { name: "Can't reach your home" })).toBeVisible({ timeout: 30_000 });
    await shot(alice, "11-away");
    const asked = ha.did.length;
    await board.getByRole("switch", { name: "All lights in Lounge" }).click(); // nothing is pretended
    await expect(alice.getByText("Nothing was changed. Your home can't be reached right now.").first()).toBeVisible();
    await ha.up();
    await still();
    expect(ha.did.length).toBe(asked);
    // The chosen sensor goes quiet: that's said, and the other one doesn't take its place.
    ha.set("sensor.study_b", "unavailable");
    await expect(card("Study")).toContainText("Sensor isn't answering", { timeout: 15_000 });
    await expect(card("Study")).not.toContainText("20.1");
    await shot(alice, "12-sensor-silent");
    ha.set("sensor.study_b", "23.9");

    // ---- the token is deleted in Home Assistant: said in words, and a new one puts it right.
    ha.revoke();
    await expect(alice.getByText("Home Assistant doesn't accept that token. It may have been deleted there.").first()).toBeVisible({ timeout: 60_000 });
    await shot(alice, "13-token-gone");
    ha.token = TOKEN.replace("good", "newer");
    await alice.getByRole("button", { name: "The connection" }).click();
    await expect(panel).toContainText(address);
    await shot(alice, "14-the-connection");
    await panel.getByRole("button", { name: "Change the address or token" }).click();
    await expect(panel.getByLabel("Its address")).toHaveValue(address);
    await expect(panel.getByLabel("An access token")).toHaveValue(""); // never given back
    await panel.getByLabel("An access token").fill(ha.token);
    await panel.getByRole("button", { name: "Save" }).click();
    await expect(alice.getByText("Connected").first()).toBeVisible({ timeout: 20_000 });
    await alice.keyboard.press("Escape");
    await still();

    // ---- nobody outside the home sees it: another person, or the admin. And nobody ever sees the token.
    const bAuth = await bearer(bob);
    for (const [page, auth] of [[bob, bAuth], [dana, t.dAuth]] as const) {
      expect(await (await call(page, auth, "GET", "/home")).text()).not.toContain(t.homeId);
      expect((await call(page, auth, "GET", `/home/${t.homeId}/state`)).status()).toBe(404);
      expect((await call(page, auth, "GET", `/home/${t.homeId}/boxes/${t.boxId}/connection`)).status()).toBe(404);
      expect((await call(page, auth, "POST", `/home/${t.homeId}/act`, { box_id: t.boxId, entity_id: "light.lamp", action: "turn_off" })).status()).toBe(404);
    }
    for (const url of ["/home", `/home/${t.homeId}/state`, `/home/${t.homeId}/boxes/${t.boxId}/connection`]) {
      const said = await (await t.api("GET", url)).text();
      expect(said).not.toContain("newer");
      expect(said).not.toContain(TOKEN.slice(0, 40));
    }

    // ---- let go of: the page is the first screen again, and Home Assistant is left alone.
    await alice.getByRole("button", { name: "More", exact: true }).click();
    await alice.getByRole("menuitem", { name: "Home settings" }).click();
    await shot(alice, "15-home-settings");
    await panel.getByRole("button", { name: /^Home Assistant/ }).click();
    await panel.getByRole("button", { name: "Disconnect" }).click();
    await expect(panel.getByRole("alertdialog")).toContainText("Nothing changes in Home Assistant");
    await shot(alice, "16-disconnect");
    await panel.getByRole("alertdialog").getByRole("button", { name: "Disconnect" }).click();
    await expect(alice.getByRole("heading", { name: "Connect your home" })).toBeVisible({ timeout: 20_000 });
    await expect(alice.getByText("your page and your automations are still here")).toBeVisible();
    await expect.poll(() => ha!.connected).toBe(false);

    // Every message, from the first to the last: questions, and the three taps.
    const kinds = [...new Set(ha.got.map((m) => m.type))].filter((k) => k !== "call_service");
    expect(kinds.filter((k) => !READS.includes(k))).toEqual([]);
    expect(ha.refused).toEqual([]);
    expect(ha.http.filter((h) => !h.startsWith("GET "))).toEqual([]);
    expect([...new Set(ha.did.map((d) => d.split(".")[0]))]).toEqual(["light"]);

    // ---- connected again, what this home had chosen is still chosen.
    await alice.getByLabel("Its address").fill(address);
    await alice.getByLabel("An access token").fill(ha.token);
    await alice.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(board.getByRole("button", { name: /^Study: .*23.9°/ })).toBeVisible({ timeout: 30_000 });
    // (Except what it was told not to warn about: a new Home Assistant warns about everything.)
    await expect(alice.getByRole("heading", { name: "Front door: battery is low" })).toBeVisible();
  } finally {
    await t.end(ha);
    ha = null;
  }
});

test("someone who may not reach the home network is told what they can use", async ({ alice, dana }) => {
  const t = await HomeTest.start(alice, dana);
  const ha = aHouse();
  try {
    await t.near(false);
    const address = await ha.up();
    await alice.goto("/home");
    await expect(alice.getByText("The https:// address that opens it from anywhere.")).toBeVisible({ timeout: 20_000 });
    await alice.getByLabel("Its address").fill(address);
    await alice.getByLabel("An access token").fill(TOKEN);
    await alice.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(alice.getByRole("alert").filter({ hasText: /\w/ })).toContainText("An admin has to allow your account");
    expect(ha.got).toEqual([]);
  } finally {
    await t.end(ha);
  }
});

test("the same over plain http at a name on the home network", async ({ alice, dana }) => {
  test.setTimeout(240_000);
  const t = await HomeTest.start(alice, dana);
  const ha = aHouse();
  const browser = await chromium.launch({ args: ["--host-resolver-rules=MAP nas.test 127.0.0.1"] });
  try {
    const there = new URL(alice.url());
    there.hostname = "nas.test";
    const mine = await alice.context().storageState();
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      storageState: { cookies: mine.cookies.map((c) => ({ ...c, domain: "nas.test", secure: false })), origins: mine.origins.map((o) => ({ ...o, origin: there.origin })) },
    });
    const page = await context.newPage();
    const broke: string[] = [];
    page.on("pageerror", (e) => broke.push(e.message));
    await page.goto(`${there.origin}/home`);
    await expect(page.getByRole("heading", { name: "Connect your home" })).toBeVisible({ timeout: 20_000 });
    expect(await page.evaluate(() => window.isSecureContext)).toBe(false);
    await page.getByLabel("Its address").fill(await ha.up());
    await page.getByLabel("An access token").fill(TOKEN);
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    const board = page.getByTestId("home-board");
    await board.getByRole("switch", { name: "All lights in Kitchen" }).click({ timeout: 30_000 });
    await expect.poll(() => ha.did).toEqual(["light.turn_off light.kitchen_downlights"]); // the group is the light
    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: "Customise this page" }).click();
    await page.getByRole("button", { name: /^The top of the page/ }).click();
    await page.getByRole("dialog").getByRole("button", { name: /^Temperature/ }).click();
    await page.getByRole("radio", { name: /^Kitchen climate/ }).click();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("group", { name: "At a glance" })).toContainText("22.4°");
    expect(broke).toEqual([]);
  } finally {
    await browser.close();
    await t.end(ha);
  }
});

async function middle(at: import("@playwright/test").Locator): Promise<[number, number]> {
  await at.scrollIntoViewIfNeeded();
  const b = (await at.boundingBox())!;
  return [b.x + b.width / 2, b.y + b.height / 2];
}
