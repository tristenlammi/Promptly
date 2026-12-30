// Unlocking and opening, a room dimmed in one go, and undo, in the real page
// against a pretend Home Assistant (lib/fakeHA.ts). Unlocking takes a held
// button: a tap does nothing by itself. The home's owner sets a PIN, and from
// then on unlocking, opening the garage door and a scene that opens something
// all ask for it, on the page and in the server; locking never does. A garage
// door that's wired as a plain switch is one once somebody says so. An
// automation may unlock from its button once that was allowed with the PIN;
// starting it by voice is a second yes of its own, and falls away again when
// the automation changes. A drag along a room dims its lights in one go, and
// Undo after a scene puts the lights back.
import { expect, test } from "../fixtures";
import { area, device, entry, FakeHA, lamp, state } from "../lib/fakeHA";
import { bearer, call, HomeTest, hold, shot } from "../lib/home";
import { readRun } from "../lib/stack";

test.describe.configure({ mode: "serial" });

const house = () =>
  new FakeHA({
    areas: [area("lounge", "Lounge"), area("hall", "Hall")],
    devices: [device("d1", "lounge"), device("d2", "lounge"), device("d3", "lounge"), device("d4", "hall"), device("d5", "hall"), device("d6", "hall")],
    registry: [entry("light.lamp", "d1"), entry("light.shelf", "d2"), entry("light.ceiling", "d3"), entry("lock.front", "d4"), entry("cover.garage", "d5"), entry("switch.roller", "d6", "shelly"), entry("scene.film", null, "homeassistant"), entry("scene.welcome", null, "homeassistant")],
    states: [
      lamp("light.lamp", "Floor lamp", true, 80), lamp("light.shelf", "Shelf", true, 60), lamp("light.ceiling", "Ceiling", false),
      state("lock.front", "locked", "Front door"), state("cover.garage", "closed", "Garage door", { device_class: "garage", supported_features: 11 }),
      state("switch.roller", "off", "Shed door"),
      state("scene.film", "2026-12-20T10:00:00+00:00", "Film", { entity_id: ["light.lamp", "light.shelf"] }),
      state("scene.welcome", "2026-12-20T10:00:00+00:00", "Welcome", { entity_id: ["light.lamp", "lock.front"] }),
    ],
  });

