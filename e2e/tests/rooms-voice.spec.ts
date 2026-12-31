// Voice rooms in a group: a small group has no column until somebody makes
// one, then two people go in and out of it, hear that the other talks, mute,
// share nothing they didn't mean to; it's never a chat; who looks after the
// group renames, moves, removes and brings it back; a call and a voice room
// take turns; the same on a phone. Pictures land in .stacks/voice-rooms/
// (gitignored). Needs the calls service (scripts/stack.sh up <name> --with
// calls); skipped without it.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { chromium, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";

import { expect, run, stamp, test } from "../fixtures";
import { seriousFindings } from "../lib/axe";
import { writeSpeechWav } from "../lib/speech";
import { BACKEND, BASE_URL, E2E_ROOT, storageStateFile } from "../lib/stack";

const speech = writeSpeechWav(path.join(os.tmpdir(), "promptly-e2e-calls-speech.wav"), 30);
const ARGS = ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${speech}`, "--autoplay-policy=no-user-gesture-required", "--auto-select-desktop-capture-source=Entire screen"];
test.describe.configure({ mode: "serial" });

const SHOTS = process.env.VOICE_SHOTS ?? path.join(E2E_ROOT, "..", ".stacks", "voice-rooms");
fs.mkdirSync(SHOTS, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });

// Everybody has a browser of their own: the pretend microphone can only be
// open in one at a time.
const browsers: Browser[] = [];
async function person(who: "alice" | "bob" | "dana", opts: BrowserContextOptions = {}): Promise<Page> {
  const b = await chromium.launch({ channel: "chrome", args: ARGS });
  browsers.push(b);
  const ctx = await b.newContext({ storageState: storageStateFile(who), baseURL: BASE_URL, viewport: { width: 1366, height: 860 }, serviceWorkers: "block", ...opts });
  await ctx.route("**/version.json*", (r) => r.abort());
  const page = await ctx.newPage();
  return page;
}
const PHONE: BrowserContextOptions = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
test.afterEach(async () => {
  for (const b of browsers.splice(0)) await b.close().catch(() => undefined);
});

function calls(): boolean {
  try {
    const out = execFileSync("docker", ["exec", BACKEND, "python", "-c", "import socket; socket.getaddrinfo('livekit', 7880); print('yes')"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return out.includes("yes");
  } catch {
    return false;
  }
}

const title = `Climbing crew ${stamp}`;
let auth = "";
let main = "";
let space = "";

const nav = (page: Page) => page.getByRole("navigation", { name: `In ${title}` });
const place = (page: Page, name: string) => nav(page).getByRole("button", { name: new RegExp(`^${name}`) });
const inside = (page: Page, name: string) => nav(page).getByRole("list", { name: `In ${name}` });
const stage = (page: Page) => page.getByTestId("voice-stage");
const tile = (page: Page, name: string) => stage(page).getByTestId("voice-tile").filter({ hasText: name });

/** (What was said has checks of its own.) */
async function serious(page: Page, what: string): Promise<string[]> {
  // Half faded in, words have less contrast than they end up with.
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => null))));
  const { violations } = await new AxeBuilder({ page }).exclude('[role="log"]').withTags(["wcag2a", "wcag2aa"]).analyze();
  return seriousFindings(page, what, violations);
}

async function bearer(page: Page): Promise<string> {
  const seen = page.waitForRequest((r) => !!r.headers()["authorization"] && r.url().includes("/api/"));
  await page.goto("/rooms/");
  return (await seen).headers()["authorization"];
}
async function api<T>(page: Page, method: "get" | "post" | "delete" | "patch", url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](`/api${url}`, { headers: { Authorization: auth }, data });
  expect(res.ok(), `${method} ${url}: ${res.status()}`).toBeTruthy();
  return (res.status() === 204 ? null : await res.json()) as T;
}

test.beforeAll(() => {
  test.skip(!calls(), "the calls service isn't in this stack");
  execFileSync("docker", ["exec", "-i", BACKEND, "python", "-"], {
    input: `
import asyncio
import app.db_models  # noqa: F401
from app.database import SessionLocal
from app.app_settings.models import AppSettings, SINGLETON_APP_SETTINGS_ID
async def main():
    async with SessionLocal() as db:
        row = await db.get(AppSettings, SINGLETON_APP_SETTINGS_ID)
        row.calls_enabled = True
        row.calls_group_ids = None
        await db.commit()
