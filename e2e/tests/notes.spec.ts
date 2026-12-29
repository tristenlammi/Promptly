import { expect, stamp, test } from "../fixtures";
import { card, closeNote, goTo, line, notesReady, pick, scan, serverNotes, writeNote } from "../lib/notes";

/** Promptly Notes: the board — write, list, tick, colour, label, keep at
 *  hand, put away, archive, trash, search, the one line to write anything,
 *  shopping, and an accessibility scan in light and dark. */

test.describe("notes", () => {
  test("write a note and a list, tick lines, and it's all saved", async ({ alice: page }) => {
    const auth = await notesReady(page);
    const title = `Gate code ${stamp}`;

    // No Save button: closing keeps it.
    await writeNote(page, { title, text: "4471, then the side door" });
    await expect(card(page, title)).toContainText("4471, then the side door");
    await expect.poll(async () => (await serverNotes(page, auth)).find((n) => n.title === title)?.snippet).toBe("4471, then the side door");

    // An empty note is just dropped.
    const before = (await serverNotes(page, auth)).length;
    await page.getByRole("button", { name: "New note", exact: true }).click();
    await expect(page.locator(".note-sheet")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".note-sheet")).toHaveCount(0);
    expect((await serverNotes(page, auth)).length).toBe(before);

    // Open it, change the text, close.
    await card(page, title).getByRole("button", { name: `Open ${title}` }).click({ position: { x: 20, y: 12 } });
    const dialog = page.getByRole("dialog", { name: title });
    await dialog.getByRole("textbox", { name: "Note text" }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" (code changes in May)");
    await closeNote(page);
    await expect.poll(async () => (await serverNotes(page, auth)).find((n) => n.title === title)?.snippet).toContain("code changes in May");

    // A list: each line goes on it, and a tap anywhere on a line ticks it.
    const list = `Shop ${stamp}`;
    await writeNote(page, { title: list, items: ["Oat milk", "Eggs", "Bread"] });
    const c = card(page, list);
    await line(c, "Eggs").click();
    await expect
      .poll(async () => {
        const n = (await serverNotes(page, auth)).find((x) => x.title === list);
        return n ? `${n.kind}:${n.items_checked}:${n.items.map((i) => i.text).join(",")}` : null;
      })
      .toBe("list:1:Oat milk,Bread");

    // Tick from the open note: it goes under Done, and from the menu they all come back.
    await c.getByRole("button", { name: `Open ${list}` }).click({ position: { x: 20, y: 12 } });
    const ld = page.getByRole("dialog", { name: list });
    await line(ld, "Bread").click();
    await expect(ld.getByRole("button", { name: /^Done\s*2$/ })).toBeVisible();
    await pick(page, "Change the list…", "Untick all");
    await expect(line(ld, "Eggs")).toHaveAttribute("aria-checked", "false");
    await closeNote(page);
    await expect.poll(async () => (await serverNotes(page, auth)).find((x) => x.title === list)?.items_checked).toBe(0);
  });

  test("lines to tick among the words of a note", async ({ alice: page }) => {
    const auth = await notesReady(page);
    const title = `School ${stamp}`;
    await page.getByRole("button", { name: "New note", exact: true }).click();
    const sheet = page.locator(".note-sheet");
    await sheet.getByRole("textbox", { name: "Title" }).fill(title);
    await sheet.getByRole("textbox", { name: "Note text" }).click();
    await page.keyboard.type("Before Monday");
    await page.keyboard.press("Enter");
    await sheet.getByRole("button", { name: "Something to tick" }).click();
    await page.keyboard.type("Haircut");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Shoes");
    await line(sheet, "Haircut").click();
    await expect(line(sheet, "Haircut")).toHaveAttribute("aria-checked", "true");
    await closeNote(page);
    // The card ticks too.
    await line(card(page, title), "Shoes").click();
    const body = async () => {
      const id = (await serverNotes(page, auth)).find((n) => n.title === title)?.id;
      return id ? (await (await page.request.get(`/api/notes/${id}`, { headers: { Authorization: auth } })).json()).note.body_text : null;
    };
    await expect.poll(body).toBe("Before Monday\n☑ Haircut\n☑ Shoes");
  });

  test("the one line: a note, a reminder, a list", async ({ alice: page }) => {
    const auth = await notesReady(page);
    const field = page.getByRole("textbox", { name: "Write anything" });
    await field.fill(`The spare key is with Joan ${stamp}`);
    await expect(page.getByRole("group", { name: "What this could be" })).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(field).toHaveValue("");
    await expect(page.locator("article[data-note-card]").filter({ hasText: `with Joan ${stamp}` })).toBeVisible();

    await field.fill(`call the vet ${stamp} tomorrow 3pm`);
    await page.getByRole("button", { name: /^Remind me tomorrow/ }).click();
    const vet = page.locator("article[data-note-card]").filter({ hasText: `Call the vet ${stamp}` });
    await expect(vet.locator("[data-note-reminder]")).toContainText("Tomorrow");

    await field.fill(`Packing ${stamp}: passport, charger, socks`);
    await page.getByRole("button", { name: /^Make the list/ }).click();
    await expect(line(card(page, `Packing ${stamp}`), "Passport")).toBeVisible();
    await expect.poll(async () => (await serverNotes(page, auth)).find((n) => n.title === `Packing ${stamp}`)?.items.length).toBe(3);
  });

  test("colour, label, keep at hand, put away, archive, trash and search", async ({ alice: page }) => {
    test.setTimeout(120_000);
    const auth = await notesReady(page);
    const t = `Bills ${stamp}`;
    const other = `Recipe ${stamp}`;
    const label = `money${stamp}`;
    await writeNote(page, { title: other, text: "pancakes with lemon" });
    await writeNote(page, { title: t, text: "power and water" });

    // Colour, a label and keeping it at hand, from the open note.
    await card(page, t).getByRole("button", { name: `Open ${t}` }).click();
    const d = page.getByRole("dialog", { name: t });
    await d.getByRole("button", { name: "Colour" }).click();
    await d.getByRole("radio", { name: "Sand" }).click();
    await pick(page, "Labels");
    await page.getByRole("textbox", { name: "Find or make a label" }).fill(label);
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await expect(d.getByText(label)).toBeVisible();
    await pick(page, "Keep at hand");
    await closeNote(page);
    await expect(card(page, t)).toHaveAttribute("data-color", "sand");
    await expect(card(page, t).getByLabel("Kept at hand")).toBeVisible();
    await expect.poll(async () => {
      const n = (await serverNotes(page, auth)).find((x) => x.title === t);
      return n ? `${n.color}:${n.pinned}:${n.labels.map((l) => l.name).join(",")}` : null;
    }).toBe(`sand:true:${label}`);

    // Put away: off the board, into the drawer with its label.
    const menu = async (name: string, item: string) => {
      await card(page, name).hover();
      await card(page, name).getByRole("button", { name: `More for ${name}` }).click();
      await page.getByRole("menuitem", { name: item, exact: true }).click();
    };
    await menu(t, "Put away");
    await expect(card(page, t)).toHaveCount(0);
    await page.getByRole("navigation", { name: "Put away" }).getByRole("button", { name: new RegExp(`^${label}, 1 note put away`) }).click();
    await expect(card(page, t)).toBeVisible();
    await expect(card(page, other)).toHaveCount(0);
    await menu(t, "Put on the board");
    await page.getByRole("button", { name: "Back to the board of notes" }).click();
    await expect(card(page, t)).toBeVisible();

    // Search: the words found are marked.
    const search = page.getByRole("searchbox", { name: "Search your notes" });
    await search.fill("pancakes");
    await expect(card(page, other).locator("mark")).toHaveText("pancakes");
    await expect(card(page, t)).toHaveCount(0);
    await search.fill(`nothing-like-this-${stamp}`);
    await expect(page.getByText(`No note says “nothing-like-this-${stamp}”`)).toBeVisible();
    await page.getByRole("button", { name: "Clear search" }).click();

    // Archive, then find it there.
    await menu(other, "Archive");
    await expect(card(page, other)).toHaveCount(0);
    await goTo(page, "Archive");
    await expect(card(page, other)).toBeVisible();
    await expect.poll(async () => (await serverNotes(page, auth, "archive")).some((x) => x.title === other)).toBe(true);

    // Delete → Trash → Restore.
    await menu(other, "Delete");
    await expect(card(page, other)).toHaveCount(0);
    await goTo(page, "Trash");
    await expect(page.getByText("Notes here are deleted after 30 days.")).toBeVisible();
    await menu(other, "Restore");
    await expect(card(page, other)).toHaveCount(0);
    await expect.poll(async () => (await serverNotes(page, auth, "archive")).some((x) => x.title === other)).toBe(true);
  });

  test("Notes passes an accessibility scan in light and dark", async ({ alice: page }) => {
    test.setTimeout(150_000);
    const found: string[] = [];
    for (const theme of ["light", "dark"] as const) {
      await page.addInitScript((th) => localStorage.setItem("promptly.theme", JSON.stringify({ state: { theme: th }, version: 0 })), theme);
      await notesReady(page);
      await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(theme === "dark");
      if (!(await page.locator("article[data-note-card]").count())) await writeNote(page, { title: `Scan ${stamp}`, items: ["One"] });
      found.push(...(await scan(page, `${theme} board`, "main")));
      const first = page.locator("article[data-note-card]").first();
      await first.locator("button[aria-label^='Open ']").click({ position: { x: 20, y: 12 } });
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.waitForTimeout(500);
      found.push(...(await scan(page, `${theme} open note`, "[role=dialog]")));
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await page.getByRole("searchbox", { name: "Search your notes" }).fill("e");
      found.push(...(await scan(page, `${theme} search`, "main")));
      await notesReady(page, "/notes/trash");
      found.push(...(await scan(page, `${theme} trash`, "main")));
    }
    expect(found).toEqual([]);
  });
});
