import { expect, stamp, test } from "../fixtures";
import { card, goTo, line, notesReady, scan, serverNotes, writeNote } from "../lib/notes";

/** Notes at phone width: the board in two columns, the one line at the
 *  bottom, the note as a full page. */

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test.describe("notes on a phone", () => {
  test("write a note and a list on a phone", async ({ alice: page }) => {
    const auth = await notesReady(page);

    // + opens a new note as its own page; Back keeps it.
    const t = `Phone note ${stamp}`;
    await page.getByRole("button", { name: "New note", exact: true }).click();
    await expect(page).toHaveURL(/\/notes\/n\//);
    await page.getByRole("textbox", { name: "Title" }).fill(t);
    await page.getByRole("textbox", { name: "Note text" }).click();
    await page.keyboard.type("Call the plumber about the tap");
    await page.getByRole("button", { name: "Back to notes" }).click();
    await expect(page).toHaveURL(/\/notes\/?$/);
    await expect(card(page, t)).toBeVisible();
    await expect.poll(async () => (await serverNotes(page, auth)).some((n) => n.title === t)).toBe(true);

    // Two columns side by side (once the cards have slid into place: the
    // grid animates a card that's added or moves).
    const lefts = () => page.locator("article[data-note-card]").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().left)));
    if ((await lefts()).length >= 2) await expect.poll(async () => new Set(await lefts()).size).toBe(2);
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(width).toBeLessThanOrEqual(390);

    // New list from the line at the bottom; ticked right on its card.
    const list = `Hardware shop ${stamp}`; // (notes-across has a "Hardware <stamp>" of its own)
    await writeNote(page, { title: list, items: ["Washers", "Tape"] });
    await line(card(page, list), "Washers").tap();
    await expect(card(page, list)).toContainText("Tape");
    await expect.poll(async () => (await serverNotes(page, auth)).find((n) => n.title === list)?.items_checked).toBe(1);

    // The note opens as a page; the browser's Back returns to the grid.
    await card(page, t).getByRole("button", { name: `Open ${t}` }).tap({ position: { x: 20, y: 12 } });
    await expect(page.getByRole("button", { name: "Back to notes" })).toBeVisible();
    await page.goBack();
    await expect(card(page, t)).toBeVisible();

    // The menu holds the other places: Archive.
    await goTo(page, "Archive");
    await expect(page.getByText("Nothing in the archive").or(page.locator("article[data-note-card]").first())).toBeVisible();

    expect(await scan(page, "phone archive", "main")).toEqual([]);
  });
});