asyncio.run(main())
`,
    encoding: "utf8",
  });
});

test("a small group stays as it was; its first voice room is made behind its name", async () => {
  test.setTimeout(120_000);
  const alice = await person("alice");
  auth = await bearer(alice);
  const ids: Record<string, string> = {};
  for (const who of ["bob", "dana"] as const) {
    const found = await api<{ id: string; username: string }[]>(alice, "get", `/rooms/people?q=${encodeURIComponent(run.users[who].username)}`);
    ids[who] = found.find((u) => u.username === run.users[who].username)!.id;
  }
  const made = await api<{ id: string; main_room_id: string }>(alice, "post", "/rooms/spaces", { name: title, user_ids: [ids.bob, ids.dana], again: true });
  space = made.id;
  main = made.main_room_id;

  await alice.goto(`/rooms/r/${main}`);
  await expect(alice.getByRole("button", { name: `About ${title}` })).toBeVisible({ timeout: 20_000 });
  await expect(nav(alice)).toHaveCount(0);
  await alice.getByRole("button", { name: `About ${title}` }).click();
  await alice.getByRole("button", { name: /^Make a voice room/ }).click();
  const d = alice.getByRole("dialog", { name: "New voice room" });
  await d.getByRole("textbox").fill("Lounge");
  await d.getByRole("button", { name: "Make it" }).click();
  await expect(place(alice, "Lounge")).toHaveAttribute("aria-current", "page", { timeout: 15_000 });
  await expect(alice.getByText("Nobody is here yet")).toBeVisible();
  // It's nowhere among the chats.
  await expect(alice.locator('a[data-chat="Lounge"]')).toHaveCount(0);

  // One from the column, and a topic.
  await nav(alice).getByRole("button", { name: "New voice room" }).click();
  await alice.getByRole("dialog", { name: "New voice room" }).getByRole("textbox").fill("Games");
  await alice.keyboard.press("Enter");
  await expect(place(alice, "Games")).toBeVisible({ timeout: 15_000 });
  await nav(alice).getByRole("button", { name: "New topic" }).click();
  await alice.getByRole("dialog", { name: "New topic" }).getByRole("textbox").fill("Trips");
  await alice.keyboard.press("Enter");
  await expect(place(alice, "Trips")).toHaveAttribute("aria-current", "page", { timeout: 15_000 });
  for (const words of ["Weather looks good for Saturday", "I can bring the long rope"]) await api(alice, "post", `/rooms/rooms/${main}/messages`, { body: words });
});

test("two people in it: who is there, who talks, mute, leave", async () => {
  test.setTimeout(180_000);
  const [alice, bob] = [await person("alice"), await person("bob")];
  for (const p of [alice, bob]) await p.goto(`/rooms/r/${main}`);
  await expect(place(alice, "Lounge")).toBeVisible({ timeout: 20_000 });
  // Bob doesn't look after the group: nothing to add, and no menu.
  await expect(nav(bob).getByRole("button", { name: "New voice room" })).toHaveCount(0);

  // One click, and she's in.
  await place(alice, "Lounge").click();
  await expect(stage(alice)).toBeVisible({ timeout: 30_000 });
  await expect(tile(alice, "You")).toBeVisible();
  // Bob sees it in his list and beside his chat.
  await expect(inside(bob, "Lounge").getByRole("button", { name: new RegExp(run.users.alice.username) })).toBeVisible({ timeout: 15_000 });
  await expect(bob.getByRole("link", { name: new RegExp(title) })).toContainText("1 in Lounge");

  await place(bob, "Lounge").click();
  await expect(tile(bob, "You")).toBeVisible({ timeout: 30_000 });
  await expect(tile(alice, run.users.bob.username)).toBeVisible({ timeout: 15_000 });
  // The pretend microphone speaks: a green edge, and the words for it.
  await expect(tile(alice, run.users.bob.username)).toHaveAttribute("data-speaking", "true", { timeout: 30_000 });

  // Muted: both see it.
  await stage(bob).getByRole("button", { name: "Mute", exact: true }).click();
  await expect(stage(bob).getByRole("button", { name: "Unmute" })).toHaveAttribute("aria-pressed", "true");
  await expect(tile(alice, run.users.bob.username).getByRole("img", { name: "Muted" })).toBeVisible({ timeout: 15_000 });
  await shot(alice, "room-desktop");

  // Reading the chat, she's still in it: the card has the buttons.
  await place(alice, "Chat").click();
  const card = alice.getByRole("region", { name: "Your voice room" });
  await expect(card).toContainText("You're in Lounge");
  await expect(card.getByRole("button", { name: "Share the screen" })).toBeVisible();
  await expect(inside(alice, "Lounge").getByRole("button")).toHaveCount(2);
  await shot(alice, "desktop");
  // Read again from the start, she's still in it.
  await alice.reload();
  await expect(card.getByText("You're in Lounge")).toBeVisible({ timeout: 30_000 });

  await card.getByRole("button", { name: "Leave" }).click();
  await expect(card).toHaveCount(0);
  await expect(inside(bob, "Lounge").getByRole("button")).toHaveCount(1, { timeout: 15_000 });
  await stage(bob).getByRole("button", { name: "Leave" }).click();
  await expect(bob.getByText("Nobody is here yet")).toBeVisible();
});

test("a camera, and a screen to watch", async () => {
  test.setTimeout(180_000);
  const [alice, bob] = [await person("alice"), await person("bob")];
  await alice.goto(`/rooms/r/${main}`);
  await place(alice, "Games").click();
  await expect(stage(alice)).toBeVisible({ timeout: 30_000 });
  await bob.goto(`/rooms/r/${main}`);
  await place(bob, "Games").click();
  await expect(tile(bob, "You")).toBeVisible({ timeout: 30_000 });

  await stage(alice).getByRole("button", { name: "Share the screen" }).click();
  await alice.getByTestId("go-live-start").click();
  await expect(stage(alice).getByText("You're sharing your screen")).toBeVisible({ timeout: 30_000 });
  await expect(inside(bob, "Games").getByRole("img", { name: "Sharing their screen" })).toBeVisible({ timeout: 15_000 });
  await stage(bob).getByRole("button", { name: `Watch ${run.users.alice.username}'s screen` }).click();
  await expect(bob.getByTestId("voice-focus").locator("video")).toBeVisible({ timeout: 30_000 });
  await shot(bob, "watching");
  await bob.getByRole("button", { name: "Stop watching" }).click();
  await expect(bob.getByTestId("voice-focus")).toHaveCount(0);
  await stage(alice).getByRole("button", { name: "Stop sharing", exact: true }).click();
  await expect(stage(bob).getByTestId("voice-screen")).toHaveCount(0, { timeout: 15_000 });
  for (const p of [bob, alice]) await stage(p).getByRole("button", { name: "Leave" }).click();
  await expect(alice.getByText("Nobody is here yet")).toBeVisible({ timeout: 15_000 });
});

