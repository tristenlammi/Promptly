// Who runs a home, in the real page, against a pretend Home Assistant
// (lib/fakeHA.ts). A member uses the home and is shown no setting-up
// controls; the owner makes them a co-owner and they get them; the owner
// passes the home on and stays as a co-owner; the new owner deletes the home,
// and Home Assistant is only let go of. The server refuses each thing the
// page hides.
import { type Page } from "@playwright/test";

import { expect, stamp, test } from "../fixtures";
import { area, device, entry, FakeHA, lamp, thermometer } from "../lib/fakeHA";
import { bearer, call, HomeTest } from "../lib/home";
import { readRun } from "../lib/stack";

test.describe.configure({ mode: "serial" });

const shots = process.env.E2E_SHOTS_DIR;

test("a member uses a home, a co-owner sets it up, and the owner passes it on or deletes it", async ({ alice, bob, dana }) => {
  test.setTimeout(150_000);
  const t = await HomeTest.start(alice, dana);
  const bAuth = await bearer(bob);
  const name = `Manage ${stamp}`;
  const ha = new FakeHA({ areas: [area("lounge", "Lounge"), area("den", "Den")], devices: [device("d1", "lounge"), device("d2", "den"), device("d3", "lounge")], registry: [entry("sensor.lounge", "d3"), entry("light.lamp", "d1"), entry("light.den", "d2")], states: [thermometer("sensor.lounge", "Lounge temperature", "21.0"), lamp("light.lamp", `Lamp ${stamp}`, false), lamp("light.den", "Den lamp", false)] });
  let homeId = "";
  try {
    await t.connect(ha, name);
    homeId = t.homeId;
    const { aAuth, boxId } = t;
    const bobName = readRun().users.bob.username;
    expect((await call(alice, aAuth, "POST", `/home/${homeId}/members`, { username: bobName })).ok()).toBe(true);
    const bobId = ((await (await call(alice, aAuth, "GET", "/home")).json()).homes as { id: string; members: { id: string; username: string }[] }[]).find((h) => h.id === homeId)!.members.find((m) => m.username === bobName)!.id;
    const open = async (page: Page) => {
      await page.goto("/home");
      await page.getByRole("tab", { name }).click({ timeout: 20_000 }).catch(() => undefined); // only shown with more than one home
      await expect(page.getByRole("button", { name: /^Lounge: .*Open$/ })).toBeVisible({ timeout: 20_000 });
    };
    const settings = async (page: Page, view?: string) => {
      await page.getByRole("button", { name: "More", exact: true }).click();
      await page.getByRole("menuitem", { name: "Home settings" }).click();
      const sheet = page.getByRole("dialog");
      await expect(sheet).toContainText(name);
      if (view) await sheet.getByRole("button", { name: new RegExp(`^${view}`) }).click();
      return sheet;
    };

    // A member: the devices, and nothing for setting the home up.
    await open(bob);
    await bob.getByRole("button", { name: "More", exact: true }).click();
    await expect(bob.getByRole("menuitem", { name: "Home settings" })).toBeVisible();
    await expect(bob.getByRole("menuitem", { name: "Add a device" })).toHaveCount(0);
    await bob.keyboard.press("Escape");
    await bob.getByRole("switch", { name: "All lights in Lounge" }).click();
    await expect.poll(() => ha.did).toEqual(["light.turn_on light.lamp"]);
    let sheet = await settings(bob);
    for (const theirs of ["Rooms", "PIN", "Name", "Add a device"]) await expect(sheet.getByRole("button", { name: new RegExp(`^${theirs}`) })).toHaveCount(0);
    await sheet.getByRole("button", { name: /^Home Assistant/ }).click();
    await expect(sheet).toContainText("Connected");
    await expect(sheet).not.toContainText("host.docker.internal"); // where it is, is for whoever looks after it
    for (const theirs of ["Disconnect", "Change the address or token"]) await expect(sheet.getByRole("button", { name: theirs })).toHaveCount(0);
    await sheet.getByRole("button", { name: "Back", exact: true }).click();
    await sheet.getByRole("button", { name: /^People/ }).click();
    await expect(sheet).toContainText("You can use everything in this home");
    await expect(sheet.getByLabel("Username to add")).toHaveCount(0);
    await expect(sheet.getByRole("button", { name: "Leave this home" })).toBeVisible();
    if (shots) await bob.screenshot({ path: `${shots}/hmanage-01-member-settings.png` });
    // ...and the server refuses what the page doesn't offer.
    for (const [method, url, data] of [
      ["PATCH", `/home/${homeId}`, { name: "Mine" }],
      ["GET", `/home/${homeId}/boxes/${boxId}/connection`, undefined],
      ["PUT", `/home/${homeId}/boxes/${boxId}/connection`, { address: "http://192.168.1.9:8123", token: "x".repeat(40) }],
      ["PUT", `/home/${homeId}/boxes/${boxId}/shows`, { area: "", what: "quiet", value: ["light.lamp"] }],
      ["PUT", `/home/${homeId}/boxes/${boxId}/rooms/order`, { order: ["den", "lounge"] }],
      ["DELETE", `/home/${homeId}/boxes/${boxId}`, undefined],
      ["DELETE", `/home/${homeId}`, undefined],
    ] as const) {
      expect((await call(bob, bAuth, method, url, data)).status(), `${method} ${url}`).toBe(403);
    }

    // The owner makes them a co-owner.
    await open(alice);
    sheet = await settings(alice, "People");
    await expect(sheet).toContainText("You own this home");
    if (shots) await alice.screenshot({ path: `${shots}/hmanage-02-owner-people.png` });
    await sheet.getByRole("button", { name: /^Make .* a co-owner$/ }).click();
    await expect(sheet.getByRole("button", { name: /^Stop .* being a co-owner$/ })).toBeVisible({ timeout: 15_000 });
    await expect(sheet).toContainText("Co-owner");
    if (shots) await alice.screenshot({ path: `${shots}/hmanage-03-co-owner-made.png` });

    // The co-owner sets the home up, and can't take it.
    await open(bob);
    await bob.getByRole("button", { name: "More", exact: true }).click();
    await expect(bob.getByRole("menuitem", { name: "Add a device" })).toBeVisible();
    await bob.keyboard.press("Escape");
    sheet = await settings(bob);
    for (const theirs of ["Rooms", "PIN", "Name"]) await expect(sheet.getByRole("button", { name: new RegExp(`^${theirs}`) })).toBeVisible();
    // The order of the rooms: Promptly's own, for everyone, and not a word of it to Home Assistant.
    await sheet.getByRole("button", { name: /^Rooms/ }).click();
    await sheet.getByRole("button", { name: "Move Lounge down" }).click();
    await expect(sheet.getByRole("list", { name: "Rooms" }).getByRole("listitem").first()).toContainText("Den");
    await expect.poll(async () => JSON.stringify((await t.home() as unknown as { areas: { id: string }[] }).areas.map((a) => a.id))).toBe('["den","lounge"]');
    await sheet.getByRole("button", { name: "Back", exact: true }).click();
    await sheet.getByRole("button", { name: /^People/ }).click();
    await expect(sheet).toContainText("You're a co-owner");
    await expect(sheet.getByRole("button", { name: /co-owner$/ })).toHaveCount(0);
    await expect(sheet.getByRole("button", { name: "Leave or delete this home…" })).toHaveCount(0);
    if (shots) await bob.screenshot({ path: `${shots}/hmanage-04-co-owner-settings.png` });
    expect((await call(bob, bAuth, "PUT", `/home/${homeId}/owner`, { user_id: bobId })).status()).toBe(403);
    expect((await call(bob, bAuth, "DELETE", `/home/${homeId}`)).status()).toBe(403);

    // The owner goes: pass it on (staying as a co-owner), or delete it.
    await open(alice);
    sheet = await settings(alice, "People");
    await sheet.getByRole("button", { name: "Leave or delete this home…" }).click();
    const going = sheet.getByRole("group", { name: "Leave or delete this home" });
    await expect(going).toContainText("A home always has an owner");
    await expect(going.getByRole("button", { name: "Delete this home" })).toBeDisabled();
    if (shots) await alice.screenshot({ path: `${shots}/hmanage-05-owner-leaving.png`, fullPage: true });
    await going.getByRole("button", { name: "Pass it on, stay as co-owner" }).click();
    await expect(alice.getByText(/You're a co-owner\.$/).first()).toBeVisible({ timeout: 15_000 });
    const roles = ((await (await call(alice, aAuth, "GET", "/home")).json()).homes as { id: string; role: string; members: { id: string; role: string }[] }[]).find((h) => h.id === homeId)!;
    expect(roles.role).toBe("coowner");
    expect(roles.members.find((m) => m.id === bobId)!.role).toBe("owner");

    // The new owner deletes the home: Home Assistant is let go of, and keeps everything.
    await open(bob);
    sheet = await settings(bob, "People");
    await sheet.getByRole("button", { name: "Leave or delete this home…" }).click();
    const deleting = sheet.getByRole("group", { name: "Leave or delete this home" });
    await deleting.getByLabel("Home's name, to delete it").fill(name);
    if (shots) await bob.screenshot({ path: `${shots}/hmanage-06-delete-home.png`, fullPage: true });
    await deleting.getByRole("button", { name: "Delete this home" }).click();
    await expect(bob.getByText(`${name} is deleted.`)).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => ha.connected).toBe(false);
    expect(ha.did).toEqual(["light.turn_on light.lamp"]);
    expect(ha.refused).toEqual([]);
    for (const [page, auth] of [[alice, aAuth], [bob, bAuth]] as const) {
      expect(await (await call(page, auth, "GET", "/home")).text()).not.toContain(homeId);
      expect((await call(page, auth, "GET", `/home/${homeId}/state`)).status()).toBe(404);
    }
    homeId = "";
  } finally {
    if (homeId) await call(bob, bAuth, "DELETE", `/home/${homeId}`); // whoever owns it by now
    await t.end(ha);
  }
});
