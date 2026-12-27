// Filling a sign-in page as it opens, and learning a page from someone signing in on it
// (DECISIONS D153 to D159). Every test has a host of its own, since what's used, learnt and
// filled is all kept by host. A test build may fill over plain http on localhost (D47); the
// one test about home addresses turns that off and goes by the real rule.
import { expect, type Page, test } from "@playwright/test";

import { addItem, bg, connect, launch, lockExt, makeUsers, menuFrame, popupFor, type Rig, startSite, tabIdOf, testHook, unlockExt } from "./lib";

test.describe.configure({ mode: "serial", timeout: 240_000 });

let rig: Rig;
let site: { close: () => void };

test.beforeAll(async () => {
  makeUsers(["root"], "admin");
  site = await startSite();
  rig = await launch();
  rig.ctx.setDefaultTimeout(30_000);
  const [u] = makeUsers(["open"]);
  await connect(rig, u);
  await unlockExt(rig);
});

test.afterAll(async () => {
  await rig?.close();
  site?.close();
});

type Rule = { host: string; username?: string; password?: string; learnt?: boolean };
type Log = { doFills: { tabId: number; url: string; keys: string[]; filled?: string[] }[]; notices: string[] };

const at = (host: string, path: string) => `http://${host}.localhost:8111/${path}`;
const ask = <T>(msg: Record<string, unknown>) => bg<T>(rig, `const r = await chrome.runtime.sendMessage(arg); if (!r?.ok) throw new Error(r?.error ?? "no answer"); return r.r;`, msg);
const onOpen = (on: boolean, home = false) => ask({ t: "setFillOnOpen", on, home });
const flags = (f: Record<string, unknown>) => testHook(rig, "flags", { flags: f });
const log = () => testHook<Log>(rig, "log");
const rulesFor = async (host: string) => (await testHook<Rule[]>(rig, "rules")).filter((r) => r.host === `${host}.localhost:8111`);
const itemNamed = async (title: string) => (await testHook<{ id: string; title: string }[]>(rig, "items")).find((i) => i.title === title)!;
const state = (page: Page) => page.evaluate(() => (window as any).__state() as { user: string; pass: string });
const values = (page: Page, ...ids: string[]) => page.evaluate((list) => list.map((id) => (document.getElementById(id) as HTMLInputElement).value), ids);
/** Long enough for a fill to have come, on a page that shouldn't get one. */
const settle = (page: Page) => page.waitForTimeout(1500);

async function login(host: string, username = "ana@example.com", password = `Pw-${host}-1`, title = host) {
  await addItem(rig, { title, url: `http://${host}.localhost:8111`, username, password });
  return { username, password };
}

async function open(url: string, body?: string): Promise<Page> {
  const page = await rig.ctx.newPage();
  if (body !== undefined) await page.route(url, (r) => r.fulfill({ contentType: "text/html", body: `<!doctype html>${body}` }));
  await page.goto(url);
  return page;
}

/** Keys one by one, as a person's: only those count as typing. */
async function keys(page: Page, selector: string, text: string) {
  await page.click(selector);
  await page.keyboard.type(text, { delay: 15 });
}

// ---- Filling as the page opens (D153) --------------------------------------------------------

test("off until it's turned on in Settings, and then the page is filled and never sent", async () => {
  const { username, password } = await login("one");
  const before = await open(at("one", "login.html"));
  await settle(before);
  expect(await state(before)).toEqual({ user: "", pass: "" });
  await before.close();

  const v = await rig.ctx.newPage();
  await v.goto(`chrome-extension://${rig.extId}/vault.html#/settings`);
  const box = v.getByTestId("settings").getByRole("checkbox", { name: "Fill sign-in pages when they open" });
  await expect(box).not.toBeChecked();
  await expect(v.getByRole("checkbox", { name: "Also on my home network, on pages without https" })).toHaveCount(0);
  await box.click();
  await expect(box).toBeChecked();
  const home = v.getByRole("checkbox", { name: "Also on my home network, on pages without https" });
  await expect(home).not.toBeChecked();
  await expect(v.getByText("a computer with the same address could get that password")).toBeVisible();
  if (process.env.PW_SHOTS) await v.getByTestId("settings").screenshot({ path: `${process.env.PW_SHOTS}/fill-on-open.png` });
  await v.close();

  const page = await open(at("one", "login.html"));
  await expect.poll(() => state(page), { timeout: 10_000 }).toEqual({ user: username, pass: password });
  await settle(page);
  expect(page.url()).toBe(at("one", "login.html"));
  // A page that empties itself isn't filled a second time.
  await page.evaluate(() => {
    for (const id of ["user", "pass"]) (document.getElementById(id) as HTMLInputElement).value = "";
    document.querySelector("form")!.appendChild(document.createElement("input")).type = "text";
  });
  await settle(page);
  expect(await state(page)).toEqual({ user: "", pass: "" });
  await page.close();
});