test("a call and a voice room take turns", async () => {
  test.setTimeout(180_000);
  const alice = await person("alice");
  await alice.goto(`/rooms/r/${main}`);
  await place(alice, "Lounge").click();
  await expect(stage(alice)).toBeVisible({ timeout: 30_000 });
  await place(alice, "Chat").click();
  const card = alice.getByRole("region", { name: "Your voice room" });
  await expect(card).toBeVisible();
  await alice.getByRole("button", { name: `Start a call in ${title}` }).first().click();
  await expect(card).toHaveCount(0, { timeout: 30_000 });
  await expect(alice.getByRole("button", { name: /Hang up|Leave/ }).first()).toBeVisible({ timeout: 30_000 });
});

test("who looks after the group renames, moves, removes it and brings it back", async () => {
  test.setTimeout(120_000);
  const alice = await person("alice");
  await alice.goto(`/rooms/r/${main}`);
  const names = async () => (await nav(alice).getByRole("region", { name: "Voice" }).locator(".rm-place > span:first-of-type").allInnerTexts()).map((x) => x.trim());
  await expect(place(alice, "Games")).toBeVisible({ timeout: 20_000 });
  expect(await names()).toEqual(["Lounge", "Games"]);
  await place(alice, "Games").click({ button: "right" });
  let kept = 0;
  alice.on("response", (r) => void (r.request().method() === "PATCH" && r.ok() && kept++));
  await alice.getByRole("menuitem", { name: "Move up" }).click();
  await expect.poll(names).toEqual(["Games", "Lounge"]);
  await expect.poll(() => kept).toBe(2);
  await alice.reload();
  await expect(place(alice, "Games")).toBeVisible({ timeout: 20_000 });
  expect(await names()).toEqual(["Games", "Lounge"]);

  await place(alice, "Games").click({ button: "right" });
  await alice.getByRole("menuitem", { name: "Rename" }).click();
  const d = alice.getByRole("dialog", { name: "Rename Games" });
  await d.getByRole("textbox").fill("Game night");
  await d.getByRole("button", { name: "Rename" }).click();
  await expect(place(alice, "Game night")).toBeVisible();

  await place(alice, "Game night").click({ button: "right" });
  await alice.getByRole("menuitem", { name: "Who and how" }).click();
  await alice.getByRole("dialog", { name: "Game night" }).getByLabel("How many people").selectOption("4");
  await alice.keyboard.press("Escape");
  await expect(place(alice, "Game night")).toContainText("0/4");

  await place(alice, "Game night").click({ button: "right" });
  await alice.getByRole("menuitem", { name: "Remove for everyone" }).click();
  await expect(place(alice, "Game night")).toHaveCount(0);
  await alice.getByRole("button", { name: "Undo" }).click();
  await expect(place(alice, "Game night")).toBeVisible({ timeout: 15_000 });
});

