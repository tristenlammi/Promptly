import { expect, stamp, test } from "../fixtures";
import { card, closeNote, line, notesReady, serverNotes, writeNote } from "../lib/notes";

/** Notes with no connection (N1.2): changes show at once, wait on the
 *  device (surviving the page closing), and reach the server when the
 *  connection is back. */

test.describe("notes offline", () => {
  test("write and tick with no connection, then it syncs", async ({ alice: page }) => {
    const auth = await notesReady(page);
    const list = `Supermarket ${stamp}`;

    // A list made online.
    await writeNote(page, { title: list, items: ["Apples", "Rice"] });
    await expect.poll(async () => (await serverNotes(page, auth)).find((n) => n.title === list)?.items.length).toBe(2);

    // No signal in the supermarket.
    await page.context().setOffline(true);
    await card(page, list).getByRole("button", { name: `Open ${list}` }).click({ position: { x: 20, y: 12 } });
    const d = page.getByRole("dialog", { name: list });
    await line(d, "Apples").click();
    await expect(d.getByText("No connection. Your changes are kept and saved later.")).toBeVisible();
    await closeNote(page);
    const offlineNote = `Written offline ${stamp}`;
    await writeNote(page, { title: offlineNote });
    await expect(card(page, offlineNote)).toBeVisible();
    await expect(card(page, offlineNote)).toContainText("Saved on this device");

    // Back online: everything goes up.
    await page.context().setOffline(false);
    await expect
      .poll(async () => {
        const ns = await serverNotes(page, auth);
        const l = ns.find((n) => n.title === list);
        return `${l?.items_checked}:${ns.some((n) => n.title === offlineNote)}`;
      }, { timeout: 30_000 })
      .toBe("1:true");
    await expect(card(page, offlineNote)).not.toContainText("Saved on this device");
  });

  test("changes made offline survive closing the page", async ({ alice: page }) => {
    const auth = await notesReady(page);
    await page.context().setOffline(true);
    const t = `Kept on the device ${stamp}`;
    await writeNote(page, { title: t });
    await expect(card(page, t)).toBeVisible();
    // Give IndexedDB a moment, then close the tab while still offline.
    await page.waitForTimeout(500);
    const context = page.context();
    const again = await context.newPage();
    await page.close();
    await context.setOffline(false);
    await notesReady(again);
    await expect(card(again, t)).toBeVisible();
    await expect.poll(async () => (await serverNotes(again, auth)).some((n) => n.title === t), { timeout: 30_000 }).toBe(true);
  });
});
