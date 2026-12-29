import path from "node:path";

import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";

import { dock, expect, ready, stamp, test } from "../fixtures";
import { seriousFindings } from "../lib/axe";
import { E2E_ROOT, readRun } from "../lib/stack";

/** Study, one thing at a time. The fake model (e2e/mock-llm/study.py) writes
 *  small courses that are the same every time, and its right answers are
 *  known, so these flows are too. */

const SHOTS = path.join(E2E_ROOT, "..", "docs", "study-shots");
const shot = (page: Page, name: string) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });

/** Serious accessibility findings on the screen that is showing. */
async function scan(page: Page, what: string): Promise<void> {
  await page.mouse.move(0, 0);
  await expect(page.locator(".study").first()).toBeVisible();
  // Let things finish arriving: a colour halfway through a fade isn't the colour.
  await page.evaluate(() => {
    const ending = document.getAnimations().filter((a) => Number.isFinite(Number(a.effect?.getComputedTiming().endTime)));
    return Promise.race([Promise.all(ending.map((a) => a.finished.catch(() => undefined))), new Promise((r) => setTimeout(r, 2000))]).then(() => undefined);
  });
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).include(".study").analyze();
  const found = await seriousFindings(page, what, violations);
  expect(found, found.join("\n")).toEqual([]);
}

const noSideways = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);

async function bearer(page: Page): Promise<string> {
  const seen = page.waitForRequest((r) => !!r.headers()["authorization"] && r.url().includes("/api/"));
  await page.goto("/study");
  return (await seen).headers()["authorization"];
}

/** The teacher is the fake model for the length of a test. */
async function withTeacher(admin: Page, body: () => Promise<void>, model = "e2e-mock-chat"): Promise<void> {
  const headers = { Authorization: await bearer(admin) };
  const set = await admin.request.patch("/api/admin/app-settings", { headers, data: { study_provider_id: readRun().provider_id, study_model_id: model } });
  expect(set.ok(), await set.text()).toBeTruthy();
  try {
    await body();
  } finally {
    await admin.request.patch("/api/admin/app-settings", { headers, data: { study_provider_id: null, study_model_id: null } });
  }
}

/** Types what to learn, answers the two questions, and waits for the plan. Returns the course's id. */
async function begin(page: Page, title: string): Promise<string> {
  await page.goto("/study");
  await ready(page);
  await page.getByTestId("study-learn").fill(title);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("study-title")).toHaveValue(title);
  await page.getByRole("button", { name: "I'm curious" }).click();
  await page.getByRole("button", { name: "Nothing yet" }).click();
  await page.getByTestId("study-create").click();
  await expect(page.getByTestId("study-go").or(page.getByTestId("study-step")).first()).toBeVisible({ timeout: 40_000 });
  return page.url().match(/study\/([0-9a-f-]{36})/)![1];
}

const card = (page: Page): Locator => page.getByTestId("study-step");
const says = (page: Page): Locator => page.getByTestId("study-says");
/** The step on screen, or null when the lesson is over. */
async function kindNow(page: Page): Promise<string | null> {
  await expect(card(page).or(page.getByTestId("study-finish")).first()).toBeVisible({ timeout: 30_000 });
  return (await card(page).count()) ? card(page).getAttribute("data-kind") : null;
}

/** Presses Next, and waits for what comes. */
async function onward(page: Page): Promise<void> {
  const before = await card(page).innerText();
  await page.getByTestId("study-next").click();
  await expect(async () => expect((await card(page).count()) ? await card(page).innerText() : "").not.toBe(before)).toPass({ timeout: 30_000 });
}

/** On to the next one, whichever way this one ends. */
async function pass(page: Page): Promise<void> {
  const kind = await kindNow(page);
  if (kind !== "explain" && !(await says(page).count())) {
    if (kind === "do_it") await page.getByTestId("study-went-easy").click();
    else await page.getByRole("button", { name: "I don't know" }).click();
    await expect(says(page)).toBeVisible({ timeout: 30_000 });
  }
  await onward(page);
}