test("on a phone: the places first, then the room", async () => {
  test.setTimeout(180_000);
  const [bob, page] = [await person("bob"), await person("alice", PHONE)];
  await bob.goto(`/rooms/r/${main}`);
  await place(bob, "Lounge").click();
  await expect(stage(bob)).toBeVisible({ timeout: 30_000 });

  await page.goto("/rooms/");
  const line = page.getByRole("link", { name: new RegExp(title) });
  await expect(line).toContainText("1 in Lounge", { timeout: 20_000 });
  await line.tap();
  await expect(place(page, "Trips")).toBeVisible();
  await expect(inside(page, "Lounge").getByRole("button")).toHaveCount(1);
  await place(page, "Lounge").tap();
  await expect(tile(page, run.users.bob.username)).toBeVisible({ timeout: 30_000 });
  const note = page.getByRole("button", { name: "Put this away" });
  if (await note.isVisible()) await note.tap();
  await shot(page, "phone-room");
  expect(await serious(page, "in a voice room")).toEqual([]);

  // Down again: still in it, with the buttons under the list.
  await page.getByRole("button", { name: "Back" }).tap();
  const card = page.getByRole("region", { name: "Your voice room" });
  await expect(card).toContainText("You're in Lounge");
  await shot(page, "phone-places");
  expect(await serious(page, "a group's places")).toEqual([]);
  // And in the chat, a bar at the top leads back.
  await place(page, "Chat").tap();
  await expect(page.getByTestId("voice-pill")).toBeVisible();
  await page.getByRole("button", { name: "You're in Lounge. Go back there" }).tap();
  await stage(page).getByRole("button", { name: "Leave" }).tap();
  await expect(place(page, "Lounge")).toBeVisible();
  await expect(card).toHaveCount(0);
  await expect(inside(page, "Lounge").getByRole("button")).toHaveCount(1, { timeout: 15_000 });
});

test("in a narrow window the places and the chat take turns", async () => {
  test.setTimeout(120_000);
  const alice = await person("alice", { viewport: { width: 840, height: 760 } });
  await alice.goto(`/rooms/r/${main}`);
  await expect(alice.getByRole("log")).toBeVisible({ timeout: 20_000 });
  await expect(nav(alice)).toHaveCount(0);
  await alice.getByRole("button", { name: "Back", exact: true }).click();
  await expect(nav(alice)).toHaveCount(1);
  await expect(alice.getByRole("log")).toHaveCount(0);
  await place(alice, "Trips").click();
  await expect(alice.getByRole("button", { name: "About Trips" })).toBeVisible();
  // A little wider: beside each other, until what's behind the name needs the room.
  await alice.setViewportSize({ width: 1100, height: 760 });
  await expect(nav(alice)).toBeVisible();
  await alice.getByRole("button", { name: "About Trips" }).click();
  await expect(nav(alice)).toBeHidden();
  await alice.getByRole("button", { name: "About Trips" }).click();
  await expect(nav(alice)).toBeVisible();
  // Wider: beside each other again, once each.
  await alice.setViewportSize({ width: 1366, height: 860 });
  await expect(nav(alice)).toHaveCount(1);
  await expect(alice.getByRole("log")).toHaveCount(1);
  await alice.setViewportSize({ width: 840, height: 760 });
  await expect(nav(alice)).toHaveCount(0);
});

test("no serious problems for a screen reader, light and dark", async () => {
  test.setTimeout(120_000);
  const alice = await person("alice");
  await alice.goto(`/rooms/r/${main}`);
  await expect(place(alice, "Lounge")).toBeVisible({ timeout: 20_000 });
  for (const dark of [false, true]) {
    await alice.evaluate((d) => document.documentElement.classList.toggle("dark", d), dark);
    await alice.waitForTimeout(400);
    expect(await serious(alice, dark ? "dark" : "light")).toEqual([]);
  }
});

test.afterAll(async () => {
  if (!space) return;
  const page = await person("alice");
  auth = await bearer(page);
  await page.request.delete(`/api/rooms/spaces/${space}`, { headers: { Authorization: auth } });
  await page.context().browser()?.close();
});