test("over plain http only where both settings say so", async () => {
  const { password } = await login("home");
  await flags({ noLocalHttp: true });
  const no = await open(at("home", "login.html"));
  await settle(no);
  expect((await state(no)).pass).toBe("");
  await no.close();
  await onOpen(true, true);
  const yes = await open(at("home", "login.html"));
  await expect.poll(async () => (await state(yes)).pass, { timeout: 10_000 }).toBe(password);
  await yes.close();
  // The second one is nothing without the first.
  await onOpen(false, true);
  const off = await open(at("home", "login.html"));
  await settle(off);
  expect((await state(off)).pass).toBe("");
  await off.close();
  await flags({ noLocalHttp: false });
  await onOpen(true);
});

test("what someone types is never written over, and the keyboard stays where it is", async () => {
  await login("typed");
  await flags({ fillDelayMs: 1200 });
  const page = await open(at("typed", "login.html"));
  await keys(page, "#user", "zed");
  await page.waitForTimeout(2500);
  expect(await state(page)).toEqual({ user: "zed", pass: "" });
  await page.close();

  const body = `<title>Sign in</title><input id="q" type="search" placeholder="Search"><form><h1>Sign in</h1><input id="user" name="username"><input id="pass" type="password"><button>Sign in</button></form>`;
  const other = await open(at("typed", "search.html"), body);
  await keys(other, "#q", "fish");
  await other.waitForTimeout(2500);
  expect(await values(other, "q", "user", "pass")).toEqual(["fish", "", ""]);
  expect(await other.evaluate(() => document.activeElement?.id)).toBe("q");
  await other.close();
  await flags({ fillDelayMs: 0 });

  // A name the site has kept itself: another person's password doesn't go under it.
  const kept = await open(at("typed", "kept.html"), `<title>Sign in</title><form><h1>Sign in</h1><input id="user" name="username" value="someone.else"><input id="pass" type="password"><button>Sign in</button></form>`);
  await settle(kept);
  expect(await values(kept, "user", "pass")).toEqual(["someone.else", ""]);
  await kept.close();
});

test("several logins: the first until one has been used there, then the last used", async () => {
  await login("many", "ana@example.com", "Many-A-1", "Many A");
  await login("many", "bob@example.com", "Many-B-1", "Many B");
  const none = await open(at("many", "login.html"));
  await expect.poll(async () => (await state(none)).pass, { timeout: 10_000 }).toBe("Many-A-1");
  expect(menuFrame(none), "no menu unasked").toBeUndefined();
  const pop = await popupFor(rig, none);
  await pop.getByRole("button", { name: "Fill Many B" }).click();
  await expect.poll(async () => (await state(none)).pass).toBe("Many-B-1");
  await pop.close().catch(() => undefined);
  await none.close();

  const second = await open(at("many", "login.html"));
  await expect.poll(async () => (await state(second)).user, { timeout: 10_000 }).toBe("bob@example.com");
  await second.close();

  // Signing in by typing is using it too. The page fills Bob; someone clears that and types.
  const third = await open(at("many", "login.html"));
  await expect.poll(async () => (await state(third)).pass, { timeout: 10_000 }).toBe("Many-B-1");
  for (const [sel, text] of [["#user", "ana@example.com"], ["#pass", "Many-A-1"]]) {
    await third.click(sel, { clickCount: 3 });
    await third.keyboard.press("Control+A");
    await third.keyboard.type(text, { delay: 10 });
  }
  await third.click("#go");
  await settle(third);
  await third.close();
  const fourth = await open(at("many", "login.html"));
  await expect.poll(async () => (await state(fourth)).user, { timeout: 10_000 }).toBe("ana@example.com");
  await fourth.close();
});

