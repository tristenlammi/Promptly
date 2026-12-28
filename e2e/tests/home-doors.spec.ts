// Unlocking and opening, a room dimmed in one go, and undo, in the real page
// against a stand-in box (lib/fakeBox.ts). Unlocking takes a held button: a
// tap does nothing by itself. The home's owner sets a PIN, and from then on
// unlocking, opening the garage door and a scene that opens something all ask
// for it, on the page and in the server; locking never does. An automation
// may unlock only once the owner allowed it with the PIN, and then its phrase
// works; the assistant itself never can. A drag along a room dims its lights
// in one request, and Undo after a scene puts the lights back.
//
// Home is off by default: the spec turns it on, and puts everything back.
import { type APIResponse, type Locator, type Page } from "@playwright/test";

import { expect, stamp, test } from "../fixtures";
import { FakeBox, readSetup } from "../lib/fakeBox";
import { BASE_URL, readRun } from "../lib/stack";

test.describe.configure({ mode: "serial" });

async function bearer(page: Page): Promise<string> {
  const seen = page.waitForRequest((r) => !!r.headers()["authorization"] && r.url().includes("/api/"));
  await page.goto("/files");
  return (await seen).headers()["authorization"];
}
const call = (page: Page, auth: string, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, data?: unknown): Promise<APIResponse> =>
  page.request.fetch(`/api${url}`, { method, headers: { Authorization: auth }, data });

