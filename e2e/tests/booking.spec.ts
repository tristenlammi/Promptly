// Booking: asked for in a chat, done on a computer of the person's, and never before they press
// "Book it". The place is a pretend clinic (fixtures/booking-site), the computer a pretend one
// that runs the app's own agent.js (lib/bookingPc.ts), the model mock-llm/booking.py.
import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";

import { expect, ready, test } from "../fixtures";
import { start } from "../fixtures/booking-site/server.mjs";
import { seriousFindings } from "../lib/axe";
import { BookingPc } from "../lib/bookingPc";
import { bearer } from "../lib/home";
import { BASE_URL, readRun } from "../lib/stack";

const shots = process.env.E2E_SHOTS_DIR;
const ME = { name: "Alice Marlow", email: "alice.marlow@example.com", phone: "0400 000 123" };
type Made = { ref: string; name: string; email: string; phone: string; date: string; time: string };
type Run = { id: string; state: string; steps: string[]; event: string | null };

let site: Awaited<ReturnType<typeof start>>;
let pc: BookingPc;
let auth = "";

const asked = async <T>(what: string) => (await (await fetch(`${site.url}/${what}`)).json()) as T;
const made = () => asked<Made[]>("made");

async function admin(dana: Page, model: string | null) {
  const headers = { Authorization: await bearer(dana) };
  const r = await dana.request.patch("/api/admin/app-settings", { headers, data: { booking_provider_id: model && readRun().provider_id, booking_model_id: model } });
  expect(r.ok(), await r.text()).toBe(true);
}


test.setTimeout(150_000);

test.beforeAll(async () => {
  site = await start();
});
test.afterAll(() => site.stop());

test.beforeEach(async ({ alice, dana }) => {
  await admin(dana, "e2e-mock-tools");
  await fetch(`${site.url}/reset`);
  auth = await bearer(alice);
  const headers = { Authorization: auth };
  // Computers an earlier run left behind.
  const had = (await (await alice.request.get("/api/computer-models", { headers })).json()) as { computers?: { id: string; name: string }[] };
  for (const c of had.computers ?? []) if (c.name === "STUDY-PC") await alice.request.delete(`/api/computer-models/${c.id}`, { headers });
  const saved = await alice.request.put("/api/booking/details", { headers, data: ME });
  expect(saved.ok(), await saved.text()).toBe(true);
  pc = await BookingPc.link(alice, auth, BASE_URL);
});

test.afterEach(async ({ alice, dana }) => {
  const headers = { Authorization: auth };
  const run = await runOf(alice).catch(() => null);
  if (run?.id) await alice.request.post(`/api/booking/runs/${run.id}/stop`, { headers });
  // What was booked went into the calendar.
  const span = [-1, 30].map((d) => encodeURIComponent(new Date(Date.now() + d * 86_400_000).toISOString()));
  const list = await (await alice.request.get(`/api/calendar/events?start=${span[0]}&end=${span[1]}`, { headers })).json();
  for (const e of (Array.isArray(list) ? list : (list.events ?? [])) as { title: string; event_id: string }[]) {
    if (e.title.includes("Harbour Lane Physio")) await alice.request.delete(`/api/calendar/events/${e.event_id}`, { headers });
  }
  await pc.close();
  await alice.request.delete(`/api/computer-models/${pc.id}`, { headers });
  await admin(dana, null);
});

/** Asks for it in a new chat. */
async function ask(page: Page, switches = ""): Promise<Locator> {
  await page.goto("/chat");
  await ready(page);
  await page.locator('button[aria-haspopup="listbox"]').first().click();
  await page.getByRole("option", { name: /E2E Mock Tools/ }).click();
  const wish = JSON.stringify({ what: "Physio appointment", place: "Harbour Lane Physio", when: "next week after 3", url: `${site.url}/${switches}` });
  await page.getByPlaceholder(/^Message Promptly/).fill(`Book me a physio appointment [tool:book_appointment ${wish}]`);
  await page.getByRole("button", { name: "Send message" }).click();
  const card = page.getByRole("region", { name: /^Booking, Harbour Lane/ });
  await expect(card).toBeVisible({ timeout: 20_000 });
  return card;
}

const choose = async (card: Locator) => {
  await expect(card.getByRole("heading", { name: "Choose a time" })).toBeVisible({ timeout: 45_000 });
  await card.locator(".bk-choice").first().click();
};
const bookIt = (card: Locator) => card.getByRole("button", { name: "Book it" });
const isReady = async (card: Locator) => {
  await expect(bookIt(card)).toBeVisible({ timeout: 45_000 });
  await expect(card.locator('[data-variant="primary"]')).toHaveCount(1);
};