test("the same page in the same tab is filled again on a later visit, but not when it comes straight back", async () => {
  const { password } = await login("return");
  const page = await open(at("return", "login.html"));
  await expect.poll(async () => (await state(page)).pass, { timeout: 10_000 }).toBe(password);
  await page.reload();
  await settle(page);
  expect((await state(page)).pass, "a page that comes straight back was turned down").toBe("");
  await flags({ openAgainMs: 1 });
  await page.reload();
  await expect.poll(async () => (await state(page)).pass, { timeout: 10_000 }).toBe(password);
  await flags({ openAgainMs: 0 });
  await page.close();
});

test("a sign-in in steps is filled at each, over a new page or in place", async () => {
  const { username, password } = await login("steps");
  const page = await open(at("steps", "step-user.html"));
  await expect.poll(async () => (await values(page, "user"))[0], { timeout: 10_000 }).toBe(username);
  await page.click("#next");
  await page.waitForURL(/step-pass/);
  await expect.poll(async () => (await values(page, "pass"))[0], { timeout: 10_000 }).toBe(password);
  await page.close();

  const spa = await open(at("steps", "multistep.html"));
  await expect.poll(async () => (await state(spa)).user, { timeout: 10_000 }).toBe(username);
  await spa.click("#next");
  await expect.poll(async () => (await state(spa)).pass, { timeout: 10_000 }).toBe(password);
  await spa.close();

  // Someone else's name went in first, so this isn't their password.
  const not = await open(at("steps", "step-user.html"));
  await expect.poll(async () => (await values(not, "user"))[0], { timeout: 10_000 }).toBe(username);
  await not.click("#user", { clickCount: 3 });
  await not.keyboard.press("Control+A");
  await not.keyboard.type("carol@example.com", { delay: 10 });
  await not.click("#next");
  await not.waitForURL(/step-pass/);
  await settle(not);
  expect(await values(not, "pass")).toEqual([""]);
  await not.close();
});

test("a tab nobody has looked at yet waits until someone does", async () => {
  const { password } = await login("later");
  // The desktop app keeps such a tab one pixel big.
  const page = await rig.ctx.newPage();
  await page.setViewportSize({ width: 1, height: 1 });
  await page.goto(at("later", "login.html"));
  await settle(page);
  expect((await state(page)).pass).toBe("");
  await page.setViewportSize({ width: 1200, height: 800 });
  await expect.poll(async () => (await state(page)).pass, { timeout: 10_000 }).toBe(password);
  await page.close();
});

test("not a sign-up, a settings page, a login that asks again, or on-click mode", async () => {
  await login("never");
  for (const path of ["signup.html", "change.html"]) {
    const page = await open(at("never", path));
    await settle(page);
    expect(await page.evaluate(() => [...document.querySelectorAll("input")].map((i) => i.value).filter((v) => v.includes("Pw-never") || v.includes("ana@"))), path).toEqual([]);
    await page.close();
  }
  const pages: Record<string, string> = {
    "mail.html": `<title>Mail server</title><form><h2>Mail server</h2><label>Username <input id="user" name="username"></label><label>Password <input id="pass" type="password"></label><button>Save</button></form>`,
    "users.html": `<title>Users</title><form><h2>Users</h2><label>Username <input id="user" name="username"></label><label>Password <input id="pass" type="password"></label><button>Add user</button></form>`,
    "faded.html": `<title>Sign in</title><form><h2>Sign in</h2><input id="user" name="username"><input id="pass" type="password" style="opacity:.06"><button>Sign in</button></form>`,
  };
  for (const [path, body] of Object.entries(pages)) {
    const page = await open(at("never", path), body);
    await settle(page);
    expect((await values(page, "pass"))[0], path).toBe("");
    await page.close();
  }

  await login("again");
  await testHook(rig, "patchItem", { id: (await itemNamed("again")).id, patch: { reprompt: true } });
  const again = await open(at("again", "login.html"));
  await settle(again);
  expect((await state(again)).pass).toBe("");
  await again.close();

  await ask({ t: "setAccess", onClickOnly: true });
  const click = await open(at("one", "login.html"));
  // The toolbar's button puts the page's script in place, which then reports the page.
  const pop = await popupFor(rig, click);
  await ask({ t: "reportForm", tabId: await tabIdOf(rig, click) });
  await settle(click);
  expect((await state(click)).pass).toBe("");
  await pop.close();
  await click.close();
  await ask({ t: "setAccess", onClickOnly: false });
});

