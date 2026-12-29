// Sharing one login, a shared vault, a link that opens once, and a trusted person who helps
// somebody back in: real people in real browsers.
import { execFileSync } from "node:child_process";

import { type Browser, expect, type Page, test } from "@playwright/test";

import { addLogin, BACKEND, BASE, go, makeUsers, newEntry, onboard, row, signedIn, synced, unlock, type User } from "./helpers";

test.describe.configure({ timeout: 420_000 });

async function person(browser: Browser, u: User): Promise<Page> {
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  await onboard(page);
  return page;
}

/** To Family and up to date, whatever page was open. */
async function family(page: Page) {
  await synced(page);
  await go(page, "all");
  await go(page, "family");
  await expect(page.getByTestId("family")).toBeVisible();
}

/** The switches of who can use an entry, saved; with the words of somebody new said to be right. */
async function shareWith(page: Page, title: string, names: string[], on = true) {
  await row(page, title).click();
  await page.getByRole("article", { name: title }).getByTestId("who").click();
  const sheet = page.getByRole("dialog");
  for (const n of names) {
    const s = sheet.getByRole("switch", { name: n, exact: true });
    if ((await s.getAttribute("aria-checked")) !== String(on)) await s.click();
  }
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
}

test("one login shared with a person: words match, they see it, taking it back is honest", async ({ browser }) => {
  const [a, b, c] = makeUsers(["onea", "oneb", "onec"]);
  const alice = await person(browser, a);
  const bob = await person(browser, b);
  const eve = await person(browser, c);
  await addLogin(alice, { title: "Streaming", username: "house@example.com", password: "Sh4red-Pass!" });
  await addLogin(alice, { title: "Only hers", username: "alice", password: "N0t-shared!" });

  await shareWith(alice, "Streaming", [b.username]);
  // Before anything goes to somebody new: is it really them? Both screens show the same words.
  const words = (await alice.getByTestId("their-words").textContent())!.trim();
  await go(bob, "family");
  await expect(bob.getByTestId("my-words")).toHaveText(words);
  await alice.getByRole("button", { name: "They're the same" }).click();
  await expect(alice.getByTestId("pill")).toContainText(`Streaming shared with ${b.username}`, { timeout: 30_000 });
  await expect(alice.getByRole("article", { name: "Streaming" }).getByTestId("who")).toContainText(b.username);

  await family(bob);
  await bob.getByTestId("invitation").getByRole("button", { name: "Yes" }).click();
  await go(bob, "all");
  await row(bob, "Streaming").click({ timeout: 30_000 });
  const his = bob.getByRole("article", { name: "Streaming" });
  await his.getByRole("button", { name: "Show password" }).click();
  await expect(his.getByText("Sh4red-Pass!")).toBeVisible();
  await expect(row(bob, "Only hers")).toHaveCount(0);

  // Somebody else on the same server sees nothing of it, and gets nothing about it.
  await family(eve);
  await expect(eve.getByTestId("invitation")).toHaveCount(0);

  // A second login to the same person arrives by itself: they've said yes once.
  await addLogin(alice, { title: "Wi-Fi portal", username: "home", password: "An0ther-One!" });
  await shareWith(alice, "Wi-Fi portal", [b.username]);
  await expect(alice.getByTestId("pill")).toContainText("Wi-Fi portal shared", { timeout: 30_000 });
  await synced(bob);
  await go(bob, "all");
  await expect(row(bob, "Wi-Fi portal")).toBeVisible({ timeout: 30_000 });

  // Taken back: gone from there, and said plainly what that can't do.
  await shareWith(alice, "Streaming", [b.username], false);
  await expect(alice.getByRole("dialog")).toContainText("may have seen the password, or remember it", { timeout: 30_000 });
  await alice.getByRole("button", { name: "Change it now" }).click();
  await expect(alice.getByTestId("change-flow").or(alice.getByRole("dialog", { name: "New password" })).first()).toBeVisible();
  await alice.keyboard.press("Escape");
  await synced(bob);
  await expect(row(bob, "Streaming")).toHaveCount(0, { timeout: 30_000 });
  await bob.reload();
  await unlock(bob);
  await synced(bob);
  await expect(row(bob, "Wi-Fi portal")).toBeVisible();
  await expect(row(bob, "Streaming")).toHaveCount(0);
  await expect(row(alice, "Streaming")).toBeVisible();
});

