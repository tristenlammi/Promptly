// Chats from another app in Rooms, the whole way in the real pages: signing
// in, one list with a row of apps, writing across, one that doesn't arrive, a
// chat put in Quiet, one person in two apps, "Waiting for you" on the board,
// and signing out again. The other app is a pretend one with made-up people.
import { type Page } from "@playwright/test";

import { expect, run, stamp, test } from "../fixtures";
import { overThere, pretendBridge } from "../lib/bridge";

test.describe.configure({ mode: "serial" });
test.skip(!pretendBridge(), "needs a stack started with --with pretend-bridge");

const me = () => run.users.alice.id;
const list = (page: Page) => page.getByRole("list", { name: "Chats" });
const apps = (page: Page) => page.getByRole("dialog", { name: "Your chat apps" });
const box = (page: Page) => page.getByRole("textbox", { name: /^Message/ }).first();
/** A person of ours: no other run has written with them. */
const who = 5_000_000 + Math.floor(Math.random() * 1_000_000);
const name = `Robin Vale ${who % 1000}`;

async function bearer(page: Page): Promise<string> {
  const seen = page.waitForRequest((r) => !!r.headers()["authorization"] && r.url().includes("/api/"));
  await page.goto("/rooms/");
  return (await seen).headers()["authorization"];
}

async function signOut(page: Page) {
  const headers = { Authorization: await bearer(page) };
  await page.request.post("/api/rooms/apps/messenger/disconnect", { headers, data: { forget: true } });
}

test("signing in: what goes wrong is said plainly, a yes on the phone counts, then the chats come", async ({ alice, dana }) => {
  // Off on a new server until an administrator says yes.
  const on = await dana.request.patch("/api/admin/rooms/settings", { headers: { Authorization: await bearer(dana) }, data: { settings: { other_apps: true } } });
  expect(on.ok()).toBe(true);
  await signOut(alice);
  await alice.goto("/rooms/?apps=1");
  await apps(alice).getByRole("button", { name: "Connect Messenger" }).click();
  const sheet = alice.getByRole("dialog", { name: "Connect Messenger" });
  await expect(sheet.getByText("Meta may ask you to prove it's you, or limit your account.")).toBeVisible();
  await sheet.getByRole("button", { name: "Go on" }).click();
  const who = sheet.getByLabel("Username or email");
  // A phone number can't work, so it never gets as far as Messenger.
  await who.fill("0491 570 156");
  await sheet.getByLabel("Password").fill("wrong");
  await sheet.getByRole("button", { name: "Continue" }).click();
  await expect(sheet.getByText("Use the email address of your Facebook account.")).toBeVisible();
  await expect(who).toHaveValue("");
  await who.fill("robin@example.com");
  await sheet.getByLabel("Password").fill("wrong");
  await sheet.getByRole("button", { name: "Continue" }).click();
  await expect(sheet.getByText("Incorrect username or password")).toBeVisible();
  await expect(sheet.getByLabel("Password")).toHaveValue("");

  // Meta wants to know it's them: that ends it, and nothing tries again by itself.
  await who.fill("robin@example.com");
  await sheet.getByLabel("Password").fill("check");
  await sheet.getByRole("button", { name: "Continue" }).click();
  await expect(sheet.getByText("Meta wants to know it's really you.")).toBeVisible();

  // Two-factor sign-in: a yes on the phone, or another way.
  await sheet.getByRole("button", { name: "Start again" }).click();
  await who.fill("robin@example.com");
  await sheet.getByLabel("Password").fill("phone");
  await sheet.getByRole("button", { name: "Continue" }).click();
  await expect(sheet.getByText("Waiting for Messenger")).toBeVisible();
  await sheet.getByRole("button", { name: "Another way" }).click();
  await expect(sheet.getByLabel("Login method")).toHaveValue("Authentication app");
  await sheet.getByLabel("Login method").selectOption("Notification on another device");
  await sheet.getByRole("button", { name: "Continue" }).click();
  await expect(sheet.getByText("Waiting for Messenger")).toBeVisible();
  // The line drops while they are in the other app, and the yes still counts.
  await alice.context().setOffline(true);
  await alice.waitForTimeout(1500);
  await alice.context().setOffline(false);
  await expect(sheet.getByText("Messenger is connected")).toBeVisible({ timeout: 20_000 });
  await sheet.getByRole("button", { name: "See your chats" }).click();
  await expect(list(alice).getByText("Priya Raman")).toBeVisible();
  // Groups are in the list too: nothing goes in Quiet by itself.
  await expect(list(alice).getByText("Sunday soccer")).toBeVisible();
  await expect(alice.getByRole("button", { name: /^Quiet/ })).toHaveCount(0);
  // The stranger's request, the Marketplace chat and the chat nothing was said
  // in aren't. (The last one can be found.)
  await expect(list(alice).getByText("Luca Ferri")).toHaveCount(0);
  await expect(list(alice).getByText("Mina Okafor")).toHaveCount(0);
});