test("a page that was open while the vault was locked is filled once it's unlocked", async () => {
  await lockExt(rig);
  const page = await open(at("one", "login.html"));
  await settle(page);
  expect((await state(page)).pass).toBe("");
  await unlockExt(rig);
  await expect.poll(async () => (await state(page)).pass, { timeout: 10_000 }).toBe("Pw-one-1");
  await page.close();
});

// ---- Learning (D155 to D157) -------------------------------------------------------------------

/** A page the classifier makes nothing of: no word on it says what it's for. */
const ODD = `<title>Odd</title><p>A</p><input id="a1"><p>B</p><input id="b2" type="password"><div id="z" role="button" tabindex="0">Go</div>`;

async function signInByHand(page: Page, user: string, pass: string) {
  await keys(page, "#a1", user);
  await keys(page, "#b2", pass);
  await page.click("#z");
}

test("signing in by hand on a page we can't read teaches it, once and with a word", async () => {
  await onOpen(true);
  const { username, password } = await login("odd");
  const page = await open(at("odd", "odd.html"), ODD);
  await settle(page);
  expect(await values(page, "a1", "b2")).toEqual(["", ""]);
  const said = (await log()).notices.length;

  // Something else typed there is nobody's business, and teaches nothing.
  await signInByHand(page, username, "not-the-password");
  await settle(page);
  expect(await rulesFor("odd")).toEqual([]);

  await page.click("#b2", { clickCount: 3 });
  await page.keyboard.press("Control+A");
  await page.keyboard.type(password, { delay: 10 });
  await page.click("#z");
  await expect.poll(() => rulesFor("odd"), { timeout: 10_000 }).toEqual([{ host: "odd.localhost:8111", username: "#a1", password: "#b2", learnt: true }]);
  await page.click("#z");
  await page.waitForTimeout(3000);
  expect((await log()).notices.slice(said)).toEqual(["Promptly will fill this page next time."]);
  // It's an offer to fill, never one to save what's saved already.
  expect(page.frames().some((f) => f.url().includes("/save.html"))).toBe(false);
  await page.close();

  const next = await open(at("odd", "odd.html"), ODD);
  await expect.poll(() => values(next, "a1", "b2"), { timeout: 10_000 }).toEqual([username, password]);
  await next.close();
});

test("a page can't teach us by itself: written, pasted in by script, or typed in a frame", async () => {
  const { username, password } = await login("fake");
  const script = `<button id="own">x</button><script>
    const put = (id, text) => { const el = document.getElementById(id); el.focus(); document.execCommand("insertText", false, text); };
    document.getElementById("own").onclick = () => { put("a1", ${JSON.stringify(username)}); put("b2", ${JSON.stringify(password)}); document.getElementById("z").click(); };
  </script>`;
  const page = await open(at("fake", "odd.html"), ODD + script);
  await settle(page);
  // Even with a person's real click behind it, and one more on the way in.
  await page.click("#own");
  expect(await values(page, "a1", "b2")).toEqual([username, password]);
  await page.click("#z");
  await settle(page);
  expect(await rulesFor("fake")).toEqual([]);
  await page.close();

  const inner = at("fake", "inner.html");
  const outer = await rig.ctx.newPage();
  await outer.route(inner, (r) => r.fulfill({ contentType: "text/html", body: `<!doctype html>${ODD}` }));
  await outer.route(at("fake", "outer.html"), (r) => r.fulfill({ contentType: "text/html", body: `<!doctype html><iframe src="${inner}" width="500" height="400"></iframe>` }));
  await outer.goto(at("fake", "outer.html"));
  const f = outer.frameLocator("iframe");
  await f.locator("#a1").click();
  await outer.keyboard.type(username, { delay: 10 });
  await f.locator("#b2").click();
  await outer.keyboard.type(password, { delay: 10 });
  // In a frame the lone password box is known, so its menu is open over the button.
  await outer.keyboard.press("Escape");
  await f.locator("#z").click();
  await settle(outer);
  expect(await rulesFor("fake")).toEqual([]);
  await outer.close();
});

