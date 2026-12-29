// The settings for calls (Settings, Calls): Promptly's terracotta for sliders,
// switches and what's chosen, grey for the keyboard's ring, and push to talk
// saying what to do in a game.
//
// Needs the calls service in the stack (scripts/stack.sh up <name> --with
// calls); skipped without it.
import { seriousFindings } from "../lib/axe";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { writeSpeechWav } from "../lib/speech";
import { BACKEND } from "../lib/stack";

const speech = writeSpeechWav(path.join(os.tmpdir(), "promptly-e2e-voice-speech.wav"), 30);
test.use({
  channel: "chrome",
  launchOptions: {
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      `--use-file-for-fake-audio-capture=${speech}`,
      "--autoplay-policy=no-user-gesture-required",
    ],
  },
});
test.describe.configure({ mode: "serial" });

const GREY = "rgba\\((26, 26, 25|245, 245, 244), 0\\.\\d+\\)"; // --highlight, --ring: lines around what is chosen or has the keyboard
const TERRACOTTA_STRONG = "rgb(217, 119, 87)"; // --accent-strong: fills with white text; the brand colour itself since v0.38.1

function py(script: string): string {
  return execFileSync("docker", ["exec", "-i", BACKEND, "python", "-"], { input: script, encoding: "utf8" });
}

function voiceOn(on: boolean): void {
  py(`
import asyncio
import app.db_models  # noqa: F401
from app.database import SessionLocal
from app.app_settings.models import AppSettings, SINGLETON_APP_SETTINGS_ID
async def main():
    async with SessionLocal() as db:
        row = await db.get(AppSettings, SINGLETON_APP_SETTINGS_ID)
        row.calls_enabled = ${on ? "True" : "False"}
        row.calls_group_ids = None
        await db.commit()
asyncio.run(main())
`);
}

function livekitRunning(): boolean {
  try {
    const out = execFileSync("docker", ["exec", BACKEND, "python", "-c", "import socket; socket.getaddrinfo('livekit', 7880); print('yes')"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out.includes("yes");
  } catch {
    return false;
  }
}

async function bearer(page: Page): Promise<string> {
  const seen = page.waitForRequest((r) => !!r.headers()["authorization"] && r.url().includes("/api/"));
  await page.goto("/rooms/");
  return (await seen).headers()["authorization"];
}

async function prefs(page: Page, auth: string, extra: Record<string, unknown> = {}) {
  const r = await page.request.patch("/api/auth/me/preferences", {
    headers: { Authorization: auth },
    data: { voice: { noise: "enhanced", input_mode: "vad", auto_sensitivity: true, sounds: false, tips_seen: true, input_volume: 100, output_volume: 100, ...extra } },
  });
  expect(r.ok()).toBe(true);
}

test.describe("settings for calls", () => {
  test.beforeAll(() => {
    test.skip(!livekitRunning(), "this stack has no calls service (--with calls)");
    voiceOn(true);
  });

  test.afterAll(() => {
    try {
      voiceOn(false);
    } catch {
      /* the stack went away */
    }
  });

  test("they use Promptly's accent, and push to talk points games at voice activity", async ({ alice }) => {
    test.setTimeout(120_000);
    const auth = await bearer(alice);
    await prefs(alice, auth);
    await alice.goto("/settings/apps/calls");
    const sheet = alice.getByTestId("voice-settings");
    await expect(sheet).toBeVisible();
    // Terracotta controls.
    // Loudness, noise and echo are for the few who want them: under More.
    await sheet.getByRole("button", { name: "More", exact: true }).click();
    const slider = sheet.getByRole("slider", { name: /You, for others/ });
    await expect(slider).toBeVisible();
    expect((await slider.evaluate((el) => getComputedStyle(el).getPropertyValue("--accent"))).trim().toLowerCase()).toBe("#d97757");
    const toggle = sheet.getByRole("switch", { name: "Take out echo" });
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(await toggle.locator(".ui-toggle-track").evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(TERRACOTTA_STRONG);
    await expect(sheet.getByRole("radio", { name: "Well" })).toBeVisible();

    // Push to talk: the honest line stays, and the tip offers voice
    // activity for games. Keyboard focus rings are the grey one.
    const ptt = sheet.getByRole("radio", { name: "While you hold a key" });
    await ptt.click();
    await expect(ptt).toHaveAttribute("aria-checked", "true");
    await expect(sheet).toContainText("Works only while Promptly is in front");
    await expect(sheet.getByTestId("ptt-game-tip")).toContainText("be heard when you talk");
    await sheet.getByRole("radio", { name: "When you talk" }).focus();
    await alice.keyboard.press("Tab");
    await expect(ptt).toBeFocused();
    // (After the ring's transition.)
    await expect.poll(() => ptt.evaluate((el) => { const c = getComputedStyle(el); return `${c.outlineStyle} ${c.outlineWidth} ${c.outlineColor}`; })).toMatch(new RegExp(`^solid 2px ${GREY}`));
    // First the words in the tip that lead to the other choice, then the key.
    await alice.keyboard.press("Tab");
    await expect(sheet.getByTestId("use-voice-activity")).toBeFocused();
    await alice.keyboard.press("Tab");
    const keybind = sheet.getByTestId("ptt-keybind");
    await expect(keybind).toBeFocused();
    await expect.poll(() => keybind.evaluate((el) => getComputedStyle(el).boxShadow)).toMatch(new RegExp(`^${GREY} 0px 0px 0px`));

    // Contrast and labels in the sheet (serious / critical only), the
    // terracotta Let's check button included.
    const { violations } = await new AxeBuilder({ page: alice }).include('[data-testid="voice-settings"]').withTags(["wcag2a", "wcag2aa"]).analyze();
    // (White on the brand terracotta is tracked on its own: lib/axe.ts.)
    expect(await seriousFindings(alice, "voice settings", violations)).toEqual([]);

    await sheet.getByTestId("use-voice-activity").click();
    await expect(sheet.getByRole("radio", { name: "When you talk" })).toHaveAttribute("aria-checked", "true");
    await expect(sheet.getByTestId("ptt-game-tip")).toHaveCount(0);
    await expect
      .poll(async () => (await (await alice.request.get("/api/auth/me", { headers: { Authorization: auth } })).json()).settings?.voice?.input_mode)
      .toBe("vad");
  });
});
