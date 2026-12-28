// Music by name, in the real pages against a pretend Home Assistant
// (lib/fakeHA.ts) that has the Music Assistant integration, or hasn't yet.
// Without it, pause and volume work and the assistant says in a sentence what
// playing by name needs. With it, "play Miles Davis in the lounge" is one
// search and one play, on Music Assistant's own player for that speaker,
// though the page shows the speaker once. Two albums with the name asked for
// is a question back, and nothing plays until the person says which. A kind
// of music ("play some jazz") or a bare "play music" is never a question:
// something fitting starts, and the reply says what.
import { chromium, type Browser, type Page } from "@playwright/test";

import { expect, ready, test } from "../fixtures";
import { area, device, entry, FakeHA, lamp, speaker, state } from "../lib/fakeHA";
import { call, HomeTest, shot } from "../lib/home";
import { storageStateFile } from "../lib/stack";
import { clip, fakeMic, say } from "../lib/talkSpeech";

test.describe.configure({ mode: "serial" });

const composer = (page: Page) => page.getByPlaceholder(/^Message Promptly/);
const lastReply = (page: Page) => page.locator(".promptly-message:not(.flex-row-reverse)").last();
const panel = (page: Page) => page.getByRole("complementary", { name: "Talk to Promptly" }).or(page.getByRole("dialog", { name: "Talk to Promptly" }));

/** A browser whose microphone is a recording. */
async function talker(wav: string): Promise<{ browser: Browser; page: Page }> {
  const browser = await chromium.launch({ args: fakeMic(wav) });
  const context = await browser.newContext({ storageState: storageStateFile("alice"), viewport: { width: 1280, height: 800 }, permissions: ["microphone"] });
  await context.route("**/version.json*", (r) => r.abort());
  return { browser, page: await context.newPage() };
}

async function ask(page: Page, text: string, fresh = true): Promise<void> {
  if (fresh) {
    await page.route("**/api/chat/conversations/*/messages", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      const body = route.request().postDataJSON() as Record<string, unknown>;
      await route.continue({ postData: JSON.stringify({ ...body, tools_enabled: true }) });
    });
    await page.goto("/chat");
    await ready(page);
    await page.locator('button[aria-haspopup="listbox"]').first().click();
    await page.getByRole("option", { name: /E2E Mock Tools/ }).click();
  }
  await composer(page).fill(text);
  await page.getByRole("button", { name: "Send message" }).click();
}

const album = (id: number, name: string, artist: string) => ({ media_type: "album", uri: `tidal://album/${id}`, name, version: "", image: null, artists: [{ media_type: "artist", uri: `tidal://artist/${id}9`, name: artist, version: "", image: null }] });
const plain = (kind: string, id: string, name: string) => ({ media_type: kind, uri: `tidal://${kind}/${id}`, name, version: "", image: null });