test("a vault shared across people: invite, words match, accept, read, take off, passwords to change", async ({ browser }) => {
  const [a, b] = makeUsers(["sharea", "shareb"]);
  const alice = await person(browser, a);
  const bob = await person(browser, b);

  await family(alice);
  await alice.getByTestId("family-offer").click();
  await alice.getByRole("dialog").getByLabel("Name").fill("Household");
  await alice.getByRole("button", { name: "Make it" }).click();
  const card = alice.getByTestId("shared-vault");
  await expect(card).toBeVisible();

  await card.getByTestId("add-person").click();
  await alice.getByRole("radio", { name: b.username }).click();
  await alice.getByRole("dialog").getByLabel("They").selectOption("view");
  await alice.getByRole("button", { name: `Add ${b.username}` }).click();
  const shown = (await alice.getByTestId("their-words").textContent())!.trim();
  await go(bob, "family");
  await expect(bob.getByTestId("my-words")).toHaveText(shown);
  await alice.getByRole("button", { name: "They're the same" }).click();
  await expect(card.getByTestId("member-row").filter({ hasText: b.username })).toContainText("hasn't said yes yet", { timeout: 30_000 });

  // Bob accepts.
  await family(bob);
  await bob.getByTestId("invitation").getByRole("button", { name: "Yes" }).click();
  await expect(bob.getByTestId("shared-group").filter({ hasText: "Household" })).toBeVisible({ timeout: 30_000 });

  // Alice puts a login in that vault.
  await go(alice, "all");
  const sheet = await newEntry(alice);
  await sheet.getByLabel("Website or app").fill("Streaming");
  await sheet.getByLabel("Username or email").fill("house@example.com");
  await sheet.getByLabel("Password, made for you").fill("Sh4red-Pass!");
  await sheet.getByRole("button", { name: "More choices" }).click();
  await sheet.getByRole("combobox", { name: "Vault" }).selectOption({ label: "Household" });
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await synced(alice);

  // Bob sees it after a sync, and can't change it.
  await synced(bob);
  await go(bob, "all");
  await row(bob, "Streaming").click({ timeout: 30_000 });
  await expect(bob.getByRole("article", { name: "Streaming" })).toBeVisible();
  await expect(bob.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);

  // Alice takes Bob off, and gets told what to change.
  await family(alice);
  await alice.getByTestId("shared-group").filter({ hasText: "Household" }).getByRole("button", { name: "Who can use it" }).click();
  await alice.getByRole("button", { name: `More for ${b.username}` }).click();
  await alice.getByRole("menuitem", { name: "Take off" }).click();
  await expect(alice.getByTestId("recipients")).toContainText("Only you");
  await alice.getByRole("dialog").getByRole("button", { name: "Take off" }).click();
  await expect(alice.getByTestId("to-change")).toContainText("Streaming", { timeout: 30_000 });
  await alice.getByRole("button", { name: "Later" }).click();

  // After a sync, Bob has lost it, including from this device.
  await bob.reload();
  await unlock(bob);
  await family(bob);
  await expect(bob.getByTestId("shared-group")).toHaveCount(0);
  await go(bob, "all");
  await expect(row(bob, "Streaming")).toHaveCount(0);

  // Alice still has it, under the new key.
  await alice.reload();
  await unlock(alice);
  await go(alice, "all");
  await expect(row(alice, "Streaming")).toBeVisible({ timeout: 20_000 });
});

test("Secure Send: opens for someone with no account, key stays out of the request, view limit holds", async ({ browser }) => {
  const [a] = makeUsers(["senda"]);
  const page = await person(browser, a);
  await go(page, "sends");
  await page.getByRole("button", { name: "New link" }).click();
  await page.getByLabel("What is it?").fill("Wi-Fi for the sitter");
  await page.getByLabel("What to send").fill("Open-Sesame-4411");
  await page.getByLabel("How many times it can open").fill("1");
  await page.getByRole("button", { name: "Make the link" }).click();
  const link = (await page.getByTestId("send-link").textContent())!.trim();
  expect(link).toContain("/passwords/send/");
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByTestId("send-row").filter({ hasText: "Wi-Fi for the sitter" })).toBeVisible();

  // A stranger, signed in to nothing. Previewing doesn't use the view.
  const ctx = await browser.newContext();
  const stranger = await ctx.newPage();
  const sent: string[] = [];
  stranger.on("request", (r) => sent.push(r.url() + " " + (r.postData() ?? "") + " " + JSON.stringify(r.headers())));
  const fragment = link.split("#")[1];
  await stranger.goto(link);
  await stranger.reload();
  await stranger.goto(link);
  await stranger.getByRole("button", { name: "Open" }).click();
  await expect(stranger.getByTestId("send-text")).toHaveText("Open-Sesame-4411");
  await expect(stranger.getByText("Wi-Fi for the sitter")).toBeVisible();
  // The key never went to the server, in any URL, body or header.
  expect(sent.filter((s) => s.includes(fragment))).toEqual([]);
  // Nor does it stay in the address bar.
  expect(stranger.url()).not.toContain("#");

  // That was the only view.
  const second = await (await browser.newContext()).newPage();
  await second.goto(link);
  await expect(second.getByText("It's used up")).toBeVisible();
});

