// Screenshots of the web map with "3D buildings" off and on, in docs/maps-shots/.
// Not a test. Needs a stack whose map is a real one (the stub has no buildings)
// and a run's sign-ins:
//
//   E2E_BASE_URL=http://localhost:8094 E2E_AUTH_DIR=../.stacks/m3d/e2e-auth \
//   MAPS_ROUTE=path/to/valhalla-route.json node tools-maps-3d-shots.mjs
//
// MAPS_ROUTE: a saved Valhalla /route answer, stood in for the router (a test
// stack has none). Without it the route shots are skipped.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "@playwright/test";

const here = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.E2E_BASE_URL ?? "http://localhost:8094";
const AUTH = process.env.E2E_AUTH_DIR ?? path.join(here, ".auth");
const OUT = path.resolve(here, "../docs/maps-shots");
fs.mkdirSync(OUT, { recursive: true });
// MAPS_SHOTS_PREFIX / MAPS_SHOTS_THEMES: another file name, or only "dark", for a retake.
const PREFIX = process.env.MAPS_SHOTS_PREFIX ?? "3d";
const THEMES = (process.env.MAPS_SHOTS_THEMES ?? "light,dark").split(",");

const trip = process.env.MAPS_ROUTE ? JSON.parse(fs.readFileSync(process.env.MAPS_ROUTE, "utf8")).trip : null;
const leg = trip?.legs?.[0];
const ends = trip?.locations?.map((l) => [l.lat, l.lon]);
// The city, close in (Sydney, George Street) and a low-rise suburb (Newtown).
const VIEWS = { city: { center: [151.2067, -33.8688], zoom: 16.2 }, suburb: { center: [151.1795, -33.8975], zoom: 16.4 } };

async function pass(browser, { name, viewport, theme, on }) {
  const context = await browser.newContext({ storageState: path.join(AUTH, "alice.json"), viewport, deviceScaleFactor: 2, hasTouch: viewport.width < 600, isMobile: viewport.width < 600 });
  await context.route("**/version.json*", (r) => r.abort());
  await context.addInitScript((t) => {
    localStorage.setItem("promptly.theme", JSON.stringify({ state: { theme: t }, version: 0 }));
    localStorage.setItem("promptly.maps.theme", t); // the map's own colours, which otherwise follow the sun
  }, theme);
  if (leg) {
    await context.route("**/api/maps/route", (r) =>
      r.fulfill({
        json: {
          order: [0, 1],
          routes: [{ km: trip.summary.length, seconds: trip.summary.time, toll: false, highway: false, ferry: false, via_name: "City Road", legs: [{ shape: leg.shape, km: trip.summary.length, seconds: trip.summary.time, steps: [] }] }],
        },
      }),
    );
  }
  const page = await context.newPage();
  const map = page.locator("[data-buildings3d]");
  const settle = async () => {
    await map.and(page.locator(`[data-buildings3d="${on ? "on" : "off"}"][data-drawn="yes"]`)).waitFor({ timeout: 40_000 });
    await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => undefined);
    await page.waitForTimeout(2500); // tiles drawn, the lean finished
  };
  const shot = async (what) => {
    await page.screenshot({ path: path.join(OUT, `${PREFIX}-${name}-${what}.png`) });
    console.log("shot", `${PREFIX}-${name}-${what}`);
  };

  // The choice itself, through the app's own switch (it's saved for this person).
  await page.goto(`${BASE}/maps`);
  await map.and(page.locator('[data-drawn="yes"]')).waitFor({ timeout: 40_000 });
  await page.getByRole("button", { name: "Map layers" }).click();
  const choice = page.getByRole("group", { name: "Map layers" }).getByRole("switch", { name: /3D buildings/ });
  if (((await choice.getAttribute("aria-checked")) === "true") !== on) {
    const saved = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().endsWith("/api/maps/look"));
    await choice.click();
    await saved;
  }
  await page.waitForTimeout(600);
  if (on && name.startsWith("desktop")) await shot("switch");

  for (const [where, view] of Object.entries(VIEWS)) {
    await page.evaluate((v) => localStorage.setItem("promptly.maps.view", JSON.stringify(v)), view);
    await page.goto(`${BASE}/maps`);
    await settle();
    await shot(where);
  }
  if (leg && ends) {
    await page.goto(`${BASE}/maps?route=${ends[0][0]},${ends[0][1]},Newtown;${ends[1][0]},${ends[1][1]},Broadway`);
    await settle();
    console.log("  pitch", await map.getAttribute("data-pitch"));
    await shot("route");
    // Close in along the route, still leaning: what the blocks look like beside it.
    const box = await map.boundingBox();
    if (on && box) {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      for (let i = 0; i < 8; i++) {
        await page.mouse.wheel(0, -400);
        await page.waitForTimeout(350);
      }
      await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => undefined);
      await page.waitForTimeout(2500);
      await shot("route-close");
    }
  }
  await context.close();
}

const browser = await chromium.launch();
try {
  for (const theme of THEMES) {
    for (const [size, viewport] of [["desktop", { width: 1280, height: 800 }], ["phone", { width: 390, height: 844 }]]) {
      for (const on of [false, true]) await pass(browser, { name: `${size}-${theme}-${on ? "on" : "off"}`, viewport, theme, on });
    }
  }
  // Leave the choice as a new person has it.
  const context = await browser.newContext({ storageState: path.join(AUTH, "alice.json") });
  const page = await context.newPage();
  const seen = page.waitForRequest((r) => !!r.headers()["authorization"] && r.url().includes("/api/"));
  await page.goto(`${BASE}/maps`);
  const auth = (await seen).headers()["authorization"];
  await page.request.put(`${BASE}/api/maps/look`, { headers: { Authorization: auth }, data: { buildings_3d: false } });
  await context.close();
} finally {
  await browser.close();
}
