// The home, through the assistant, in the real pages against a pretend
// Home Assistant (lib/fakeHA.ts). Typed in a chat: the model's home_control call
// reaches it and shows as a tool card; it won't touch a lock. Spoken (Talk, a stack
// with `--with voice`): a plain "turn off the kitchen lights" is done from
// the home's own names and never reaches the model; "make the lounge cosy"
// does, and gets the home tools.
import { chromium, type Browser, type Page } from "@playwright/test";

import { expect, ready, stamp, test } from "../fixtures";
import { area, device, entry, FakeHA, lamp, speaker, state } from "../lib/fakeHA";
import { call, HomeTest } from "../lib/home";
import { lastModelRequest, storageStateFile } from "../lib/stack";
import { clip, fakeMic, say } from "../lib/talkSpeech";

test.describe.configure({ mode: "serial" });

const shots = process.env.E2E_SHOTS_DIR;
const composer = (page: Page) => page.getByPlaceholder(/^Message Promptly/);
const lastReply = (page: Page) => page.locator(".promptly-message:not(.flex-row-reverse)").last();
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

async function startTalk(page: Page): Promise<void> {
  // Straight to a new chat: on a phone /chat is the list of chats.
  await page.goto("/chat?new=1");
  await expect(page.getByText("Loading Promptly...")).toHaveCount(0, { timeout: 20_000 });
  await page.getByRole("button", { name: "Talk to Promptly" }).first().click();
  await expect(panel(page)).toBeVisible();
}

test("the assistant switches your home: typed, and spoken without the model for a plain command", async ({ alice, bob, dana }) => {
  test.setTimeout(300_000);
  const t = await HomeTest.start(alice, dana);
  const ha = new FakeHA({
    areas: [area("lounge", "Lounge"), area("kitchen", "Kitchen"), area("hall", "Hall")],
    devices: [device("d1", "lounge"), device("d2", "lounge"), device("d3", "kitchen"), device("d4", "kitchen"), device("d5", "hall")],
    registry: [entry("light.lamp", "d1"), entry("light.lounge_ceiling", "d2"), entry("light.bench", "d3"), entry("media_player.kitchen", "d4"), entry("lock.front", "d5")],
    states: [lamp("light.lamp", "Floor lamp", true), lamp("light.lounge_ceiling", "Lounge ceiling", true), lamp("light.bench", "Bench", true), speaker("media_player.kitchen", "Kitchen speaker", "playing", { media_title: "A song", media_artist: "A band" }), state("lock.front", "locked", "Front door")],
  });
  try {
    await t.connect(ha);
    const aAuth = t.aAuth;

    // ---- typed: the model calls home_control, Home Assistant is asked, the card says what changed.
    await ask(alice, "make the lounge cosy");
    await expect(lastReply(alice)).toContainText("Tool said: Done: Lounge lights at 20% and warm white.", { timeout: 30_000 });
    expect(ha.calls("light.turn_on").map((m) => [m.target?.entity_id, m.service_data?.brightness_pct, m.service_data?.color_temp_kelvin].flat().join(" ")).sort()).toEqual(["light.lamp 20 2700", "light.lounge_ceiling 20 2700"]);
    await expect(alice.getByText(/changed 1 thing at home/i).first()).toBeVisible();
    await expect(alice.getByRole("button", { name: "Send message" })).toBeVisible();
    if (shots) await alice.screenshot({ path: `${shots}/home3-01-chat-cosy.png` });

    // It won't touch a lock: nothing is asked of Home Assistant, and it says where to go.
    const doneBefore = ha.did.length;
    await ask(alice, "unlock the front door");
    await expect(lastReply(alice)).toContainText("I don't open, unlock or disarm things", { timeout: 30_000 });
    await expect(alice.getByRole("button", { name: "Send message" })).toBeVisible();
    expect(ha.did.length).toBe(doneBefore);
    if (shots) await alice.screenshot({ path: `${shots}/home3-02-chat-lock-refused.png` });

    // Someone outside the home is never offered the tools.
    await ask(bob, "make the lounge cosy");
    await expect(lastReply(bob)).toContainText(/Echo #?\d+/, { timeout: 30_000 });
    expect(ha.did.length).toBe(doneBefore);

    // ---- spoken (needs the stack's own speech).
    const voice = await call(alice, aAuth, "GET", "/talk/config");
    test.skip(!voice.ok() || !(await voice.json()).enabled, "this stack has no live speech (bring it up --with voice)");

    const modelBefore = JSON.stringify(lastModelRequest());
    const wav = clip("home-kitchen-off", [2.0, await say(alice.request, aAuth, "Turn off the kitchen lights."), 8]);
    const first = await talker(wav, { width: 390, height: 844 });
    try {
      await startTalk(first.page);
      await expect(panel(first.page).locator('[data-caption="you"]').first()).toContainText(/kitchen lights/i, { timeout: 40_000 });
      await expect(panel(first.page).locator('[data-caption="reply"]').first()).toContainText("Kitchen lights off.", { timeout: 30_000 });
      await expect.poll(() => ha.on("light.bench")).toEqual(["turn_off"]);
      // The model was never asked about it.
      expect(JSON.stringify(lastModelRequest())).toBe(modelBefore);
      await expect(panel(first.page)).toHaveAttribute("data-talk-state", "listening", { timeout: 30_000 });
      if (shots) await first.page.screenshot({ path: `${shots}/home3-03-phone-kitchen-lights-off.png` });
      await panel(first.page).getByRole("button", { name: /^End$/ }).click();
      await expect(panel(first.page)).toHaveCount(0);
      if (shots) await first.page.screenshot({ path: `${shots}/home3-04-phone-chat-after.png` });
    } finally {
      await first.browser.close();
    }

    const wav2 = clip("home-pause", [2.0, await say(alice.request, aAuth, "Pause the music."), 8]);
    const second = await talker(wav2, { width: 390, height: 844 });
    try {
      await startTalk(second.page);
      await expect(panel(second.page).locator('[data-caption="reply"]').first()).toContainText("Paused on Kitchen speaker.", { timeout: 60_000 });
      await expect.poll(() => ha.did.at(-1)).toBe("media_player.media_pause media_player.kitchen");
      if (shots) await second.page.screenshot({ path: `${shots}/home3-05-phone-paused.png` });
      await panel(second.page).getByRole("button", { name: /^End$/ }).click();
    } finally {
      await second.browser.close();
    }
  } finally {
    await t.end(ha);
  }
});