const find = (page: Page) => page.getByRole("searchbox", { name: "Search people, messages and photos" });

test("a request stays over there until it's accepted, and says nothing here", async ({ alice }) => {
  await alice.goto("/rooms/");
  await expect(list(alice).getByText("Priya Raman")).toBeVisible();
  await find(alice).fill("Luca");
  await expect(alice.getByText("Nothing with “Luca”.")).toBeVisible();
  await find(alice).fill("bookshelf");
  await expect(alice.getByText("Nothing with “bookshelf”.")).toBeVisible();
  await find(alice).fill("");
  await alice.goto("/rooms/?apps=1");
  await apps(alice).getByRole("button", { name: "Messenger: account and settings" }).click();
  await expect(alice.getByText("Message requests and Marketplace stay in Messenger.")).toBeVisible();

  // Accepted over there: with the next thing said it is a chat like any other.
  await alice.goto("/rooms/");
  overThere(me(), "chat", { chat: "s0", people: [1_000_099] });
  overThere(me(), "says", { chat: "s0", who: 1_000_099, text: `Thanks for answering ${stamp}` });
  await expect(list(alice).getByText("Luca Ferri")).toBeVisible();
  // And one that turns out to be Marketplace leaves the open page.
  overThere(me(), "turns", { chat: "s0", market: true });
  await expect(list(alice).getByText("Luca Ferri")).toHaveCount(0);
});

test("a chat nothing was said in says so, and what can't be shown leaves a quiet line", async ({ alice }) => {
  await alice.goto("/rooms/");
  await find(alice).fill("Mina");
  await alice.getByRole("button", { name: /Mina Okafor/ }).click();
  await expect(alice.getByText("Nothing of this chat has come over. What was said before is still in Messenger.")).toBeVisible();
  // Something goes wrong: it says so, and can be asked again.
  overThere(me(), "set", { backfill: [500, "M_UNKNOWN"] });
  const older = alice.getByRole("button", { name: "Look for older messages" });
  await older.click();
  await expect(alice.getByText("Messenger didn't give the older messages just now. Try again in a while.")).toBeVisible();
  overThere(me(), "set", { backfill: null });
  overThere(me(), "past", { chat: "e0", who: 1_000_098, lines: ["See you at the pool", "Bring the goggles"] });
  await older.click();
  await expect(alice.getByRole("log").getByText("Bring the goggles")).toBeVisible();
  await find(alice).fill("");
  await expect(list(alice).getByText("Bring the goggles")).toBeVisible();
  await older.click();
  await expect(alice.getByText("Messenger has nothing older to give.")).toBeVisible();
  await expect(older).toHaveCount(0);

  overThere(me(), "cannot", { chat: "e0", who: 1_000_098 });
  await expect(alice.getByRole("log").getByText("Sent something Promptly can't show. Open it in Messenger.")).toBeVisible();
});