/** Press and keep pressing, as a finger does. */
async function hold(page: Page, at: Locator, ms: number) {
  const b = (await at.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(ms);
  await page.mouse.up();
}

test("unlocking takes a held button and the home's PIN, a room dims in one go, and a scene can be undone", async ({ alice, bob, dana }) => {
  test.setTimeout(240_000);
  const [aAuth, bAuth, dAuth] = [await bearer(alice), await bearer(bob), await bearer(dana)];
  const before = await (await call(dana, dAuth, "GET", "/admin/home/settings")).json();
  expect((await call(dana, dAuth, "PATCH", "/admin/home/settings", { enabled: true })).ok()).toBe(true);
  const name = `Doors ${stamp}`;
  let homeId = "";
  let boxId = "";
  let box: FakeBox | null = null;
  try {
    const prepared = await (await call(dana, dAuth, "POST", "/admin/home/boxes", { label: `e2e doors ${stamp}`, server_url: BASE_URL })).json();
    boxId = prepared.box.id;
    box = new FakeBox(
      readSetup(prepared.setup),
      [{ id: "lounge", name: "Lounge" }, { id: "hall", name: "Hall" }],
      [
        { id: "light.lamp", domain: "light", name: "Floor lamp", state: "on", bri: 80, area: "lounge", x: { modes: ["brightness"] } },
        { id: "light.shelf", domain: "light", name: "Shelf", state: "on", bri: 60, area: "lounge", x: { modes: ["brightness"] } },
        { id: "light.ceiling", domain: "light", name: "Ceiling", state: "off", area: "lounge", x: { modes: ["brightness"] } },
        { id: "lock.front", domain: "lock", name: "Front door", state: "locked", area: "hall" },
        { id: "cover.garage", domain: "cover", name: "Garage door", state: "closed", cls: "garage", area: "hall", x: { can: ["open", "close", "stop"] } },
        { id: "scene.film", domain: "scene", name: "Film", state: "", x: { opens: false, sets: ["light.lamp", "light.shelf"] } },
        { id: "scene.welcome", domain: "scene", name: "Welcome", state: "", x: { opens: true } },
      ],
    );
    await box.up();
    const claimed = await call(alice, aAuth, "POST", "/home/claim", { code: prepared.claim_code, home_name: name });
    expect(claimed.ok(), await claimed.text()).toBe(true);
    homeId = (await claimed.json()).home_id;
    expect((await call(alice, aAuth, "POST", `/home/${homeId}/members`, { username: readRun().users.bob.username })).ok()).toBe(true);
    const did = (entity: string) => box!.asked.filter((q) => q.op === "do" && q.args.entity === entity).map((q) => q.args.action);
    const act = (page: Page, auth: string, body: object) => call(page, auth, "POST", `/home/${homeId}/act`, { box_id: boxId, ...body });
    const open = async (page: Page) => {
      await page.goto("/home");
      await page.getByRole("tab", { name }).click({ timeout: 10_000 }).catch(() => undefined); // only shown with more than one home
      await expect(page.locator('[data-room="lounge"]')).toBeVisible({ timeout: 20_000 });
    };
    await open(alice);
    const board = alice.getByTestId("home-board");
    const sheet = alice.getByRole("dialog");

    // ---- a hold unlocks; a short press doesn't; locking is a tap, from the headline.
    await board.getByRole("button", { name: "Front door, Locked" }).click();
    const unlock = sheet.getByRole("button", { name: "Hold to unlock" });
    await hold(alice, unlock, 250);
    await alice.waitForTimeout(400);
    expect(did("lock.front")).toEqual([]);
    await alice.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await board.getByRole("button", { name: "Front door, Locked" }).click();
    await hold(alice, unlock, 1600);
    await expect.poll(() => did("lock.front")).toEqual(["unlock"]);
    await alice.keyboard.press("Escape");
    await expect(alice.getByRole("heading", { name: "Front door is unlocked" })).toBeVisible({ timeout: 15_000 });
    await alice.getByRole("button", { name: "Lock it", exact: true }).click();
    await expect(alice.getByRole("heading", { name: "All is well" })).toBeVisible({ timeout: 15_000 });
    expect(did("lock.front")).toEqual(["unlock", "lock"]);
    // The server asks too: a request that skips the page is not enough.
    expect((await act(alice, aAuth, { entity_id: "lock.front", action: "unlock" })).status()).toBe(428);

    // ---- a drag along the room dims the lights that are on, in one request.
    const lounge = alice.locator('[data-room="lounge"]');
    const r = (await lounge.boundingBox())!;
    await alice.mouse.move(r.x + r.width * 0.7, r.y + r.height * 0.7);
    await alice.mouse.down();
    await alice.mouse.move(r.x + r.width * 0.3, r.y + r.height * 0.7, { steps: 10 });
    await expect(lounge).toContainText(/\d+%/);
    await alice.mouse.up();
    await expect.poll(() => box!.asked.filter((q) => q.op === "room.dim").length).toBe(1);
    const dim = box.asked.find((q) => q.op === "room.dim")!.args as { area: string; bri: number };
    expect(dim.area).toBe("lounge");
    expect(dim.bri).toBeGreaterThan(0);
    expect(dim.bri).toBeLessThan(70);
    expect(box.entities.filter((e) => e.area === "lounge").map((e) => e.bri ?? 0)).toEqual([dim.bri, dim.bri, 0]); // the one that was off stays off
    await expect(alice.getByRole("button", { name: "Back to Home" })).toHaveCount(0); // it was a drag, not a tap

    // ---- a scene, and Undo: the lamps go back to how they were.
    await board.getByRole("button", { name: "Film, scene" }).click();
    await expect.poll(() => did("scene.film")).toEqual(["run"]);
    box.change("light.lamp", "off");
    await alice.getByRole("button", { name: "Undo" }).first().click();
    await expect.poll(() => box!.entities.find((e) => e.id === "light.lamp")!.state).toBe("on");
    expect(did("lock.front")).toEqual(["unlock", "lock"]); // never a door

    // ---- the owner sets a PIN. A member can't, and can't see one.
    await alice.getByRole("button", { name: "Home settings" }).click();
    await sheet.getByRole("button", { name: /^PIN/ }).click();
    await sheet.getByRole("button", { name: "Set a PIN" }).click();
    for (const step of ["Choose a PIN, 4 to 8 numbers", "Type it once more"]) {
      await expect(sheet.getByText(step)).toBeVisible();
      await alice.keyboard.type("4826");
      await alice.keyboard.press("Enter");
    }
    await expect(alice.getByText(/PIN is on|PIN is set/i).first()).toBeVisible({ timeout: 15_000 });
    await alice.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    expect((await call(bob, bAuth, "PUT", `/home/${homeId}/pin`, { pin: "0000" })).status()).toBe(403);
    expect(await (await call(bob, bAuth, "GET", "/home")).text()).not.toContain("4826");

    // The page asks, a wrong one opens nothing, the right one does.
    await board.getByRole("button", { name: "Garage door, Closed" }).click();
    await hold(alice, sheet.getByRole("button", { name: "Hold to open" }), 1600);
    await expect(sheet.getByText("Type the home's PIN to open")).toBeVisible();
    await alice.keyboard.type("1111");
    await alice.keyboard.press("Enter");
    await expect(sheet.getByText("That isn't the PIN. 4 tries left.")).toBeVisible();
    expect(did("cover.garage")).toEqual([]);
    await alice.keyboard.type("4826");
    await alice.keyboard.press("Enter");
    await expect.poll(() => did("cover.garage")).toEqual(["open"]);
    await alice.keyboard.press("Escape");
    // Closing never asks.
    await alice.getByRole("button", { name: "Close it", exact: true }).click();
    await expect.poll(() => did("cover.garage")).toEqual(["open", "close"]);
    // A member too, and with no page in between.
    expect((await act(bob, bAuth, { entity_id: "lock.front", action: "unlock", confirm: true })).status()).toBe(428);
    expect((await act(bob, bAuth, { entity_id: "lock.front", action: "unlock", confirm: true, pin: "1111" })).status()).toBe(403);
    expect((await act(bob, bAuth, { entity_id: "scene.welcome", action: "run", confirm: true })).status()).toBe(428);
    expect((await act(bob, bAuth, { entity_id: "lock.front", action: "lock" })).ok()).toBe(true);
    expect(did("lock.front")).toEqual(["unlock", "lock", "lock"]);
    expect(did("scene.welcome")).toEqual([]);

    // ---- an automation that unlocks: only with the PIN, and then its phrase does it.
    const made = await (await call(alice, aAuth, "POST", `/home/${homeId}/automations`, { name: "Let me in" })).json();
    const graph = {
      version: 1,
      mode: "advanced",
      nodes: [
        { id: "t", type: "trigger.manual", position: { x: 0, y: 0 }, data: {} },
        { id: "a", type: "home.device", position: { x: 0, y: 130 }, data: { box: boxId, entity: "lock.front", name: "Front door", action: "unlock", value: null } },
      ],
      edges: [{ source: "t", target: "a" }],
    };
    const save = (body: object) => call(alice, aAuth, "PUT", `/home/${homeId}/automations/${made.id}`, body);
    expect((await save({ graph, phrases: ["let me in"] })).status()).toBe(428);
    expect((await save({ graph, phrases: ["let me in"], pin: "4826" })).ok()).toBe(true);
    // Run from the page: a held button, as it opens something.
    await open(bob);
    await bob.getByRole("button", { name: "Run Let me in" }).click();
    await hold(bob, bob.getByRole("button", { name: "Hold to run" }), 1600);
    await expect.poll(() => did("lock.front").at(-1)).toBe("unlock");
    await expect(bob.getByText("Okay, Let me in is done.").first()).toBeVisible({ timeout: 15_000 });
    // With the PIN off again, what it allowed is gone.
    expect((await call(alice, aAuth, "POST", `/home/${homeId}/pin/off`, { current: "4826" })).ok()).toBe(true);
    const n = did("lock.front").length;
    await call(bob, bAuth, "POST", `/home/${homeId}/automations/${made.id}/run`, { confirm: true });
    await bob.waitForTimeout(800);
    expect(did("lock.front").length).toBe(n);
  } finally {
    box?.down();
    if (homeId) await call(alice, aAuth, "DELETE", `/home/${homeId}`);
    if (boxId) await call(dana, dAuth, "DELETE", `/admin/home/boxes/${boxId}`);
    await call(dana, dAuth, "PATCH", "/admin/home/settings", { enabled: !!before.enabled });
  }
});