test("music by name goes through Home Assistant's own Music Assistant, and plays only what was plainly asked for", async ({ alice, dana }) => {
  test.setTimeout(240_000);
  const t = await HomeTest.start(alice, dana);
  const aAuth = t.aAuth;
  const wiim = "media_player.lounge";
  const ha = new FakeHA({
    areas: [area("lounge", "Lounge"), area("kitchen", "Kitchen")],
    devices: [device("d1", "lounge"), device("d2", "lounge", { model: "WiiM Pro" }), device("d3", "kitchen")],
    registry: [entry("light.lamp", "d1"), entry(wiim, "d2", "wiim"), entry("media_player.tv", "d3", "webostv")],
    states: [lamp("light.lamp", "Floor lamp", true), speaker(wiim, "Lounge speaker", "playing", { media_title: "The radio" }), state("media_player.tv", "idle", "Kitchen TV", { device_class: "tv", supported_features: 1 | 16384 })],
  });
  ha.finds = {
    "miles davis": { artists: [plain("artist", "100", "Miles Davis")], albums: [album(200, "Kind of Blue", "Miles Davis")], playlists: [plain("playlist", "abc-1", "Miles Davis Essentials")] },
    blue: { albums: [album(300, "Blue", "Joni Mitchell"), album(301, "Blue", "Weezer")] },
    // A band and an album are called "Jazz" too: a kind of music takes the playlist named for it.
    jazz: { artists: [plain("artist", "78", "Jazz")], albums: [album(77, "Jazz", "Queen")], playlists: [plain("playlist", "jz-1", "Jazz Essentials")] },
  };
  ha.recent = [{ ...plain("track", "9", "So What"), artists: [{ media_type: "artist", uri: "tidal://artist/100", name: "Miles Davis" }] }];
  const plays = () => ha.calls("music_assistant.play_media").map((m) => ({ on: m.target?.entity_id, uri: m.service_data?.media_id, mix: m.service_data?.radio_mode === true, shuffle: m.service_data?.shuffle === true }));
  const MASS = "media_player.lounge_2";
  try {
    await t.connect(ha);

    // ---- without Music Assistant: a sentence that says what's needed, and nothing plays. Pausing works.
    await ask(alice, "play miles davis in the lounge");
    await expect(lastReply(alice)).toContainText("Music Assistant", { timeout: 30_000 });
    await expect(alice.getByRole("button", { name: "Send message" })).toBeVisible();
    await shot(alice, "40-music-not-there");
    expect(ha.did).toEqual([]);
    expect((await t.api("POST", `/home/${t.homeId}/act`, { box_id: t.boxId, entity_id: wiim, action: "pause" })).ok()).toBe(true);
    expect(ha.did).toEqual([`media_player.media_pause ${wiim}`]);

    // ---- somebody adds it in Home Assistant: the speaker is still one speaker here, and plays by name.
    ha.add({ entry: entry(MASS, "d2", "music_assistant"), state: speaker(MASS, "Lounge", "idle", { mass_player_type: "player" }) });
    await expect.poll(async () => JSON.stringify(await (await t.api("GET", "/home")).json()), { timeout: 20_000 }).toContain('"music"');
    expect(await (await t.api("GET", "/home")).text()).not.toContain(MASS);

    // ---- typed: one search, one play, on the speaker in the room that was said.
    await ask(alice, "play miles davis in the lounge");
    await expect(lastReply(alice)).toContainText("Tool said: Done: Playing Miles Davis on Lounge speaker.", { timeout: 30_000 });
    expect(ha.calls("music_assistant.search").map((m) => m.service_data)).toEqual([{ config_entry_id: "entry_music_assistant", name: "Miles Davis", media_type: ["artist", "album", "track", "playlist"], limit: 5 }]);
    expect(plays()).toEqual([{ on: MASS, uri: "tidal://artist/100", mix: false, shuffle: false }]);
    await expect(alice.getByText(/looked for 1 piece of music/i).first()).toBeVisible();
    await expect(alice.getByRole("button", { name: "Send message" })).toBeVisible();

    // ---- two albums are called "Blue": it asks, and nothing plays until the person says which.
    await ask(alice, "play blue in the lounge");
    await expect(lastReply(alice)).toContainText("Which one did you mean: Blue, the album by Joni Mitchell or Blue, the album by Weezer?", { timeout: 30_000 });
    expect(plays()).toHaveLength(1);
    await expect(alice.getByRole("button", { name: "Send message" })).toBeVisible();
    await ask(alice, "the joni one", false);
    await expect(lastReply(alice)).toContainText("Tool said: Done: Playing Blue by Joni Mitchell on Lounge speaker.", { timeout: 30_000 });
    expect(plays().at(-1)).toEqual({ on: MASS, uri: "tidal://album/300", mix: false, shuffle: false });
    await expect(alice.getByRole("button", { name: "Send message" })).toBeVisible();

    // ---- a kind of music just plays: no list, no question, and the reply says what started.
    await ask(alice, "play some jazz");
    await expect(lastReply(alice)).toContainText("Tool said: Done: Playing the playlist Jazz Essentials on Lounge speaker.", { timeout: 30_000 });
    expect(plays().at(-1)).toEqual({ on: MASS, uri: "tidal://playlist/jz-1", mix: false, shuffle: true });
    await expect(alice.getByRole("button", { name: "Send message" })).toBeVisible();
    // Nothing said at all: a mix grown from something of theirs.
    await ask(alice, "just play music");
    await expect(lastReply(alice)).toContainText("Tool said: Done: Playing a mix based on So What by Miles Davis on Lounge speaker.", { timeout: 30_000 });
    expect(plays().at(-1)).toEqual({ on: MASS, uri: "tidal://track/9", mix: true, shuffle: false });
    await expect(alice.getByRole("button", { name: "Send message" })).toBeVisible();

    // ---- spoken, the same: it plays and says what, with no question back (needs the stack's own speech).
    const voice = await call(alice, aAuth, "GET", "/talk/config");
    if (voice.ok() && (await voice.json()).enabled) {
      const playsBefore = plays().length;
      const wav = clip("music-some-jazz", [2.0, await say(alice.request, aAuth, "Play some jazz."), 8]);
      const phone = await talker(wav);
      try {
        await phone.page.goto("/chat");
        await expect(phone.page.getByText("Loading Promptly...")).toHaveCount(0, { timeout: 20_000 });
        // Home tools need a model that takes tools.
        await phone.page.locator('button[aria-haspopup="listbox"]').first().click();
        await phone.page.getByRole("option", { name: /E2E Mock Tools/ }).click();
        await expect(phone.page.locator('button[aria-haspopup="listbox"]').first()).toContainText(/E2E Mock Tools/);
        await phone.page.getByRole("button", { name: "Talk to Promptly" }).first().click();
        await expect(panel(phone.page)).toBeVisible();
        await expect(panel(phone.page).locator('[data-caption="you"]').first()).toContainText(/jazz/i, { timeout: 40_000 });
        await expect(panel(phone.page).locator('[data-caption="reply"]').first()).toContainText("Jazz Essentials", { timeout: 60_000 });
        await expect.poll(() => plays().length).toBe(playsBefore + 1);
        expect(plays().at(-1)).toEqual({ on: MASS, uri: "tidal://playlist/jz-1", mix: false, shuffle: true });
        await panel(phone.page).getByRole("button", { name: /^End$/ }).click();
      } finally {
        await phone.browser.close();
      }
    }

    // ---- the page shows the speaker, once.
    await alice.goto("/home");
    await ready(alice);
    await expect(alice.getByTestId("home-board").getByRole("button", { name: /Lounge speaker.*Open$/ })).toHaveCount(1, { timeout: 20_000 });
    await shot(alice, "41-music-playing");
    expect(ha.refused).toEqual([]);
  } finally {
    await t.end(ha);
  }
});