test("search has the person before the groups they are in", async ({ alice }) => {
  const them = who + 2_000_000;
  const called = `Quillon Marsh ${who % 1000}`;
  overThere(me(), "person", { who: them, name: called });
  overThere(me(), "chat", { chat: `t${them}`, people: [them] });
  overThere(me(), "says", { chat: `t${them}`, who: them, text: "Hello", ago_s: 3 * 86400 });
  overThere(me(), "chat", { chat: `g${them}`, people: [them, 1_000_000], name: "Harbour walk", group: true });
  overThere(me(), "says", { chat: `g${them}`, who: them, text: "Newer than that" });
  await alice.goto("/rooms/");
  await find(alice).fill("quillon");
  const rows = alice.locator(".rm-found").getByRole("button").filter({ hasText: "Quillon" });
  await expect(rows.first()).toContainText(called);
  await expect(rows.first()).not.toContainText("Harbour walk");
  await expect(rows.nth(1)).toContainText("Harbour walk");
  await expect(rows.nth(1)).toContainText(`${called} is in it`);

  // The same menu as in the list, on what was found.
  await rows.first().click({ button: "right" });
  await alice.getByRole("menuitem", { name: "Save as contact" }).click();
  const card = alice.getByRole("dialog", { name: "Save as contact" });
  await card.getByLabel("Phone number").fill("0491 570 156");
  await card.getByRole("button", { name: "Save", exact: true }).click();
  await expect(alice.getByText(`${called} is in your contacts`)).toBeVisible();

  // And then they can be called, from their chat and its panel.
  await rows.first().click();
  await alice.getByRole("button", { name: `Call ${called}` }).click();
  await expect(alice.getByRole("menuitem", { name: /^Call .*0491 570 156/ })).toBeVisible();
  await expect(alice.getByRole("menuitem", { name: /^Call their phone/ })).toBeVisible();
  await expect(alice.getByRole("menuitem", { name: "Copy the number" })).toBeVisible();
  await alice.keyboard.press("Escape");
  await alice.getByRole("button", { name: `About ${called}` }).click();
  await alice.getByRole("complementary", { name: `About ${called}` }).getByRole("button", { name: "Call", exact: true }).click();
  await expect(alice.getByRole("menuitem", { name: /^Call .*0491 570 156/ })).toBeVisible();
});

test("a message comes in, an answer goes across, and one that doesn't arrive says so", async ({ alice }) => {
  await alice.goto("/rooms/");
  await expect(list(alice)).toBeVisible();
  const hello = `Is the market on ${stamp}`;
  overThere(me(), "person", { who, name });
  overThere(me(), "chat", { chat: `t${who}`, people: [who] });
  overThere(me(), "says", { chat: `t${who}`, who, text: hello });
  await list(alice).getByText(name).click();
  await expect(alice.getByRole("log").getByText(hello)).toBeVisible();

  const answer = `It is, from nine ${stamp}`;
  await box(alice).fill(answer);
  await box(alice).press("Enter");
  await expect(alice.getByRole("log").getByText(answer)).toBeVisible();
  await expect.poll(() => overThere(me(), "seen").events!.filter((e) => e.content.body === answer).length).toBe(1);

  await box(alice).fill("fail");
  await box(alice).press("Enter");
  await expect(alice.getByRole("log").getByRole("button", { name: "Try again" })).toBeVisible();
  // After a reload everything is there once, and the failed one still says so.
  await alice.reload();
  await expect(alice.getByRole("log").getByText(answer)).toHaveCount(1);
  await expect(alice.getByRole("log").getByRole("button", { name: "Try again" })).toBeVisible();
});

test("an app is hidden and shown with one press, and a chat goes to Quiet", async ({ alice }) => {
  // (The chat that is open stays in the list.)
  const other = "Priya Raman";
  await alice.goto("/rooms/");
  const row = alice.getByRole("group", { name: "Apps in the list" });
  await expect(list(alice).getByText(other)).toBeVisible();
  await row.getByRole("button", { name: /^Messenger/ }).click();
  await expect(list(alice).getByText(other)).toHaveCount(0);
  await row.getByRole("button", { name: /^Messenger/ }).click();
  await expect(list(alice).getByText(other)).toBeVisible();

  await list(alice).getByText(other).click({ button: "right" });
  await alice.getByRole("menuitem", { name: "Move to Quiet" }).click();
  await expect(list(alice).getByText(other)).toHaveCount(0);
  await alice.locator(".ui-toast", { hasText: `${other} is in Quiet` }).getByRole("button", { name: "Undo" }).click();
  await expect(list(alice).getByText(other)).toBeVisible();
});

test("saved as a contact, only when asked", async ({ alice }) => {
  await alice.goto("/rooms/");
  await list(alice).getByText(name).click({ button: "right" });
  // Somebody else writes just then: the list moves, the menu stays.
  overThere(me(), "says", { chat: "t0", who: 1_000_000, text: `Are you there ${stamp}` });
  await expect(list(alice).getByText(`Are you there ${stamp}`)).toBeVisible();
  await alice.getByRole("menuitem", { name: "Save as contact" }).click();
  const card = alice.getByRole("dialog", { name: "Save as contact" });
  await expect(card.getByLabel("Name", { exact: true })).toHaveValue(name);
  await card.getByRole("button", { name: "Save", exact: true }).click();
  await expect(alice.getByText(`${name} is in your contacts`)).toBeVisible();
});