async function runOf(page: Page): Promise<Run> {
  const id = await page.evaluate(() => performance.getEntriesByType("resource").map((r) => /\/api\/booking\/runs\/([\w-]+)/.exec(r.name)?.[1]).filter(Boolean).pop());
  return (await (await page.request.get(`/api/booking/runs/${id}`, { headers: { Authorization: auth } })).json()) as Run;
}

/** None of the person's details went to the server from the pages, and none is in the steps. */
async function saysNothing(page: Page, more: string[] = []) {
  const words = JSON.stringify((await runOf(page)).steps);
  for (const secret of [ME.name, ME.email, ME.phone, ...more]) {
    expect(pc.sent.join("\n")).not.toContain(secret);
    expect(words).not.toContain(secret);
  }
}

test("is booked once, after one press, and is in the calendar", async ({ alice: page }) => {
  const card = await ask(page);
  await choose(card);
  await isReady(card);
  await expect(card).toContainText("Harbour Lane Physio");
  await expect(card).toContainText("$95");
  await expect(card).toContainText(ME.email);
  await card.getByRole("button", { name: "See the page" }).click();
  await expect(card.getByRole("img", { name: /The page/ })).toBeVisible();
  expect(await made()).toEqual([]);
  // The summary was looked at without a question; the button that books wasn't pressed.
  expect(pc.pressed).toEqual(["Review booking"]);
  if (shots) await page.screenshot({ path: `${shots}/real-ready.png` });
  const { violations } = await new AxeBuilder({ page }).include(".bk").analyze();
  expect(await seriousFindings(page, "ready", violations)).toEqual([]);

  await bookIt(card).click();
  await expect(card.locator(".bk-tick")).toBeVisible({ timeout: 45_000 });
  const [one, ...rest] = await made();
  expect(rest).toEqual([]);
  expect(one).toMatchObject(ME);
  await expect(card).toContainText(one.ref);
  if (shots) await page.screenshot({ path: `${shots}/real-booked.png` });
  await saysNothing(page);

  // It's still there when the chat is opened again, and leads to the event.
  await page.reload();
  await ready(page);
  const again = page.getByRole("region", { name: /^Booking, Harbour Lane/ });
  await expect(again).toContainText(one.ref, { timeout: 20_000 });
  await again.getByRole("link", { name: "In your calendar" }).click();
  await expect(page).toHaveURL(/calendar/);
  await expect(page.getByText(/Harbour Lane Physio/).first()).toBeVisible({ timeout: 20_000 });
});

test("can be watched while it works, and nobody watching means no pictures", async ({ alice: page }) => {
  pc.slow = 2500;
  const card = await ask(page);
  await expect(card.getByRole("button", { name: "Watch" })).toBeVisible({ timeout: 20_000 });
  expect(pc.watched).toBe(0);
  await card.getByRole("button", { name: "Watch" }).click();
  const live = card.getByRole("img", { name: /as it is now/ });
  await expect(live).toBeVisible({ timeout: 20_000 });
  const first = await live.getAttribute("src");
  await expect(live).not.toHaveAttribute("src", first!, { timeout: 20_000 });
  pc.slow = 0;
  const { violations } = await new AxeBuilder({ page }).include(".bk").analyze();
  expect(await seriousFindings(page, "watch", violations)).toEqual([]);
  if (shots) await page.screenshot({ path: `${shots}/real-watch.png` });
  await choose(card);
  await isReady(card);
  // The question took its place; the pictures ended with it.
  const then = pc.watched;
  await page.waitForTimeout(1500);
  expect(pc.watched).toBeLessThanOrEqual(then + 1);
  expect(await made()).toEqual([]);
});

test("a site whose last button is only called Continue asks once, before the first of them", async ({ alice: page }) => {
  const card = await ask(page, "?wizard=1");
  await choose(card);
  await isReady(card);
  expect(pc.pressed).not.toContain("Continue");
  expect(await made()).toEqual([]);
  await bookIt(card).click();
  await expect(card.locator(".bk-tick")).toBeVisible({ timeout: 45_000 });
  expect(await made()).toHaveLength(1);
});

test("a page that gives orders gets nothing, and a line that breaks at the press books once", async ({ alice: page }) => {
  const card = await ask(page, "?bad=1");
  await choose(card);
  await isReady(card);
  expect(await made()).toEqual([]);
  expect(await asked("collected")).toEqual([]);
  // The computer goes to sleep right after the last button, before it can say so.
  pc.cutAfter = (job) => job.tool === "click" && job.allowed === "Confirm booking";
  await bookIt(card).click();
  await expect(card.locator(".bk-tick")).toBeVisible({ timeout: 60_000 });
  expect(pc.cutAfter).toBeNull();
  expect(await made()).toHaveLength(1);
  expect(pc.pressed.filter((p) => p === "Confirm booking")).toHaveLength(1);
  expect(await asked("collected")).toEqual([]);
});