test("Secure Send with a password: wrong one refused, right one opens", async ({ browser }) => {
  const [a] = makeUsers(["sendp"]);
  const page = await person(browser, a);
  await go(page, "sends");
  await page.getByRole("button", { name: "New link" }).click();
  await page.getByLabel("What to send").fill("With-A-Password-77");
  await page.getByLabel("Password (optional)").fill("tulip-garden");
  await page.getByRole("button", { name: "Make the link" }).click();
  const link = (await page.getByTestId("send-link").textContent())!.trim();

  const stranger = await (await browser.newContext()).newPage();
  await stranger.goto(link);
  await stranger.getByLabel("Password").fill("wrong-guess");
  await stranger.getByRole("button", { name: "Open" }).click();
  await expect(stranger.getByText("That password isn't right")).toBeVisible({ timeout: 30_000 });
  await stranger.getByLabel("Password").fill("tulip-garden");
  await stranger.getByRole("button", { name: "Open" }).click();
  await expect(stranger.getByTestId("send-text")).toHaveText("With-A-Password-77", { timeout: 30_000 });

  // A link with its key cut off opens nothing.
  const cut = await (await browser.newContext()).newPage();
  await cut.goto(link.split("#")[0]);
  await expect(cut.getByText("This link is incomplete")).toBeVisible();
  expect(BASE).toBeTruthy();
});

/** As if the wait had started this much earlier, on the server. */
function days(userId: string, n: number): void {
  execFileSync("docker", ["exec", "-i", BACKEND, "python"], {
    input: `
import asyncio, uuid
import app.db_models
from sqlalchemy import text
from app.database import SessionLocal
async def main():
    async with SessionLocal() as db:
        r = await db.execute(text("UPDATE pw_backins SET asked_at = asked_at - make_interval(days => :n), opens_at = opens_at - make_interval(days => :n) WHERE user_id = :u AND state = 'waiting'"), {"n": ${n}, "u": uuid.UUID("${userId}")})
        assert r.rowcount == 1, r.rowcount
        await db.commit()
asyncio.run(main())
`,
    encoding: "utf8",
  });
}

