// Home automations, in the real pages against a pretend Home
// Assistant (lib/fakeHA.ts).
// The home's owner makes "Movie time" in the flow editor on the Home page
// (a room's lights off, pause the speaker), gives it a phrase and runs it;
// a lock may be locked by it. A member sees it and runs it and can't
// change it. Typed in a chat, the model's home_automation call runs it;
// said out loud (a stack with `--with voice`), the exact phrase runs it and
// the model is never asked. And the old Automations page is now "AI tasks".
// When the devices it used are gone, it says so, doesn't run, and works
// again once it's pointed at what's there now.
import { chromium, type Browser, type Page } from "@playwright/test";

import { expect, ready, stamp, test } from "../fixtures";
import { area, device, entry, FakeHA, lamp, speaker, state, TOKEN } from "../lib/fakeHA";
import { bearer, call, HomeTest, shot } from "../lib/home";
import { lastModelRequest, readRun, storageStateFile } from "../lib/stack";
import { clip, fakeMic, say } from "../lib/talkSpeech";

test.describe.configure({ mode: "serial" });

const shots = process.env.E2E_SHOTS_DIR;
const composer = (page: Page) => page.getByPlaceholder(/^Message Promptly/);
const lastReply = (page: Page) => page.locator(".promptly-message:not(.flex-row-reverse)").last();
/** The automations' card on the Home page. */
const tile = (page: Page) => page.getByTestId("home-board").locator('[data-tile="automations"]');
const panel = (page: Page) => page.getByRole("complementary", { name: "Talk to Promptly" }).or(page.getByRole("dialog", { name: "Talk to Promptly" }));

async function ask(page: Page, text: string): Promise<void> {
  await page.route("**/api/chat/conversations/*/messages", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    await route.continue({ postData: JSON.stringify({ ...body, tools_enabled: true }) });
  });
  await page.goto("/chat");
  await ready(page);
  await page.locator('button[aria-haspopup="listbox"]').first().click();
  await page.getByRole("option", { name: /E2E Mock Tools/ }).click();
  await composer(page).fill(text);
  await page.getByRole("button", { name: "Send message" }).click();
}

async function talker(wav: string, viewport: { width: number; height: number }): Promise<{ browser: Browser; page: Page }> {
  const browser = await chromium.launch({ args: fakeMic(wav) });
  const context = await browser.newContext({ storageState: storageStateFile("alice"), viewport, permissions: ["microphone"] });
  await context.route("**/version.json*", (r) => r.abort());
  return { browser, page: await context.newPage() };
}

