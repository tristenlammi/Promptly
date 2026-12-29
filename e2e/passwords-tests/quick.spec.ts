// Finding and copying: by keyboard, with what comes next offered, cleared in time and honest when it
// can't be; and the two looks, which go along to the person's other devices.
import { type BrowserContext, expect, type Page, test } from "@playwright/test";

import { addLogin, fromMenu, go, makeUsers, MASTER, newEntry, onboard, opened, row, signedIn, synced, unlock } from "./helpers";

type Board = { __board: { text: string; refuse: boolean } };

/** A clipboard of the page's own: not every browser lets a test read the real one. */
async function pretendClipboard(ctx: BrowserContext): Promise<void> {
  await ctx.addInitScript(() => {
    const board = { text: "", refuse: false };
    (window as unknown as Board).__board = board;
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (t: string) => {
          if (board.refuse) throw new DOMException("Not in front", "NotAllowedError");
          board.text = t;
        },
        readText: async () => board.text,
      },
    });
  });
}
const held = (page: Page) => page.evaluate(() => (window as unknown as Board).__board.text);
const refuse = (page: Page, on: boolean) => page.evaluate((v) => { (window as unknown as Board).__board.refuse = v; }, on);

test("type, Enter, copied: the code is next, it's cleared in time, and it says so when it couldn't be", async ({ browser }) => {
  test.setTimeout(180_000);
  const [u] = makeUsers(["quick"]);
  const ctx = await signedIn(browser, u);
  await pretendClipboard(ctx);
  const page = await ctx.newPage();
  await onboard(page);
  await addLogin(page, { title: "Copper Kettle", username: "ada@example.com", password: "kettle-Pass-1", otp: "JBSWY3DPEHPK3PXP" });
  await addLogin(page, { title: "Garden Shed", username: "shed-user", password: "shed-Pass-2" });
  await go(page, "settings");
  await page.getByLabel("Clear what I copy after").selectOption("10");
  await go(page, "all");

  // Nothing is pressed first: typing is searching.
  await page.keyboard.type("copp");
  await expect(row(page, "Garden Shed")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect.poll(() => held(page)).toBe("kettle-Pass-1");
  const pill = page.getByTestId("pill");
  await expect(pill).toContainText("Password copied");
  await expect(pill.getByRole("img", { name: /Cleared in \d+ seconds/ })).toBeVisible();
  // What the site asks for next.
  await pill.getByRole("button").click();
  await expect.poll(() => held(page)).toMatch(/^\d{6}$/);
  await expect.poll(() => held(page), { timeout: 15_000 }).toBe("");
  await expect(pill).toContainText("Clipboard cleared");

  await page.getByRole("searchbox", { name: "Search your vault" }).or(page.getByLabel("Search your vault")).first().focus();
  await page.keyboard.press("Shift+Enter");
  await expect.poll(() => held(page)).toBe("ada@example.com");

  // Everything it can give, without opening it.
  await row(page, "Copper Kettle").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Copy password" }).click();
  await expect.poll(() => held(page)).toBe("kettle-Pass-1");
  await expect(page.getByRole("menu")).toHaveCount(0);

  // The browser says no. It isn't called cleared, and it goes as soon as it can.
  await page.getByRole("button", { name: "Copy the password for Copper Kettle" }).first().click();
  await expect.poll(() => held(page)).toBe("kettle-Pass-1");
  await refuse(page, true);
  await expect(pill).toContainText("What you copied is still on the clipboard", { timeout: 15_000 });
  expect(await held(page)).toBe("kettle-Pass-1");
  await refuse(page, false);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => held(page)).toBe("");
});

test("a login that asks first shows no code in the list, and a note is cleared like a password", async ({ browser }) => {
  test.setTimeout(150_000);
  const [u] = makeUsers(["asks"]);
  const ctx = await signedIn(browser, u);
  await pretendClipboard(ctx);
  const page = await ctx.newPage();
  await onboard(page);
  await addLogin(page, { title: "Asks First", password: "asks-Pass-1", otp: "JBSWY3DPEHPK3PXP" });
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("button", { name: "More choices" }).click();
  await sheet.getByRole("switch", { name: /Ask for my vault password first/ }).click();
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await expect(sheet).toHaveCount(0);

  await go(page, "codes");
  const code = page.getByRole("button", { name: /Copy the code for Asks First/ });
  await expect(code).toBeVisible();
  expect(await code.textContent()).not.toMatch(/\d/);
  await code.click();
  expect(await held(page)).toBe("");
  await page.getByRole("dialog").getByLabel("Vault password").fill(MASTER);
  await page.keyboard.press("Enter");
  await expect.poll(() => held(page), { timeout: 20_000 }).toMatch(/^\d{6}$/);

  await go(page, "settings");
  await page.getByLabel("Clear what I copy after").selectOption("10");
  await go(page, "all");
  const note = await newEntry(page, "Note");
  // Nothing typed yet: leaving needs no question.
  await page.keyboard.press("Escape");
  await expect(note).toHaveCount(0);
  const again = await newEntry(page, "Note");
  await again.getByLabel("Name", { exact: true }).fill("Shed door");
  await again.getByLabel("Note", { exact: true }).fill("the key is under the third pot");
  await again.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Copy the note for Shed door" }).click();
  await expect.poll(() => held(page)).toBe("the key is under the third pot");
  await expect.poll(() => held(page), { timeout: 15_000 }).toBe("");
});

test("the look is a choice that goes along: the wallet does what the list does", async ({ browser }) => {
  test.setTimeout(180_000);
  const [u] = makeUsers(["looks"]);
  const ctx = await signedIn(browser, u);
  await pretendClipboard(ctx);
  const page = await ctx.newPage();
  await onboard(page);
  await addLogin(page, { title: "Paper Lantern", username: "lantern-user", password: "lantern-Pass-1" });
  // The list is what everybody starts with.
  await expect(page.getByRole("tablist", { name: "Passwords" })).toBeVisible();
  await go(page, "settings/look");
  await page.getByTestId("layouts").getByRole("radio", { name: /Wallet/ }).click();
  await synced(page);
  await go(page, "all");
  await expect(page.getByTestId("wallet")).toBeVisible();

  // Finding and copying by keyboard is the same there.
  await page.keyboard.type("lant");
  await expect(page.getByTestId("find")).toBeVisible();
  await expect(page.getByTestId("find").getByRole("searchbox")).toHaveValue("lant");
  await page.keyboard.press("Enter");
  await expect.poll(() => held(page)).toBe("lantern-Pass-1");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  const other = await signedIn(browser, u);
  const p2 = await other.newPage();
  await p2.goto("/passwords");
  await unlock(p2);
  await expect(p2.getByTestId("wallet")).toBeVisible({ timeout: 20_000 });

  await go(page, "settings/look");
  await page.getByTestId("layouts").getByRole("radio", { name: /Quick list/ }).click();
  await go(page, "all");
  await opened(page);
  await row(page, "Paper Lantern").first().click();
  await fromMenu(page, "Paper Lantern", "Earlier versions");
  await expect(page.getByRole("dialog", { name: "History" })).toBeVisible();
});