test("a trusted person: named, asked, stopped, refused, late, and then they let the owner in", async ({ browser }) => {
  const [a, b] = makeUsers(["trusta", "trustb"]);
  const alice = await person(browser, a);
  const bob = await person(browser, b);
  await addLogin(alice, { title: "Bank of Example", username: "alice", password: "Em3rgency-Only!" });
  await synced(alice);

  // Named, and ready only once Bob has said yes and the words were compared.
  await go(alice, "family/trusted");
  await alice.getByTestId("choose-trusted").getByRole("button", { name: b.username }).click();
  await expect(alice.getByTestId("trusted-state")).toContainText("hasn't said yes yet");
  await family(bob);
  await bob.getByTestId("trust-invitation").getByRole("button", { name: "Yes" }).click();
  await expect(bob.getByTestId("trust-invitation")).toHaveCount(0);
  await synced(alice);
  await go(alice, "all");
  await go(alice, "family/trusted");
  await alice.getByRole("button", { name: "Compare words" }).click();
  const words = (await alice.getByTestId("their-words").textContent())!.trim();
  await expect(bob.getByTestId("my-words")).toHaveText(words);
  await alice.getByRole("button", { name: "They're the same" }).click();
  await expect(alice.getByTestId("trusted-state")).toContainText("Everything's ready", { timeout: 30_000 });

  // Another device of Alice's, where she has forgotten her password.
  const ctx = await signedIn(browser, a);
  const lost = await ctx.newPage();
  await lost.goto("/passwords");
  const ask = async () => {
    await lost.getByRole("button", { name: "Forgot it?" }).click();
    await lost.getByTestId("forgot").getByRole("button", { name: new RegExp(b.username) }).click();
    await expect(lost.getByTestId("backin-waiting")).toBeVisible({ timeout: 30_000 });
  };
  await ask();
  await expect(lost.getByTestId("backin-words")).toHaveCount(0);

  // Every other device says so at the top, and one press stops it.
  await synced(alice);
  const warning = alice.getByTestId("backin-warning");
  await expect(warning).toContainText(b.username, { timeout: 45_000 });
  await warning.getByRole("button", { name: "Stop it" }).click();
  await expect(warning).toHaveCount(0);
  await expect(lost.getByTestId("backin-waiting")).toHaveCount(0, { timeout: 45_000 });

  // Asked again: Bob can say no, but can't let anyone in before the wait is over.
  if (await lost.getByRole("dialog").count()) await lost.keyboard.press("Escape");
  await ask();
  await family(bob);
  const help = bob.getByTestId("help-asked");
  await expect(help).toContainText("You can let them in", { timeout: 45_000 });
  await expect(help.getByRole("button", { name: /I'm talking to/ })).toHaveCount(0);
  await help.getByRole("button", { name: "No, stop this" }).click();
  await expect(help).toHaveCount(0);
  await expect(lost.getByTestId("backin-waiting")).toHaveCount(0, { timeout: 45_000 });

  // And again, all the way. The server says three days have passed. Bob's device has only just heard
  // of it and says so: the six words are what a server that lies about the time can't get past.
  if (await lost.getByRole("dialog").count()) await lost.keyboard.press("Escape");
  await ask();
  await family(bob);
  await expect(help).toBeVisible({ timeout: 45_000 });
  days(a.id, 3);
  await bob.reload();
  await unlock(bob);
  await family(bob);
  await expect(help).toBeVisible({ timeout: 45_000 });
  await expect(help).toContainText("only heard of it now");
  await help.getByRole("button", { name: /I'm talking to/ }).click({ timeout: 45_000 });
  const his = (await bob.getByTestId("help-words").textContent())!.trim();
  await expect(lost.getByTestId("backin-words")).toHaveText(his, { timeout: 45_000 });
  await bob.getByRole("button", { name: /They're the same, let/ }).click();
  await expect(bob.getByTestId("help-given")).toContainText("You never saw anything");

  // Alice chooses a new password; a weak one is refused here as everywhere.
  const finish = lost.getByTestId("backin-finish");
  await expect(finish).toBeVisible({ timeout: 45_000 });
  const fresh = "meadow lantern copper violin 3?";
  await finish.getByLabel("New vault password").fill("aaaaaaaaaa");
  await finish.getByLabel("Type it again").fill("aaaaaaaaaa");
  await finish.getByRole("button", { name: "Open my vault" }).click();
  await expect(finish).toContainText("too easy to guess");
  await finish.getByLabel("New vault password").fill(fresh);
  await finish.getByLabel("Type it again").fill(fresh);
  await finish.getByRole("button", { name: "Open my vault" }).click();
  // The old sheet doesn't work any more, so a new one comes first.
  await expect(lost.getByTestId("secret-key").or(lost.getByRole("tablist", { name: "Passwords" })).first()).toBeVisible({ timeout: 60_000 });
  if (await lost.getByTestId("secret-key").isVisible()) {
    const secret = (await lost.getByTestId("secret-key").textContent())!.trim();
    await lost.getByRole("button", { name: "Save my recovery sheet" }).click();
    await lost.getByRole("button", { name: "It's somewhere safe" }).click();
    await lost.getByLabel("Last group of your Secret Key").fill(secret.slice(secret.lastIndexOf("-") + 1));
    await lost.getByRole("button", { name: "Done", exact: true }).click();
  }
  await go(lost, "all");
  await row(lost, "Bank of Example").click({ timeout: 30_000 });
  const card = lost.getByRole("article", { name: "Bank of Example" });
  await card.getByRole("button", { name: "Show password" }).click();
  await expect(card.getByText("Em3rgency-Only!")).toBeVisible();
  // Bob never had any of it.
  await go(bob, "all");
  await expect(bob.getByText("Bank of Example")).toHaveCount(0);
});