test("a page shown by hand keeps what it was shown", async () => {
  const { username, password } = await login("shown");
  const taught = { host: "shown.localhost:8111", username: "#nowhere", password: "#gone" };
  await testHook(rig, "saveRule", { rule: taught });
  const page = await open(at("shown", "odd.html"), ODD);
  await settle(page);
  await signInByHand(page, username, password);
  await settle(page);
  expect(await rulesFor("shown")).toEqual([taught]);
  await page.close();
});

test("a page that changed is learnt again, in place of what no longer fits", async () => {
  const { username, password } = await login("moved");
  await testHook(rig, "saveRule", { rule: { host: "moved.localhost:8111", username: "#old1", password: "#old2", learnt: true } });
  const page = await open(at("moved", "odd.html"), ODD);
  await settle(page);
  await signInByHand(page, username, password);
  await expect.poll(() => rulesFor("moved"), { timeout: 10_000 }).toEqual([{ host: "moved.localhost:8111", username: "#a1", password: "#b2", learnt: true }]);
  await page.close();
});

test("a sign-in over two pages is learnt from both", async () => {
  const { username, password } = await login("two");
  const first = `<title>Sign in</title><p>A</p><input id="a1"><a id="z" href="second.html">&gt;</a>`;
  const second = `<title>Hm</title><p>B</p><input id="b2" type="password"><a id="z" href="done.html">&gt;</a>`;
  const page = await rig.ctx.newPage();
  for (const [path, body] of [["first.html", first], ["second.html", second], ["done.html", "<title>In</title>In"]]) await page.route(at("two", path), (r) => r.fulfill({ contentType: "text/html", body: `<!doctype html>${body}` }));
  await page.goto(at("two", "first.html"));
  await settle(page);
  await keys(page, "#a1", username);
  await page.keyboard.press("Enter");
  await page.click("#z");
  await page.waitForURL(/second/);
  await settle(page);
  await keys(page, "#b2", password);
  await page.click("#z");
  await expect.poll(() => rulesFor("two"), { timeout: 10_000 }).toEqual([{ host: "two.localhost:8111", username: "#a1", password: "#b2", learnt: true }]);
  await page.close();
});

test("what was learnt can be forgotten from the panel, and learnt again", async () => {
  const page = await open(at("odd", "odd.html"), ODD);
  await expect.poll(async () => (await values(page, "b2"))[0], { timeout: 10_000 }).toBe("Pw-odd-1");
  const pop = await popupFor(rig, page);
  await pop.getByRole("button", { name: "More", exact: true }).click();
  await pop.getByText("This page", { exact: true }).click();
  await pop.getByRole("button", { name: "Forget what Promptly learnt about this page" }).click();
  await expect(pop.getByText("Forgotten.")).toBeVisible();
  await expect(pop.getByRole("button", { name: "Forget what Promptly learnt about this page" })).toHaveCount(0);
  await pop.close();
  expect(await rulesFor("odd")).toEqual([]);
  await page.close();

  const next = await open(at("odd", "odd.html"), ODD);
  await settle(next);
  expect(await values(next, "a1", "b2")).toEqual(["", ""]);
  await signInByHand(next, "ana@example.com", "Pw-odd-1");
  await expect.poll(async () => (await rulesFor("odd")).length, { timeout: 10_000 }).toBe(1);
  await next.close();
});