test("unlocking takes a held button and the home's PIN, a switch can be a door, and voice is a yes of its own", async ({ alice, bob, dana }) => {
  test.setTimeout(240_000);
  const t = await HomeTest.start(alice, dana);
  const bAuth = await bearer(bob);
  const ha = house();
  try {
    await t.connect(ha);
    expect((await t.api("POST", `/home/${t.homeId}/members`, { username: readRun().users.bob.username })).ok()).toBe(true);
    const act = (body: object) => t.api("POST", `/home/${t.homeId}/act`, { box_id: t.boxId, ...body });
    const bobActs = (body: object) => call(bob, bAuth, "POST", `/home/${t.homeId}/act`, { box_id: t.boxId, ...body });
    await alice.goto("/home");
    const board = alice.getByTestId("home-board");
    const sheet = alice.getByRole("dialog").last(); // the top one: a device opens over its room
    await expect(alice.locator('[data-room="lounge"]')).toBeVisible({ timeout: 20_000 });

    // ---- a hold unlocks; a short press doesn't; locking is a tap, from the headline.
    await board.getByRole("button", { name: /^Front door, Locked/ }).first().click();
    const unlock = sheet.getByRole("button", { name: "Hold to unlock" });
    await hold(alice, unlock, 500); // (under a quarter of a second is a tap, and a tap asks in words)
    await alice.waitForTimeout(400);
    expect(ha.on("lock.front")).toEqual([]);
    await alice.keyboard.press("Escape");
    await expect(alice.getByRole("dialog")).toHaveCount(0);
    await board.getByRole("button", { name: /^Front door, Locked/ }).first().click();
    await hold(alice, unlock, 1600);
    await expect.poll(() => ha.on("lock.front")).toEqual(["unlock"]);
    await alice.keyboard.press("Escape");
    await expect(alice.getByRole("heading", { name: "Front door is unlocked" })).toBeVisible({ timeout: 15_000 });
    await alice.getByRole("button", { name: "Lock it", exact: true }).click();
    await expect(alice.getByRole("heading", { name: "All is well" })).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => ha.on("lock.front")).toEqual(["unlock", "lock"]);
    expect((await act({ entity_id: "lock.front", action: "unlock" })).status()).toBe(428); // the server asks too

    // ---- a drag along the room's brightness dims the lights that are on, and only those.
    const lounge = alice.locator('[data-room="lounge"]');
    const bright = lounge.getByRole("slider");
    await bright.scrollIntoViewIfNeeded();
    const r = (await bright.boundingBox())!;
    await alice.mouse.move(r.x + r.width * 0.7, r.y + r.height / 2);
    await alice.mouse.down();
    await alice.mouse.move(r.x + r.width * 0.3, r.y + r.height / 2, { steps: 10 });
    await expect(lounge).toContainText(/\d+%/);
    await alice.mouse.up();
    await expect.poll(() => ha.on("light.lamp").length).toBe(1);
    await alice.waitForTimeout(400);
    const dims = ha.calls("light.turn_on").map((m) => m.service_data?.brightness_pct as number);
    expect(new Set(dims).size).toBe(1);
    expect(dims[0]).toBeGreaterThan(0);
    expect(dims[0]).toBeLessThan(70);
    expect(ha.on("light.shelf")).toHaveLength(1);
    expect(ha.on("light.ceiling")).toEqual([]);
    await expect(alice.getByRole("dialog")).toHaveCount(0); // it was a drag, not a tap

    // ---- a scene, and Undo: the lamps go back to how they were.
    await board.getByRole("button", { name: "Film, scene" }).click();
    await expect.poll(() => ha.on("scene.film")).toEqual(["turn_on"]);
    ha.set("light.lamp", "off");
    await alice.getByRole("button", { name: "Undo" }).first().click();
    await expect.poll(() => ha.states.get("light.lamp")!.state).toBe("on");
    expect(ha.on("lock.front")).toEqual(["unlock", "lock"]); // never a door

    // ---- a door that's wired as a plain switch: a tap away until somebody says what it is.
    await alice.locator('[data-room="hall"]').getByRole("button", { name: /^Hall: .*Open$/ }).click({ position: { x: 24, y: 14 } });
    const shed = alice.getByRole("dialog").getByRole("switch", { name: /^Shed door/ });
    await expect(shed).toBeVisible();
    await alice.getByRole("dialog").getByRole("button", { name: /^Shed door.*Open$/ }).click();
    await sheet.getByRole("switch", { name: "This is a door" }).click();
    await expect(sheet.getByRole("button", { name: "Hold to open or close" })).toBeVisible({ timeout: 15_000 });
    await expect(sheet.getByRole("switch", { name: "This is a door" })).toHaveAttribute("aria-checked", "true");
    await shot(alice, "20-this-is-a-door");
    await alice.keyboard.press("Escape");
    await expect(shed).toHaveCount(0); // no longer switched with a tap
    expect((await act({ entity_id: "switch.roller", action: "turn_on" })).status()).toBe(428);
    expect((await act({ entity_id: "switch.roller", action: "turn_off" })).status()).toBe(428);
    expect(ha.on("switch.roller")).toEqual([]);
    await alice.keyboard.press("Escape");
    await expect(alice.getByRole("dialog")).toHaveCount(0);

    // ---- the owner sets a PIN. A member can't, and can't see one.
    await alice.getByRole("button", { name: "More", exact: true }).click();
    await alice.getByRole("menuitem", { name: "Home settings" }).click();
    await sheet.getByRole("button", { name: /^PIN/ }).click();
    await sheet.getByRole("button", { name: "Set a PIN" }).click();
    for (const step of ["Choose a PIN, 4 to 8 numbers", "Type it once more"]) {
      await expect(sheet.getByText(step)).toBeVisible();
      await alice.keyboard.type("4826");
      await alice.keyboard.press("Enter");
    }
    await expect(alice.getByText(/PIN is on|PIN is set/i).first()).toBeVisible({ timeout: 15_000 });
    await alice.keyboard.press("Escape");
    await expect(alice.getByRole("dialog")).toHaveCount(0);
    expect((await call(bob, bAuth, "PUT", `/home/${t.homeId}/pin`, { pin: "0000" })).status()).toBe(403);
    expect(await (await call(bob, bAuth, "GET", "/home")).text()).not.toContain("4826");

    // The page asks, a wrong one opens nothing, the right one does.
    await board.getByRole("button", { name: /^Garage door, Closed/ }).first().click();
    await hold(alice, sheet.getByRole("button", { name: "Hold to open" }), 1600);
    await expect(sheet.getByText("Type the home's PIN to open")).toBeVisible();
    await alice.keyboard.type("1111");
    await alice.keyboard.press("Enter");
    await expect(sheet.getByText("That isn't the PIN. 4 tries left.")).toBeVisible();
    expect(ha.on("cover.garage")).toEqual([]);
    await alice.keyboard.type("4826");
    await alice.keyboard.press("Enter");
    await expect.poll(() => ha.on("cover.garage")).toEqual(["open_cover"]);
    await alice.keyboard.press("Escape");
    await alice.getByRole("button", { name: "Close it", exact: true }).click(); // closing never asks
    await expect.poll(() => ha.on("cover.garage")).toEqual(["open_cover", "close_cover"]);
    // A member too, and with no page in between.
    expect((await bobActs({ entity_id: "lock.front", action: "unlock", confirm: true })).status()).toBe(428);
    expect((await bobActs({ entity_id: "lock.front", action: "unlock", confirm: true, pin: "1111" })).status()).toBe(403);
    expect((await bobActs({ entity_id: "scene.welcome", action: "run", confirm: true })).status()).toBe(428);
    expect((await bobActs({ entity_id: "lock.front", action: "lock" })).ok()).toBe(true);
    expect(ha.on("scene.welcome")).toEqual([]);
    // Saying it isn't a door after all makes it less careful: that takes the PIN.
    const door = `/home/${t.homeId}/boxes/${t.boxId}/door`;
    expect((await call(bob, bAuth, "PUT", door, { entity_id: "switch.roller", on: false, pin: "4826" })).status()).toBe(403);
    expect((await t.api("PUT", door, { entity_id: "switch.roller", on: false })).status()).toBe(428);

    // ---- an automation that unlocks: only with the PIN, and then from its button.
    const made = await (await t.api("POST", `/home/${t.homeId}/automations`, { name: "Let me in" })).json();
    const graph = {
      version: 1,
      mode: "advanced",
      nodes: [
        { id: "t", type: "trigger.manual", position: { x: 0, y: 0 }, data: {} },
        { id: "a", type: "home.device", position: { x: 0, y: 130 }, data: { box: t.boxId, entity: "lock.front", name: "Front door", action: "unlock", value: null } },
      ],
      edges: [{ source: "t", target: "a" }],
    };
    const url = `/home/${t.homeId}/automations/${made.id}`;
    expect((await t.api("PUT", url, { graph, phrases: ["let me in"] })).status()).toBe(428);
    const saved = await t.api("PUT", url, { graph, phrases: ["let me in"], pin: "4826" });
    expect(await saved.json()).toMatchObject({ opens: true, voice: false });
    await bob.goto("/home");
    await bob.getByRole("button", { name: "Run Let me in" }).click({ timeout: 20_000 });
    const n = ha.on("lock.front").length;
    await hold(bob, bob.getByRole("button", { name: "Hold to run" }), 1600);
    await expect.poll(() => ha.on("lock.front").slice(n)).toEqual(["unlock"]);
    await expect(bob.getByText("Okay, Let me in is done.").first()).toBeVisible({ timeout: 15_000 });

    // ---- by voice: a switch of its own, that says what it means, and takes the PIN again.
    await alice.goto(`/home/automations/${t.homeId}/${made.id}`);
    const about = alice.getByRole("complementary", { name: "About this automation" });
    await expect(about).toContainText("it can't be started by voice until you turn that on", { timeout: 20_000 });
    const voice = about.getByRole("switch", { name: "Can be started by voice" });
    await expect(voice).toHaveAttribute("aria-checked", "false");
    await voice.click();
    const sure = about.getByRole("alertdialog");
    await expect(sure).toContainText("It unlocks Front door.");
    await expect(sure).toContainText("“let me in” to their unlocked phone");
    await shot(alice, "21-by-voice");
    await sure.getByRole("button", { name: "Allow it" }).click();
    await expect(alice.getByText("Type the home's PIN")).toBeVisible();
    await expect(voice).toHaveAttribute("aria-checked", "false"); // not yet
    await shot(alice, "22-by-voice-pin");
    await alice.keyboard.type("4826");
    await alice.keyboard.press("Enter");
    await expect(voice).toHaveAttribute("aria-checked", "true", { timeout: 15_000 });
    // Another phrase is another thing to agree to: it's off again.
    const changed = await t.api("PUT", url, { phrases: ["open sesame"], pin: "4826" });
    expect(await changed.json()).toMatchObject({ opens: true, voice: false });

    // With the PIN off again, what it allowed is gone.
    expect((await t.api("POST", `/home/${t.homeId}/pin/off`, { current: "4826" })).ok()).toBe(true);
    const m = ha.on("lock.front").length;
    await call(bob, bAuth, "POST", `/home/${t.homeId}/automations/${made.id}/run`, { confirm: true });
    await bob.waitForTimeout(800);
    expect(ha.on("lock.front").length).toBe(m);
  } finally {
    await t.end(ha);
  }
});