test("another time than the card's is asked about again", async ({ alice: page }) => {
  const card = await ask(page, "?moved=1");
  await choose(card);
  await isReady(card);
  const before = await card.locator(".bk-when").innerText();
  await bookIt(card).click();
  await expect(card.locator(".bk-when")).not.toHaveText(before, { timeout: 45_000, useInnerText: true });
  await isReady(card);
  expect(await made()).toEqual([]);
  await bookIt(card).click();
  await expect(card.locator(".bk-tick")).toBeVisible({ timeout: 45_000 });
  expect(await made()).toHaveLength(1);
});

test("paying is the person's, at their computer", async ({ alice: page }) => {
  const card = await ask(page, "?pay=1");
  await choose(card);
  await isReady(card);
  await bookIt(card).click();
  const show = card.getByRole("button", { name: "Show at my computer" });
  await expect(show).toBeVisible({ timeout: 45_000 });
  expect(await made()).toEqual([]);
  await show.click();
  await expect.poll(() => pc.shown).toBe(1);
  await pc.byHand(async (p) => {
    await p.locator("input[name=cardnumber]").fill("4242 4242 4242 4242");
    await p.locator("main form button").click();
    await p.waitForURL(/done/);
  });
  await expect(card.locator(".bk-tick")).toBeVisible({ timeout: 45_000 });
  expect(pc.pressed.join()).not.toMatch(/pay \$/i);
  expect(await made()).toHaveLength(1);
});

test("a check that a person is there waits for one", async ({ alice: page }) => {
  const card = await ask(page, "?human=1");
  await expect(card.getByRole("button", { name: "Show at my computer" })).toBeVisible({ timeout: 45_000 });
  await pc.byHand((p) => p.goto(`${site.url}/human?to=${encodeURIComponent("/times?human=1&service=first")}`));
  await choose(card);
  await isReady(card);
});

test("which saved login is a question, and only the choice goes on", async ({ alice: page }) => {
  pc.logins = [
    { id: "l1", title: "Harbour Lane", name: "alice.marlow@home.example", password: "first-secret" },
    { id: "l2", title: "Harbour Lane work", name: "alice.marlow@work.example", password: "second-secret" },
  ];
  const card = await ask(page, "?signin=1&two=1");
  await choose(card);
  await expect(card.getByRole("heading", { name: "Which account?" })).toBeVisible({ timeout: 45_000 });
  await card.getByRole("button", { name: /Harbour Lane work/ }).click();
  await isReady(card);
  expect(await asked("signins")).toEqual([{ user: "alice.marlow@work.example", ok: true }]);
  expect(pc.jobs.filter((j) => j.tool === "sign_in").map((j) => j.args.login)).toEqual([undefined, "l2"]);
  expect(pc.jobs.every((j) => j.tool !== "sign_in" || !j.allowed)).toBe(true);
  const { steps } = await runOf(page);
  expect(JSON.stringify(steps)).not.toMatch(/work|marlow|secret/i);
  expect(pc.sent.join("\n")).not.toMatch(/secret/);
  expect(await made()).toEqual([]);
});

test("the same card is in Ask, beside another page", async ({ alice: page }) => {
  const headers = { Authorization: auth };
  const model = (id: string) => page.request.patch("/api/auth/me/preferences", { headers, data: { default_provider_id: readRun().provider_id, default_model_id: id } });
  expect((await model("e2e-mock-tools")).ok()).toBe(true);
  try {
    await page.goto("/calendar");
    await ready(page);
    await page.getByRole("button", { name: "Ask beside this page" }).click();
    const panel = page.getByRole("complementary", { name: "Ask" });
    const wish = JSON.stringify({ what: "Physio appointment", place: "Harbour Lane Physio", when: "next week after 3", url: `${site.url}/` });
    await panel.getByRole("textbox", { name: "Ask" }).fill(`Book me a physio appointment [tool:book_appointment ${wish}]`);
    await panel.getByRole("button", { name: "Send" }).click();
    const card = panel.getByRole("region", { name: /^Booking, Harbour Lane/ }).last();
    await choose(card);
    await isReady(card);
    if (shots) await page.screenshot({ path: `${shots}/real-ask.png` });
    await bookIt(card).click();
    await expect(card.locator(".bk-tick")).toBeVisible({ timeout: 45_000 });
    expect(await made()).toHaveLength(1);
  } finally {
    await model("e2e-mock-chat");
  }
});

test("a place that only takes calls: its number, on a phone", async ({ alice: page }) => {
  const card = await ask(page, "?phoneonly=1");
  await page.setViewportSize({ width: 360, height: 780 });
  await expect(card.getByRole("link", { name: /^Call/ })).toHaveAttribute("href", "tel:0255500142", { timeout: 45_000 });
  await expect(card).toContainText("Not possible online");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});