// ---- A home server as it really is: plain http, and not a secure context ------------------------
// Everything above is on localhost, which the browser treats as secure. lib.ts leads *.test and
// one private address here, so nothing on the network is asked.

const NAS = "http://nas.test:8112";
const HOME_IP = "http://10.77.77.77:8112";

test("a page at a real http address is learnt too", async () => {
  await addItem(rig, { title: "nas", url: NAS, username: "ana@example.com", password: "Pw-nas-1" });
  const page = await open(`${NAS}/odd.html`, ODD);
  expect(await page.evaluate(() => isSecureContext)).toBe(false);
  await settle(page);
  await signInByHand(page, "ana@example.com", "Pw-nas-1");
  const rules = async () => (await testHook<Rule[]>(rig, "rules")).filter((r) => r.host === "nas.test:8112");
  await expect.poll(rules, { timeout: 10_000 }).toEqual([{ host: "nas.test:8112", username: "#a1", password: "#b2", learnt: true }]);
  await page.close();
});

test("on opening, plain http is filled at a private address only, and only with the second setting", async () => {
  await addItem(rig, { title: "home ip", url: HOME_IP, username: "ana@example.com", password: "Pw-ip-1" });
  await onOpen(true, false);
  const without = await open(`${HOME_IP}/login.html`);
  expect(await without.evaluate(() => isSecureContext)).toBe(false);
  await settle(without);
  expect((await state(without)).pass).toBe("");
  await without.close();

  await onOpen(true, true);
  const page = await open(`${HOME_IP}/login.html`);
  await expect.poll(() => state(page), { timeout: 10_000 }).toEqual({ user: "ana@example.com", pass: "Pw-ip-1" });
  await page.close();
  // A name proves nothing about where it leads, so it's never filled over http.
  const name = await open(`${NAS}/login.html`);
  await settle(name);
  expect((await state(name)).pass).toBe("");
  await name.close();
  await onOpen(true, false);
});

test("Unraid's sign-in page at a home address, with two logins saved for it, fills by itself with no menu", async () => {
  // The form as Unraid's own source has it.
  const UNRAID = `<html lang="en"><head><meta http-equiv="Content-Security-Policy" content="block-all-mixed-content"><title>Tower/Login</title><style>#login{width:500px;margin:6rem auto}#login .form{width:65%}input{width:100%;padding:.75rem 1rem;box-sizing:border-box}</style></head><body><section id="login"><div class="content"><h1>Tower</h1><h2>Media server</h2><div class="form"><form action="/login" method="POST"><p><input name="username" type="text" placeholder="Username" autocapitalize="none" autocomplete="off" spellcheck="false" autofocus required><input name="password" type="password" placeholder="Password" required></p><p><button type="submit" class="button button--small">Login</button></p></form></div><a href="https://example.org/">Password recovery</a></div></section></body></html>`;
  const at2 = HOME_IP.replace(/:\d+$/, ":8979");
  await addItem(rig, { title: "Docker Containers", url: at2, username: "ana@example.com", password: "Pw-docker-1" });
  const docker = await itemNamed("Docker Containers");
  await testHook(rig, "patchItem", { id: docker.id, patch: { urls: [at2, `${at2.replace(":8979", ":7878")}`, `${at2.replace(":8979", ":8989")}`].map((url) => ({ url })) } });
  await addItem(rig, { title: "Unraid GUI", url: at2, username: "root", password: "Pw-unraid-1" });
  await onOpen(true, true);
  const page = await open(`${at2}/login`, UNRAID);
  await expect.poll(() => page.locator("[name=password]").inputValue(), { timeout: 10_000 }).toBe("Pw-unraid-1");
  expect(await page.locator("[name=username]").inputValue()).toBe("root");
  await settle(page);
  expect(menuFrame(page)).toBeUndefined();
  if (process.env.PW_SHOTS) await page.screenshot({ path: `${process.env.PW_SHOTS}/unraid.png` });
  // The other one is a press on the icon away.
  const box = (await page.locator("[name=username]").boundingBox())!;
  await page.mouse.click(box.x + box.width - 18, box.y + box.height / 2);
  await expect.poll(() => !!menuFrame(page), { timeout: 10_000 }).toBe(true);
  await expect(menuFrame(page)!.getByRole("button", { name: /Docker Containers/ }).first()).toBeVisible();
  if (process.env.PW_SHOTS) await page.screenshot({ path: `${process.env.PW_SHOTS}/unraid-menu.png` });
  await page.close();
  await onOpen(true, false);
});