test("one person in two apps becomes one chat, and can be split again", async ({ alice }) => {
  const headers = { Authorization: await bearer(alice) };
  const dm = await alice.request.post("/api/rooms/dms", { headers, data: { user_ids: [run.users.bob.id] } });
  const { id } = await dm.json();
  await alice.request.post(`/api/rooms/rooms/${id}/messages`, { headers, data: { body: `Here ${stamp}` } });
  await alice.goto("/rooms/");
  await list(alice).getByText(name).click({ button: "right" });
  await alice.getByRole("menuitem", { name: "Same person as…" }).click();
  await alice.getByRole("list", { name: "People in your other apps" }).getByText(/bob/i).first().click();
  // The question which app to answer on is beside the box.
  await list(alice).getByText(/bob|Robin Vale/i).first().click();
  await expect(alice.getByRole("button", { name: /^Sending on/ })).toBeVisible();
  const joined = (await (await alice.request.get("/api/rooms/bootstrap", { headers })).json()).apps.joins;
  expect(Object.keys(joined)).toContain(id);
  await alice.request.delete(`/api/rooms/apps/joins/${id}`, { headers });
  await alice.reload();
  await expect(list(alice).getByText(name)).toBeVisible();
});

test("the board says who is waiting, a press opens the chat ready to write, and No reply needed takes them off", async ({ alice }) => {
  // Said nearly a week ago: longer than anybody the pretend app comes with.
  const quiet = who + 1_000_000;
  const other = `Kit Arlo ${who % 1000}`;
  overThere(me(), "person", { who: quiet, name: other });
  overThere(me(), "chat", { chat: `t${quiet}`, people: [quiet] });
  overThere(me(), "says", { chat: `t${quiet}`, who: quiet, text: "Shall I bring the chairs?", ago_s: 6.95 * 86400 });

  await alice.goto("/today");
  const tile = alice.getByRole("region", { name: "Waiting for you" });
  await expect(tile.getByRole("listitem").first()).toContainText(other);
  await expect(tile).not.toContainText("chairs");
  await expect(tile.getByRole("listitem")).toHaveCount(3);
  await tile.getByRole("link", { name: new RegExp(other) }).click();
  await expect(box(alice)).toBeFocused();
  await expect(alice).not.toHaveURL(/write=1/);

  await alice.goto("/today");
  await tile.getByRole("listitem").first().hover();
  await tile.getByRole("button", { name: `No reply needed: ${other}` }).click();
  await expect(tile.getByText(other)).toHaveCount(0);
  await alice.locator(".ui-toast", { hasText: `No reply needed for ${other}` }).getByRole("button", { name: "Undo" }).click();
  await expect(tile.getByText(other)).toBeVisible();
});

test("nobody else has any of it", async ({ alice, bob }) => {
  const mine = { Authorization: await bearer(alice) };
  const theirs = { Authorization: await bearer(bob) };
  const chats = (await (await alice.request.get("/api/rooms/bootstrap", { headers: mine })).json()).dms.filter((d: { kind: string }) => d.kind === "bridge");
  expect(chats.length).toBeGreaterThan(5);
  expect((await bob.request.get(`/api/rooms/rooms/${chats[0].id}/messages`, { headers: theirs })).status()).toBe(404);
  await expect(bob.getByRole("group", { name: "Apps in the list" })).toHaveCount(0);
  await expect(bob.getByText("Priya Raman")).toHaveCount(0);
});

test("disconnecting signs out and takes the chats along", async ({ alice }) => {
  await alice.goto("/rooms/?apps=1");
  await apps(alice).getByRole("button", { name: "Messenger: account and settings" }).click();
  await alice.getByRole("button", { name: "Disconnect Messenger" }).click();
  await alice.getByRole("button", { name: "Disconnect and remove them here" }).click();
  await expect(alice.getByRole("button", { name: "Connect Messenger" })).toBeVisible();
  await alice.goto("/rooms/");
  await expect(alice.getByText("Priya Raman")).toHaveCount(0);
  await expect(alice.getByRole("group", { name: "Apps in the list" })).toHaveCount(0);
});