/** Goes through steps until one of these kinds is there. */
async function until(page: Page, ...kinds: string[]): Promise<string> {
  for (let i = 0; i < 30; i++) {
    const kind = await kindNow(page);
    if (kind === null) {
      await page.getByRole("button", { name: /^One more/ }).click();
      await expect(page.getByTestId("study-finish")).toHaveCount(0, { timeout: 30_000 });
    } else if (kinds.includes(kind) && !(await says(page).count())) return kind;
    else await pass(page);
  }
  throw new Error(`none of ${kinds.join(", ")} came`);
}

test.describe("study", () => {
  test("something new in a minute: two questions, a plan, and a lesson that fills the screen", async ({ alice: page, dana }) => {
    test.setTimeout(180_000);
    await withTeacher(dana, async () => {
      const id = await begin(page, `Tides ${stamp}`);
      await page.goto(`/study/${id}`);
      await expect(page.getByTestId("study-course")).toBeVisible();
      await expect(page.getByTestId("study-idea").first()).toContainText("Say what pulls the sea");
      await scan(page, "course");
      await page.getByTestId("study-go").click();
      await expect(card(page)).toBeVisible({ timeout: 30_000 });
      // The dock steps aside, and the teacher waits behind one button.
      await expect(dock(page)).not.toBeInViewport();
      await expect(page.getByTestId("study-teacher")).toHaveCount(0);

      // It begins with something to try. A miss gets a nudge, without the answer.
      expect(await kindNow(page)).toBe("predict");
      await until(page, "mcq");
      await scan(page, "a question");
      await page.getByTestId("study-option").filter({ hasText: "pushes the moon" }).click();
      await expect(says(page)).toContainText("doing the pulling", { timeout: 30_000 });
      await expect(page.getByTestId("study-next")).toHaveCount(0);
      await page.getByTestId("study-again").click();
      await page.getByTestId("study-option").filter({ hasText: "pulls the sea towards" }).click();
      await expect(page.getByTestId("study-next")).toBeVisible({ timeout: 30_000 });
      await onward(page);

      // Closing the page in the middle loses nothing.
      await expect(card(page)).toBeVisible();
      const here = await card(page).innerText();
      await page.reload();
      await expect(card(page)).toBeVisible({ timeout: 30_000 });
      expect(await card(page).innerText()).toBe(here);

      // The teacher, asked, and closed again.
      await page.getByTestId("study-ask").click();
      const teacher = page.getByTestId("study-teacher");
      await teacher.getByRole("textbox").fill("This is too fast for me");
      await page.keyboard.press("Enter");
      await expect(teacher).toContainText("slow down", { timeout: 30_000 });
      await scan(page, "teacher");
      await page.keyboard.press("Escape");

      for (let i = 0; i < 25 && (await kindNow(page)) !== null; i++) await pass(page);
      await expect(page.getByTestId("study-finish")).toBeVisible();
      await scan(page, "finish");
      await page.getByRole("button", { name: "Keep it as a page in Notes" }).click();
      await expect(page.getByRole("link", { name: /Open it in Notes/ })).toBeVisible();
      await page.getByTestId("study-done").click();
      await expect(dock(page)).toBeInViewport();
    });
  });

  test("school maths: a number, bars to cut and a line to drag, by keyboard and on a phone", async ({ alice: page, dana }) => {
    test.setTimeout(240_000);
    await withTeacher(dana, async () => {
      const id = await begin(page, `Fractions ${stamp}`);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`/study/${id}/continue`);
      const seen = new Set<string>();
      for (let i = 0; i < 12 && seen.size < 3; i++) {
        const kind = await until(page, "bars", "number", "number_line");
        if (!seen.has(kind)) {
          seen.add(kind);
          await noSideways(page);
          await scan(page, kind);
          await shot(page, `phone-${kind}`);
          if (kind === "number_line") {
            const point = page.getByTestId("study-point");
            await point.focus();
            await page.keyboard.press("ArrowRight");
            await expect(point).toHaveAttribute("aria-valuetext", /\S/);
          } else if (await page.getByTestId("study-top").count()) {
            await page.getByTestId("study-top").fill("1");
            await page.getByTestId("study-bottom").fill("99");
          }
          await page.getByTestId("study-check").click();
          await expect(says(page)).toBeVisible({ timeout: 30_000 });
          if (await page.getByTestId("study-again").count()) {
            await page.getByTestId("study-again").click();
            await page.getByRole("button", { name: "Show me" }).click();
          }
          await expect(page.getByTestId("study-next")).toBeVisible({ timeout: 30_000 });
        }
        await pass(page);
      }
      expect([...seen].sort()).toEqual(["bars", "number", "number_line"]);
    });
  });

  test("say it and the plan changes; it can be undone, and it teaches from a file", async ({ bob: page, dana }) => {
    test.setTimeout(120_000);
    await withTeacher(dana, async () => {
      const id = await begin(page, `Tides wish ${stamp}`);
      await page.goto(`/study/${id}`);
      await expect(page.getByTestId("study-idea")).toHaveCount(3);
      const before = await page.getByTestId("study-idea").allInnerTexts();
      await page.getByTestId("study-wish").fill("Less about tables, more to do");
      await page.keyboard.press("Enter");
      const note = page.getByTestId("study-plan-note");
      await expect(note).toBeVisible({ timeout: 30_000 });
      await note.getByRole("button", { name: "Undo" }).click();
      await expect(async () => expect(await page.getByTestId("study-idea").allInnerTexts()).toEqual(before)).toPass({ timeout: 15_000 });

      await page.getByTestId("study-add-material").click();
      await page.getByTestId("study-material-file").setInputFiles({ name: "beach.txt", mimeType: "text/plain", buffer: Buffer.from("The tide at our beach comes in twice a day.\n".repeat(20)) });
      await expect(page.getByRole("dialog")).toContainText("beach.txt");
      await page.getByRole("dialog").getByRole("button", { name: "Add", exact: true }).click();
      await expect(page.getByTestId("study-source")).toContainText("beach.txt", { timeout: 30_000 });
    });
  });

  test("homework from a photo: one at a time, and the answer only after two real tries", async ({ bob: page, dana }) => {
    test.setTimeout(150_000);
    await withTeacher(dana, async () => {
      await page.goto("/study?photo=1");
      await ready(page);
      await page.getByTestId("study-photo-pick").setInputFiles({ name: "page.png", mimeType: "image/png", buffer: await page.screenshot() }); // the fake model reads the same six sums in any picture
      await page.getByTestId("study-photo-go").click();
      await expect(page.getByTestId("study-paper")).toBeVisible({ timeout: 40_000 });
      await scan(page, "a sheet");
      await page.getByTestId("study-with-me").click();
      const question = page.getByTestId("study-question");
      await expect(question).toBeVisible({ timeout: 30_000 });
      const answer = async (v: string) => {
        const [top, bottom] = v.split("/");
        if (await page.getByTestId("study-top").count()) {
          await page.getByTestId("study-top").fill(top);
          await page.getByTestId("study-bottom").fill(bottom);
        } else if (await page.getByTestId("study-text").count()) await page.getByTestId("study-text").fill(v);
        else await page.getByTestId("study-words").fill(v);
        await page.getByTestId("study-check").click();
        await expect(says(page)).toBeVisible({ timeout: 30_000 });
      };
      // One go is not two: no way to be shown yet.
      await answer("2/99");
      await expect(page.getByTestId("study-show")).toHaveCount(0);
      await page.getByTestId("study-look").click();
      await expect(says(page)).toContainText("I looked again", { timeout: 30_000 });
      await page.getByTestId("study-again").click();
      // Two goes within a moment of each other aren't two real ones.
      await page.waitForTimeout(6500);
      await answer("5/99");
      await page.getByTestId("study-show").click();
      await expect(page.getByTestId("study-way")).toBeVisible({ timeout: 30_000 });
      await scan(page, "the way");
    }, "e2e-mock-vision"); // reading a photo takes a model that sees
  });

  test("figures you can work, and code you can run, checked by the app", async ({ bob: page, dana }) => {
    test.setTimeout(300_000);
    await withTeacher(dana, async () => {
      const figures = await begin(page, `Tides figcheck ${stamp}`);
      await page.goto(`/study/${figures}/continue`);
      await until(page, "explore");
      await scan(page, "a figure");
      await expect(card(page).locator("[data-testid^='figure-']")).toBeVisible();

      // The runner arrives with a policy of its own: no origin, no network.
      const csp = (await page.request.get("/study-runner.html")).headers()["content-security-policy"] ?? "";
      expect(csp).toContain("sandbox allow-scripts");
      expect(csp).toContain("default-src 'none'");
      expect(csp).not.toContain("connect-src");
      const code = await begin(page, `Tides codecheck ${stamp}`);
      await page.goto(`/study/${code}/continue`);
      await until(page, "write_code");
      const [editor, run, result] = ["code-editor", "code-run", "code-result"].map((x) => page.getByTestId(x));
      await expect(card(page)).not.toContainText("mean + range / 2"); // the answer isn't on the page
      await editor.fill("function highWater(mean, range) {\n  return mean + range;\n}");
      await run.click();
      await expect(result.getByTestId("code-check-k1")).toHaveAttribute("data-pass", "false", { timeout: 20_000 });
      await editor.fill("function highWater(mean, range) {\n  while (true) {}\n}");
      await run.click();
      await expect(page.getByTestId("code-error")).toContainText("took too long", { timeout: 20_000 });
      await editor.fill("console.log([typeof fetch, typeof XMLHttpRequest, typeof WebSocket, typeof document, typeof localStorage, typeof importScripts, String(self.origin || location.origin)].join(' '));\nfunction highWater(mean, range) {\n  return mean + range / 2;\n}");
      await run.click();
      await expect(result.getByTestId("code-check-k1")).toHaveAttribute("data-pass", "true", { timeout: 20_000 });
      await expect(result).toContainText("undefined undefined undefined undefined undefined undefined null");
      await page.getByTestId("study-check").click();
      await expect(page.getByTestId("study-next")).toBeVisible({ timeout: 30_000 });
    });
  });

  test("a plan that can't be made is said, and can be tried again; a lesson that can't be written is a simpler one", async ({ bob: page, dana }) => {
    test.setTimeout(150_000);
    await withTeacher(dana, async () => {
      await page.goto("/study");
      await ready(page);
      await page.getByTestId("study-learn").fill(`Tides failcheck ${stamp}`);
      await page.keyboard.press("Enter");
      await page.getByTestId("study-create").click();
      await expect(page.getByRole("button", { name: /Try again/ })).toBeVisible({ timeout: 60_000 });
      const id = await begin(page, `Tides plaincheck ${stamp}`);
      await page.goto(`/study/${id}/continue`);
      await expect(card(page)).toBeVisible({ timeout: 60_000 });
      await pass(page);
    });
  });

  test("Study as its own app, its settings and a phone", async ({ alice: page }) => {
    const manifest = await page.request.get("/study.webmanifest");
    expect(manifest.ok()).toBeTruthy();
    expect((await manifest.json()).scope).toBe("/study/");
    await page.goto("/study?open=settings");
    await ready(page);
    await expect(page.getByTestId("study-at-home")).toBeVisible();
    await scan(page, "settings");
    await page.keyboard.press("Escape");
    await expect(dock(page)).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/study");
    await expect(page.getByTestId("study-learn")).toBeVisible();
    await noSideways(page);
    await scan(page, "home on a phone");
    await page.goto("/study/?source=android");
    await expect(page.getByTestId("study-learn")).toBeVisible({ timeout: 30_000 });
    await expect(dock(page)).toHaveCount(0);
    // The launch is remembered for the window: forget it so later tests see Promptly.
    await page.evaluate(() => sessionStorage.removeItem("promptly:launched-app"));
  });
});