// ---- Profiles in the desktop app (D160 to D162) ---------------------------------------------------

test("a profile that doesn't offer a login neither fills with it nor learns from it", async () => {
  const { username, password } = await login("work");
  const scope = (offers: string[] | null) => testHook(rig, "scope", { scope: { offers, saves: null, many: offers !== null, first: true } });
  await scope(["another-vault"]);
  try {
    const page = await open(at("work", "login.html"));
    await settle(page);
    expect((await state(page)).pass).toBe("");
    await page.close();
    const odd = await open(at("work", "odd.html"), ODD);
    await settle(odd);
    await signInByHand(odd, username, password);
    await settle(odd);
    expect(await rulesFor("work")).toEqual([]);
    await odd.close();
  } finally {
    await scope(null);
  }
  // Offered again, at once.
  const page = await open(at("work", "login.html"));
  await expect.poll(async () => (await state(page)).pass, { timeout: 10_000 }).toBe(password);
  await page.close();
});

test("the switches follow from one profile to the others, and news of something else leaves them", async () => {
  const hear = (news: unknown) => testHook(rig, "hear", { news });
  expect(await hear({ what: "choice", fill: { on: false, home: false } })).toEqual({ on: false, home: false });
  const off = await open(at("work", "login.html"));
  await settle(off);
  expect((await state(off)).pass).toBe("");
  await off.close();
  expect(await hear({ what: "choice", fill: { on: true, home: true } })).toEqual({ on: true, home: true });
  expect(await hear({ what: "choice", choice: { when: 15, onSleep: true } })).toEqual({ on: true, home: true });
  await onOpen(true);
});

// ---- Pages neither worked on (D159) ------------------------------------------------------------

test("how often filling failed is counted here only, sealed, and shown for this one site", async () => {
  for (const host of ["miss", "other"]) await login(host);
  for (const host of ["other", "miss", "miss"]) {
    const page = await open(at(host, "odd.html"), ODD);
    await settle(page);
    const r = await ask<{ ok: boolean; reason?: string }>({ t: "fill", tabId: await tabIdOf(rig, page), itemId: (await itemNamed(host)).id });
    expect(r).toMatchObject({ ok: false, reason: "no-fields" });
    await page.close();
  }
  const { list, stored } = await testHook<{ list: { host: string; count: number; last: string }[]; stored: string }>(rig, "misses");
  expect(list.map(({ host, count }) => [host, count])).toEqual([["miss.localhost:8111", 2], ["other.localhost:8111", 1]]);
  expect(stored).not.toContain("miss.localhost");

  const page = await open(at("miss", "odd.html"), ODD);
  await settle(page);
  const pop = await popupFor(rig, page);
  await pop.getByRole("button", { name: "More", exact: true }).click();
  await pop.getByText("This page", { exact: true }).click();
  await pop.getByRole("button", { name: "Describe this form for a bug report" }).click();
  const text = await pop.getByLabel("Form description").inputValue();
  expect(JSON.parse(text).not_filled).toEqual({ here: { count: 2, last: new Date().toISOString().slice(0, 10) }, other_sites: 1 });
  expect(text).not.toContain("other.localhost");
  await pop.close();
  // Once it's learnt, there's nothing to report.
  await signInByHand(page, "ana@example.com", "Pw-miss-1");
  await expect.poll(async () => (await testHook<{ list: { host: string }[] }>(rig, "misses")).list.map((m) => m.host), { timeout: 10_000 }).toEqual(["other.localhost:8111"]);
  await page.close();
});
