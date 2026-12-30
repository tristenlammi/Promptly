import { expect, test } from "../fixtures";
import { email, fakeMail, label, notice, rail, reader, row } from "../lib/mailbox";

/** The sorted inbox: who's waiting first, then what's new, newsletters and receipts in one
 *  line each; quick buttons as you point; and an email you delete stays gone. */

const two = () => [row("a", "First email", { unread: 1 }), row("b", "Second email")];

test("people who wait for you come first, and newsletters are one line you open", async ({ alice: page }) => {
  const stopped: string[] = [];
  await fakeMail(page, {
    rows: [
      row("a", "Lunch on Sunday?", { waiting: true, unread: 1, from: { name: "Kate", addr: "kate@example.org" } }), row("b", "Photos", { unread: 1 }), row("c", "An old one"),
      row("n", "Gardens in January", { kind: "news", place: "folded", from: { name: "The Garden Post", addr: "news@garden.example" } }),
    ],
    folded: [{ kind: "news", total: 1, unread: 1, at: "2026-11-05T01:00:00+00:00", names: ["The Garden Post"] }],
    first: async (r, path, url) => {
      if (url.searchParams.get("kind") === "news") { await r.fulfill({ json: { threads: [row("n", "Gardens in January", { kind: "news", from: { name: "The Garden Post", addr: "news@garden.example" } })], next: null } }); return true; }
      if (path.endsWith("/stop")) { stopped.push(path); await r.fulfill({ json: { way: "done", put_away: [], from: { name: "The Garden Post", addr: "news@garden.example" } } }); return true; }
      return false;
    },
  });
  await page.goto("/mail");
  await expect(page.getByRole("region", { name: "Waiting for your answer" })).toContainText("Lunch on Sunday?");
  await expect(page.getByRole("region", { name: "New", exact: true })).toContainText("Photos");
  await expect(page.getByRole("region", { name: "Earlier" })).toContainText("An old one");
  await expect(page.getByText("Gardens in January")).toHaveCount(0);

  await page.getByRole("button", { name: /Newsletters/ }).click();
  await expect(page.getByText("Gardens in January")).toBeVisible();
  // It says what will happen, and does nothing until you say so.
  await page.getByRole("button", { name: "Stop these" }).first().click();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toContainText("The Garden Post");
  expect(stopped).toEqual([]);
  await sheet.getByRole("button", { name: /^Stop/ }).last().click();
  await expect(notice(page, "The Garden Post was told to stop")).toBeVisible();
  expect(stopped).toHaveLength(1);
});

test("a receipt is dragged from its line to a label", async ({ alice: page }) => {
  const receipt = () => row("r", "Your receipt", { kind: "receipt", place: "folded", from: { name: "Corner Shop", addr: "shop@example.org" } });
  let moved = "";
  await fakeMail(page, {
    rows: [row("b", "Photos", { unread: 1 }), receipt()],
    labels: [label("22222222-2222-4222-8222-222222222222", "Receipts 2027")],
    folded: [{ kind: "receipt", total: 1, unread: 0, at: "2026-11-05T01:00:00+00:00", names: ["Corner Shop"] }],
    first: async (r, path, url) => {
      if (r.request().method() === "PUT" && /\/r\/labels\//.test(path)) {
        moved = path.split("/").at(-1)!;
        await r.fulfill({ json: {} });
        return true;
      }
      if (url.searchParams.get("kind") !== "receipt") return false;
      await r.fulfill({ json: { threads: moved ? [] : [receipt()], next: null } });
      return true;
    },
  });
  await page.goto("/mail");
  await page.locator(".em-bh").click();
  const line = page.locator(".em-bl", { hasText: "Your receipt" });
  await expect(line).toBeVisible();
  const from = (await line.boundingBox())!;
  await page.mouse.move(from.x + 60, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 20, from.y + from.height / 2 + 4, { steps: 4 });
  const to = (await rail(page).getByText("Receipts 2027").boundingBox())!;
  await page.mouse.move(to.x + 20, to.y + to.height / 2, { steps: 8 });
  await expect(line).toHaveAttribute("data-dragged", "true");
  await page.mouse.up();
  await expect.poll(() => moved).toBe("22222222-2222-4222-8222-222222222222");
  await expect(line).toHaveCount(0);
  // Letting go didn't open it.
  await expect(reader(page)).toHaveCount(0);
});

test("an email has quick buttons as you point at it", async ({ alice: page }) => {
  const state = await fakeMail(page, { rows: two() });
  await page.goto("/mail");
  await expect(email(page, "First email")).toBeVisible();
  const quick = page.getByRole("group", { name: "Quick buttons" }).first();
  await expect(quick).toHaveCSS("opacity", "0");
  await email(page, "First email").hover();
  await expect(quick).toHaveCSS("opacity", "1");
  for (const name of ["Done", "Later", "Delete"]) await expect(quick.getByRole("button", { name })).toBeVisible();

  // A button doesn't open the email as well.
  await quick.getByRole("button", { name: "Later" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(reader(page)).toHaveCount(0);
  await page.getByRole("dialog").getByRole("button", { name: /^Tomorrow/ }).first().click();
  await expect.poll(() => state.later.map((l) => l.keys)).toEqual([["a"]]);
  await expect(email(page, "First email")).toHaveCount(0);
  // One tap back.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(email(page, "First email")).toBeVisible();
  expect(state.later.at(-1)).toEqual({ until: null, keys: ["a"] });
});

test("a deleted email doesn't flash back when the undo time runs out", async ({ alice: page }) => {
  const state = await fakeMail(page, {
    rows: two(),
    // Slow enough that a row put back too early would be seen.
    first: async (_r, path) => { if (path === "/inbox") await new Promise((done) => setTimeout(done, 700)); return false; },
  });
  await page.goto("/mail");
  await expect(email(page, "First email")).toBeVisible();
  // Anything that puts the row back, however briefly, is caught here.
  await page.evaluate(() => {
    const w = window as unknown as { __seen: number; __on: boolean };
    w.__seen = 0;
    w.__on = false;
    const tick = () => {
      if (w.__on && [...document.querySelectorAll<HTMLElement>("[data-mail-row]")].some((b) => b.textContent?.includes("First email") && b.getBoundingClientRect().height > 20)) w.__seen++;
      requestAnimationFrame(tick);
    };
    tick();
  });
  await email(page, "First email").hover();
  await page.getByRole("group", { name: "Quick buttons" }).first().getByRole("button", { name: "Delete" }).click();
  await page.waitForTimeout(500); // the row closing
  await page.evaluate(() => { (window as unknown as { __on: boolean }).__on = true; });
  await expect.poll(() => state.acted, { timeout: 8000 }).toEqual([{ keys: ["a"], action: "trash" }]);
  await page.waitForTimeout(1500); // the slow list arriving, and after
  expect(await page.evaluate(() => (window as unknown as { __seen: number }).__seen)).toBe(0);
  await expect(email(page, "Second email")).toBeVisible();
});

test("a label still being fetched says so, and search finds half a word", async ({ alice: page }) => {
  await fakeMail(page, { rows: two(), labels: [label("work", "Work", { fetching: true })] });
  await page.goto("/mail");
  await rail(page).getByRole("button", { name: "Work" }).click();
  await expect(page.getByText("Still fetching the older ones from your mailbox.")).toBeVisible();
  await page.keyboard.press("/");
  await page.keyboard.type("seco");
  await expect(email(page, "Second email")).toContainText("Inbox");
  await expect(email(page, "First email")).toHaveCount(0);
});
