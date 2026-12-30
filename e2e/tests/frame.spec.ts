import AxeBuilder from "@axe-core/playwright";

import { allApps, box, dock, expect, ready, stamp, test } from "../fixtures";
import { bearer, call } from "../lib/home";

/** Promptly's frame, "Board and dock": the board under everything, an app
 *  growing out of its tile, the dock that never covers anything, and the one
 *  box to find, ask or do. */

test.describe("the frame", () => {
  test("an app opens over the board, and Back, Escape or the button bring the board back", async ({ alice: page }) => {
    await page.goto("/today");
    await ready(page);
    const board = page.getByRole("main", { name: "Your board" });
    await expect(board).toBeVisible();
    await expect(dock(page).getByRole("link", { name: "Board" })).toHaveAttribute("aria-current", "page");

    await (await allApps(page)).getByRole("link", { name: "Files", exact: true }).click();
    await expect(page).toHaveURL(/\/files$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/today$/);
    await expect(board).toBeVisible();
    await page.goForward();
    await expect(page).toHaveURL(/\/files$/);
    await page.getByRole("button", { name: "Back to the board" }).first().click();
    await expect(page).toHaveURL(/\/today$/);
    await expect(board).toBeVisible();
  });

  test("a page ends above the dock; a document has all the room, and the dock comes when asked", async ({ alice: page }) => {
    for (const size of [{ width: 1366, height: 860 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(size);
      for (const path of ["/files", "/tasks", "/calendar", "/chat"]) {
        await page.goto(path);
        await ready(page);
        const bar = (await dock(page).boundingBox())!;
        const sheet = (await page.locator(".fr-page").boundingBox())!;
        expect(sheet.y + sheet.height, `${path} at ${size.width}`).toBeLessThanOrEqual(bar.y);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), path).toBeLessThanOrEqual(0);
      }
    }
    await page.setViewportSize({ width: 1366, height: 860 });
    const made = await call(page, await bearer(page), "POST", "/files/office", { kind: "sheet", title: `E2E room ${stamp}` });
    await page.goto(`/files/sheet/${(await made.json()).id}`);
    await expect(page.locator(".fortune-name-box")).toBeVisible({ timeout: 20_000 });
    const handle = page.getByRole("button", { name: "Show the dock" });
    await expect(handle).toBeVisible();
    // Off the screen: not there for a screen reader or the Tab key either.
    await expect(dock(page)).toHaveCount(0);
    await handle.focus();
    await page.keyboard.press("Enter");
    await expect(dock(page)).toBeInViewport();
  });

  test("the dock is as wide on every page, and its icons stay where they are", async ({ alice: page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // A new person has no Tasks yet.
    expect((await call(page, await bearer(page), "POST", "/items/store/tasks")).ok()).toBe(true);
    const places = async (path: string) => {
      await page.goto(path);
      await ready(page);
      const at = async (role: "link" | "button", name: RegExp) => Math.round((await dock(page).getByRole(role, { name }).boundingBox())!.x);
      // Tasks is kept in a file, and comes a moment after the rest.
      await expect(dock(page).getByRole("link", { name: /^Tasks/ })).toBeVisible({ timeout: 20_000 });
      return { wide: Math.round((await dock(page).boundingBox())!.width), board: await at("link", /^Board/), calendar: await at("link", /^Calendar/), all: await at("button", /^All apps/) };
    };
    const first = await places("/today");
    // A page with a box of its own, and an app that isn't kept in the dock.
    for (const path of ["/chat", "/porch", "/clock", "/calendar"]) expect(await places(path), path).toEqual(first);
    // The vault draws its dock itself.
    await page.goto("/passwords");
    await expect(dock(page).getByRole("link", { name: /^Tasks/ })).toBeVisible({ timeout: 20_000 });
    expect(Math.round((await dock(page).boundingBox())!.width), "/passwords").toBe(first.wide);
  });

  test("all apps opens right above its button", async ({ alice: page }) => {
    for (const size of [{ width: 1600, height: 900 }, { width: 820, height: 640 }]) {
      await page.setViewportSize(size);
      await page.goto("/files");
      await ready(page);
      const sheet = await allApps(page);
      const button = (await dock(page).getByRole("button", { name: /^All apps/ }).boundingBox())!;
      const top = (await dock(page).boundingBox())!.y;
      await expect
        .poll(async () => {
          const b = (await sheet.boundingBox())!;
          return Math.abs(b.x + b.width - button.x - button.width) < 2 && b.y > 0 && b.x > 0 && b.y + b.height < top && b.y + b.height > top - 20;
        })
        .toBe(true);
      await page.keyboard.press("Escape");
      await expect(sheet).toHaveCount(0);
    }
  });

  test("the box finds, opens, does, and asks", async ({ alice: page }) => {
    await page.goto("/today");
    await ready(page);
    // Something it knows by name: Enter opens it.
    let found = await box(page, "calen");
    await expect(found.getByRole("option", { name: /^Calendar/ }).first()).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/calendar/);

    // A question: Enter asks it, in the Ask panel beside the page.
    const question = `what is a quokka ${stamp}?`;
    found = await box(page, question);
    await expect(found.getByRole("option", { name: /^Ask “/ })).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("complementary", { name: "Ask", exact: true }).getByText(question).first()).toBeVisible({ timeout: 20_000 });
    await expect(page).toHaveURL(/\/calendar/);

    // Escape closes it.
    await box(page, "x");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Ask or find anything" })).toHaveCount(0);
  });

  test("names or only icons, and a right click takes an app off", async ({ alice: page }) => {
    await page.goto("/files");
    await ready(page);
    const icon = dock(page).getByRole("link", { name: /^Calendar/ });
    // Kept there first, whatever an earlier run left.
    await dock(page).getByRole("button", { name: /^All apps/ }).click();
    const sheet = page.getByRole("dialog", { name: "All apps" });
    await sheet.getByRole("button", { name: "Get and arrange apps" }).click();
    await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
    const keep = page.getByRole("button", { name: "Keep Calendar in the dock" });
    if (await keep.count()) await keep.click();
    await page.goto("/files");
    await ready(page);
    await expect(icon).toBeVisible();
    await icon.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Take off the dock" }).click();
    await expect(icon).toHaveCount(0);
    await page.goto("/apps");
    await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
    await page.getByRole("button", { name: "Keep Calendar in the dock" }).click();
    await expect(icon).toBeVisible();
  });

  test("the board, the apps and the box have no accessibility problems, light and dark", async ({ alice: page }) => {
    test.setTimeout(120_000);
    const bad: string[] = [];
    const scan = async (what: string) => {
      await page.waitForTimeout(600);
      const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      for (const v of violations.filter((x) => x.impact === "serious" || x.impact === "critical"))
        for (const n of v.nodes) {
          // White on the brand's own orange, and on people's colours: known.
          if (v.id === "color-contrast" && /data-variant="primary"|ui-count|avatar/i.test(n.html)) continue;
          bad.push(`${what}: ${v.id} — ${n.target.join(" ")} — ${n.html.slice(0, 160)}`);
        }
    };
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      for (const width of [1366, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await page.goto("/today");
        await ready(page);
        await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), colorScheme === "dark");
        await scan(`board ${width} ${colorScheme}`);
        await allApps(page);
        await scan(`all apps ${width} ${colorScheme}`);
        await page.keyboard.press("Escape");
        await box(page, "tasks");
        await scan(`box ${width} ${colorScheme}`);
        await page.keyboard.press("Escape");
      }
    }
    expect(bad, bad.join("\n")).toEqual([]);
  });
});
