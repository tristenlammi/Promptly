// Helpers for the Notes specs (notes*.spec.ts).
import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";

import { expect } from "../fixtures";

export async function notesReady(page: Page, path = "/notes"): Promise<string> {
  const seen = page.waitForRequest((r) => !!r.headers()["authorization"] && r.url().includes("/api/notes"));
  await page.goto(path);
  await expect(page.getByText("Loading Promptly...")).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByRole("button", { name: "Notes menu" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("Loading your notes…")).toHaveCount(0, { timeout: 20_000 });
  return (await seen).headers()["authorization"];
}

export async function serverNotes(page: Page, auth: string, view = "home"): Promise<{ id: string; title: string; kind: string; color: string; pinned: boolean; archived: boolean; snippet: string; items: { text: string; checked: boolean }[]; labels: { name: string }[]; items_checked: number }[]> {
  const r = await page.request.get(`/api/notes?view=${view}&limit=200`, { headers: { Authorization: auth } });
  expect(r.ok()).toBe(true);
  return (await r.json()).notes;
}

export const card = (page: Page, name: string): Locator => page.locator("article[data-note-card]").filter({ has: page.getByText(name, { exact: true }) });

/** Closes the open note: the X on a computer, the arrow on a phone. */
export async function closeNote(page: Page): Promise<void> {
  await page.locator(".note-sheet").getByRole("button", { name: /^(Close|Back to notes)$/ }).click();
  await expect(page.locator(".note-sheet")).toHaveCount(0);
}

/** A new note or list, written in the open note and closed. */
export async function writeNote(page: Page, note: { title?: string; text?: string; items?: string[] }): Promise<void> {
  await page.getByRole("button", { name: note.items ? "New list" : "New note", exact: true }).click();
  const sheet = page.locator(".note-sheet");
  await expect(sheet).toBeVisible();
  if (note.title) await sheet.getByRole("textbox", { name: "Title" }).fill(note.title);
  if (note.text) {
    await sheet.getByRole("textbox", { name: "Note text" }).click();
    await page.keyboard.type(note.text);
  }
  for (const item of note.items ?? []) {
    await sheet.getByRole("textbox", { name: "Add to the list" }).fill(item);
    await page.keyboard.press("Enter");
    await expect(line(sheet, item)).toBeVisible();
  }
  await closeNote(page);
}

/** A line to tick, by its words. */
export const line = (where: Page | Locator, words: string): Locator => where.getByRole("checkbox", { name: words, exact: true });

/** Something from the menu in the corner of the open note. */
export async function pick(page: Page, ...path: (string | RegExp)[]): Promise<void> {
  await page.locator(".note-sheet").getByRole("button", { name: "More", exact: true }).click();
  for (const name of path) await page.getByRole("menuitem", { name }).or(page.getByRole("menuitemradio", { name })).click();
}

/** A place from the menu of Notes itself: Reminders, Archive, Trash. */
export async function goTo(page: Page, name: "Reminders" | "Archive" | "Trash"): Promise<void> {
  await page.getByRole("button", { name: "Notes menu" }).click();
  await page.getByRole("menuitem", { name }).click();
}

export async function scan(page: Page, what: string, include?: string): Promise<string[]> {
  await page.mouse.move(0, 0);
  let b = new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]);
  if (include) b = b.include(include);
  const { violations } = await b.analyze();
  const accent = (await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--accent"))).trim().toLowerCase();
  return violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    // The accent buttons' contrast is the app's brand colour, tracked on its own.
    .map((v) => (v.id === "color-contrast" ? { ...v, nodes: v.nodes.filter((n) => !n.any.some((c) => c.message.includes(`background color: ${accent}`))) } : v))
    .filter((v) => v.nodes.length)
    .map((v) => `${what}: ${v.id} (${v.impact}) — ${v.help} — ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
}