test("a home automation: made in the flow editor, run by its button, its phrase and the assistant", async ({ alice, bob, dana }) => {
  test.setTimeout(360_000);
  const t = await HomeTest.start(alice, dana);
  const bAuth = await bearer(bob);
  const ha = new FakeHA({
    areas: [area("lounge", "Lounge"), area("kitchen", "Kitchen"), area("hall", "Hall")],
    devices: [device("d1", "lounge"), device("d2", "lounge"), device("d4", "kitchen"), device("d5", "hall")],
    registry: [entry("light.lamp", "d1"), entry("light.lounge_ceiling", "d2"), entry("media_player.kitchen", "d4"), entry("lock.front", "d5")],
    states: [lamp("light.lamp", "Floor lamp", true), lamp("light.lounge_ceiling", "Lounge ceiling", true), speaker("media_player.kitchen", "Kitchen speaker", "playing", { media_title: "A song", media_artist: "A band" }), state("lock.front", "locked", "Front door")],
  });
  try {
    await t.connect(ha);
    const { aAuth, dAuth, homeId } = t;
    const RUN = 2; // the room's two lamps off (in one go), and the speaker paused
    expect((await t.api("POST", `/home/${homeId}/members`, { username: readRun().users.bob.username })).ok()).toBe(true);

    // ---- the owner makes it, on the Home page.
    await alice.setViewportSize({ width: 1440, height: 900 });
    await alice.goto("/home");
    await ready(alice);
    await tile(alice).getByRole("button", { name: "Make one" }).click();
    const section = alice.getByRole("dialog");
    await expect(section).toBeVisible();
    if (shots) await alice.screenshot({ path: `${shots}/hauto-01-home-no-automations.png` });
    await section.getByRole("button", { name: "New automation" }).click();
    await section.getByLabel("Name").fill("Movie time");
    // What to say is the name, until it's something else.
    await expect(section.getByLabel("What you'll say to run it")).toHaveValue("Movie time");
    await section.getByLabel("What you'll say to run it").fill("It's movie time");
    await section.getByRole("button", { name: "Make it" }).click();
    await expect(alice).toHaveURL(/\/home\/automations\//);
    await expect(alice.getByText("Someone asks: a phrase, or the Run button")).toBeVisible();

    // A room's lights, off.
    await alice.getByRole("button", { name: "Add a step" }).click();
    await alice.getByRole("menuitem", { name: /A room's lights/ }).click();
    const step = alice.getByRole("complementary", { name: "This step" });
    await step.getByLabel("Room").selectOption({ label: "Lounge" });
    await step.getByLabel("Turn them").selectOption("off");
    await expect(alice.getByText("Turn off the Lounge lights").first()).toBeVisible();
    // The speaker: pause. A lock can be picked, and can be locked by it; unlocking takes the home's PIN (home-doors.spec.ts).
    await alice.getByRole("button", { name: "Add a step" }).click();
    await alice.getByRole("menuitem", { name: /^A device/ }).click();
    await expect(step.getByLabel("Device").locator("option", { hasText: "Front door" })).toHaveCount(1);
    await step.getByLabel("Device").selectOption({ label: "Kitchen speaker" });
    await step.getByLabel("Do this").selectOption({ label: "Pause" });
    await expect(alice.getByText("Pause Kitchen speaker").first()).toBeVisible();
    // What to say.
    const about = alice.getByRole("complementary", { name: "About this automation" });
    await expect(about.getByRole("list", { name: "Phrases" })).toContainText("It's movie time");
    await about.getByPlaceholder("Another way to say it").fill("movie time");
    await about.getByRole("button", { name: "Add" }).click();
    await alice.getByRole("button", { name: "Save", exact: true }).click();
    await expect(alice.getByRole("button", { name: "Saved", exact: true })).toBeVisible();
    if (shots) await alice.screenshot({ path: `${shots}/hauto-02-editor-movie-time.png` });
    if (shots) await about.screenshot({ path: `${shots}/hauto-03-phrases.png` });

    // Run it from the editor: Home Assistant is asked for both, in order.
    await alice.getByRole("button", { name: "Run it now" }).click();
    await expect(alice.getByText("Okay, Movie time is done.").first()).toBeVisible({ timeout: 20_000 });
    expect(ha.did).toEqual(["light.turn_off light.lamp light.lounge_ceiling", "media_player.media_pause media_player.kitchen"]);
    await expect(about.getByText("Lounge lights: turned off")).toBeVisible();
    await expect(about.getByText("Kitchen speaker: paused")).toBeVisible();
    if (shots) await alice.screenshot({ path: `${shots}/hauto-04-editor-after-run.png` });

    // A phrase another automation already has is refused, in words.
    const other = await (await call(alice, aAuth, "POST", `/home/${homeId}/automations`, { name: "Movie time two" })).json();
    const clash = await call(alice, aAuth, "PUT", `/home/${homeId}/automations/${other.id}`, { phrases: ["Hey Promptly, movie time!"] });
    expect(clash.status()).toBe(422);
    expect((await clash.json()).detail).toContain("already what runs “Movie time”");
    await call(alice, aAuth, "DELETE", `/home/${homeId}/automations/${other.id}`);

    // ---- a fuller one, with a time, a check and a wait (made through the API; looked at in the editor).
    const boxId = t.boxId;
    const morning = await (await call(alice, aAuth, "POST", `/home/${homeId}/automations`, { name: "Morning routine" })).json();
    const at = (x: number, y: number) => ({ x, y });
    const saved = await call(alice, aAuth, "PUT", `/home/${homeId}/automations/${morning.id}`, {
      phrases: ["It's morning time", "Good morning"],
      graph: {
        version: 1,
        mode: "advanced",
        nodes: [
          { id: "trigger", type: "trigger.schedule", position: at(0, 0), data: { frequency: "weekly", hour: 6, minute: 30, weekdays: [0, 1, 2, 3, 4], weekday: 0, timezone: "Australia/Brisbane" } },
          { id: "lights", type: "home.lights", position: at(0, 130), data: { box: boxId, area: "lounge", on: true } },
          { id: "playing", type: "control.home_state", position: at(0, 260), data: { box: boxId, entity: "media_player.kitchen", state: "on" } },
          { id: "music", type: "home.music", position: at(150, 390), data: { box: boxId, entity: "media_player.kitchen", query: "jazz", volume: 25 } },
          { id: "wait", type: "flow.delay", position: at(150, 520), data: { seconds: 600 } },
          { id: "lamp", type: "home.device", position: at(150, 650), data: { box: boxId, entity: "light.lamp", action: "set", value: { bri: 40, k: 2700 } } },
        ],
        edges: [
          { source: "trigger", target: "lights" },
          { source: "lights", target: "playing" },
          { source: "playing", target: "music", source_handle: "false" },
          { source: "music", target: "wait" },
          { source: "wait", target: "lamp" },
        ],
      },
    });
    expect(saved.ok(), await saved.text()).toBe(true);
    expect((await saved.json()).trigger).toEqual({ kind: "schedule", words: "Weekdays at 6:30 am" });
    await alice.goto(`/home/automations/${homeId}/${morning.id}`);
    await ready(alice);
    await expect(alice.getByText("It's 6:30 am, weekdays")).toBeVisible();
    await expect(alice.getByText("Play some jazz on Kitchen speaker")).toBeVisible();
    await alice.getByText("Play some jazz on Kitchen speaker").click();
    await expect(alice.getByRole("complementary", { name: "This step" }).getByLabel("What kind")).toHaveValue("jazz");
    // The flow makes room for the step's panel.
    await alice.waitForTimeout(700);
    await expect(alice.getByText("Set Floor lamp to 40%, warm white").first()).toBeInViewport({ ratio: 0.99 });
    if (shots) await alice.screenshot({ path: `${shots}/hauto-09-editor-morning-routine.png` });

    // ---- on the Home page: the list, and its Run button.
    await alice.goto("/home");
    await ready(alice);
    const row = tile(alice).locator(".hm-line").filter({ hasText: "Movie time" });
    await expect(row).toContainText("Say “It's movie time”");
    if (shots) await alice.screenshot({ path: `${shots}/hauto-05-home-list.png` });
    const n = ha.did.length;
    await row.getByRole("button", { name: "Run Movie time" }).click();
    await expect.poll(() => ha.did.length).toBe(n + RUN);

    // ---- a member: sees it, runs it, can't change it.
    await bob.setViewportSize({ width: 1440, height: 900 });
    await bob.goto("/home");
    await ready(bob);
    const theirs = tile(bob);
    await expect(theirs.locator(".hm-line").filter({ hasText: "Movie time" })).toBeVisible();
    await theirs.getByRole("button", { name: /^Automations.*Open$/ }).click({ position: { x: 24, y: 14 } });
    await expect(bob.getByRole("dialog").getByRole("button", { name: "New automation" })).toHaveCount(0);
    await expect(bob.getByRole("dialog").getByRole("button", { name: "Change Movie time" })).toHaveCount(0);
    await bob.keyboard.press("Escape");
    await expect(bob.getByRole("dialog")).toHaveCount(0);
    await theirs.getByRole("button", { name: "Run Movie time" }).click();
    await expect.poll(() => ha.did.length).toBe(n + 2 * RUN);
    const autos = (await (await call(bob, bAuth, "GET", `/home/${homeId}/automations`)).json()).automations as { id: string; name: string }[];
    expect((await call(bob, bAuth, "PUT", `/home/${homeId}/automations/${autos[0].id}`, { name: "Bob's now" })).status()).toBe(403);
    expect((await call(bob, bAuth, "DELETE", `/home/${homeId}/automations/${autos[0].id}`)).status()).toBe(403);
    // The admin isn't in the home: nothing.
    expect((await call(dana, dAuth, "GET", `/home/${homeId}/automations`)).status()).toBe(404);

    // ---- typed in a chat: the model calls home_automation.
    const typedBefore = ha.did.length;
    await ask(alice, "movie time");
    await expect(lastReply(alice)).toContainText("Tool said: Done: Okay, Movie time is done.", { timeout: 30_000 });
    expect(ha.did.length).toBe(typedBefore + RUN);
    await expect(alice.getByText(/ran 1 home automation/i).first()).toBeVisible();
    await expect(alice.getByRole("button", { name: "Send message" })).toBeVisible();
    if (shots) await alice.screenshot({ path: `${shots}/hauto-06-chat-run.png` });

    // ---- another Home Assistant takes this one's place: the automation is kept, says what's gone, and doesn't run.
    expect((await t.api("DELETE", `/home/${homeId}/boxes/${boxId}`)).ok()).toBe(true);
    const again = await t.api("POST", "/home/connect", { address: `http://host.docker.internal:${ha.port}`, token: TOKEN, home_id: homeId });
    expect(again.ok(), await again.text()).toBe(true);
    await alice.goto("/home");
    await ready(alice);
    const kept = tile(alice).locator(".hm-line").filter({ hasText: "Movie time" });
    await expect(kept).toContainText("Lounge and Kitchen speaker aren't in this home any more", { timeout: 30_000 });
    await expect(kept.getByRole("button", { name: "Run Movie time" })).toBeDisabled();
    await shot(alice, "30-automation-missing");
    await alice.goto(`/home/automations/${homeId}/${autos.find((a) => a.name === "Movie time")!.id}`);
    await ready(alice);
    await expect(alice.getByText("Not in this home any more")).toHaveCount(2);
    await alice.getByText("Turn off the Lounge lights").first().click();
    await expect(step).toContainText("Lounge isn't in this home any more. Pick another.");
    await alice.waitForTimeout(500);
    await shot(alice, "31-step-missing");
    await step.getByLabel("Room").selectOption({ label: "Lounge" });
    await alice.getByText("Pause Kitchen speaker").first().click();
    await step.getByLabel("Device").selectOption({ label: "Kitchen speaker" });
    await expect(alice.getByText("Not in this home any more")).toHaveCount(0);
    await expect(alice.getByText("Pause Kitchen speaker").first()).toBeVisible(); // it still does the same thing
    await alice.getByRole("button", { name: "Save", exact: true }).click();
    await expect(alice.getByRole("button", { name: "Saved", exact: true })).toBeVisible();
    const repaired = ha.did.length;
    await alice.getByRole("button", { name: "Run it now" }).click();
    await expect.poll(() => ha.did.length).toBe(repaired + RUN);

    // ---- the AI tasks page: one simple form, with places to start.
    await bob.goto("/tasks");
    await ready(bob);
    await expect(bob.getByRole("tab", { name: "AI tasks" })).toHaveAttribute("aria-selected", "true");
    await expect(bob.getByRole("heading", { name: "No AI tasks yet" })).toBeVisible();
    await expect(bob.getByRole("button", { name: /Morning news/ })).toBeVisible();
    if (shots) await bob.screenshot({ path: `${shots}/hauto-08-ai-tasks.png` });

    // ---- said out loud (needs the stack's own speech): no model.
    const voice = await call(alice, aAuth, "GET", "/talk/config");
    test.skip(!voice.ok() || !(await voice.json()).enabled, "this stack has no live speech (bring it up --with voice)");
    const modelBefore = JSON.stringify(lastModelRequest());
    const spokenBefore = ha.did.length;
    const wav = clip("home-movie-time", [2.0, await say(alice.request, aAuth, "It's movie time."), 8]);
    const first = await talker(wav, { width: 390, height: 844 });
    try {
      await first.page.goto("/chat?new=1"); // on a phone /chat is the list
      await expect(first.page.getByText("Loading Promptly...")).toHaveCount(0, { timeout: 20_000 });
      await first.page.getByRole("button", { name: "Talk to Promptly" }).first().click();
      await expect(panel(first.page)).toBeVisible();
      await expect(panel(first.page).locator('[data-caption="you"]').first()).toContainText(/movie time/i, { timeout: 40_000 });
      await expect(panel(first.page).locator('[data-caption="reply"]').first()).toContainText("Okay, Movie time is done.", { timeout: 30_000 });
      await expect.poll(() => ha.did.length).toBe(spokenBefore + RUN);
      expect(JSON.stringify(lastModelRequest())).toBe(modelBefore);
      if (shots) await first.page.screenshot({ path: `${shots}/hauto-07-talk-phrase.png` });
      await panel(first.page).getByRole("button", { name: /^End$/ }).click();
    } finally {
      await first.browser.close();
    }
  } finally {
    await t.end(ha);
  }
});
