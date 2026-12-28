// What the home-* specs share: signing requests, switching Home on, letting
// alice connect something on the stack's own network, and a home that's gone
// again afterwards. They need a stack whose backend may switch the pretend
// house: `HOME_ONLY_ENTITIES=all scripts/stack.sh up <name> ...`.
import fs from "node:fs";
import path from "node:path";

import { expect, type APIResponse, type Locator, type Page } from "@playwright/test";

import { TOKEN, type FakeHA } from "./fakeHA";
import { readRun } from "./stack";

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export type HomeJson = { id: string; name: string; role: string; boxes: { id: string; online: boolean; trouble: string | null }[]; members: { id: string; username: string; role: string }[]; shows: { rooms: Record<string, Record<string, unknown>>; home: Record<string, unknown> } };

export async function bearer(page: Page): Promise<string> {
  const seen = page.waitForRequest((r) => !!r.headers()["authorization"] && r.url().includes("/api/"));
  await page.goto("/files");
  return (await seen).headers()["authorization"];
}
/** The whole suite comes from one address: a "too many requests" is waited out. */
export async function call(page: Page, auth: string, method: Method, url: string, data?: unknown): Promise<APIResponse> {
  for (let tries = 0; ; tries++) {
    const r = await page.request.fetch(`/api${url}`, { method, headers: { Authorization: auth }, data });
    if (r.status() !== 429 || tries >= 6) return r;
    await page.waitForTimeout(1500);
  }
}

export class HomeTest {
  private constructor(
    readonly alice: Page,
    readonly dana: Page,
    readonly aAuth: string,
    readonly dAuth: string,
    private before: boolean,
  ) {}
  homeId = "";
  boxId = "";

  static async start(alice: Page, dana: Page): Promise<HomeTest> {
    const [aAuth, dAuth] = [await bearer(alice), await bearer(dana)];
    const before = (await (await call(dana, dAuth, "GET", "/admin/home/settings")).json()).enabled === true;
    const t = new HomeTest(alice, dana, aAuth, dAuth, before);
    expect((await t.admin("PATCH", "/admin/home/settings", { enabled: true })).ok()).toBe(true);
    await t.near(true);
    await t.clear(); // an earlier run that stopped halfway
    return t;
  }
  admin = (m: Method, url: string, data?: unknown) => call(this.dana, this.dAuth, m, url, data);
  api = (m: Method, url: string, data?: unknown) => call(this.alice, this.aAuth, m, url, data);
  /** Whether alice may connect an address on the server's own network. */
  async near(on: boolean) {
    const r = await this.admin("PATCH", `/admin/users/${readRun().users.alice.id}`, { can_reach_private_network: on });
    expect(r.ok(), await r.text()).toBe(true);
  }
  async homes(): Promise<HomeJson[]> {
    return (await (await this.api("GET", "/home")).json()).homes ?? [];
  }
  async home(): Promise<HomeJson> {
    return (await this.homes()).find((h) => h.id === this.homeId)!;
  }
  private async clear() {
    for (const h of await this.homes()) if (h.role === "owner") await this.api("DELETE", `/home/${h.id}`);
  }
  /** Connected through the API, for the specs that are about something else. */
  async connect(ha: FakeHA, name = "E2E home") {
    const r = await this.api("POST", "/home/connect", { address: await ha.up(), token: TOKEN });
    expect(r.ok(), await r.text()).toBe(true);
    ({ home_id: this.homeId, box_id: this.boxId } = await r.json());
    await this.api("PATCH", `/home/${this.homeId}`, { name });
    await expect.poll(async () => (await this.home()).boxes[0]?.online, { timeout: 20_000 }).toBe(true);
  }
  async end(ha: FakeHA | null) {
    await this.clear();
    await ha?.down();
    await this.near(false);
    await this.admin("PATCH", "/admin/home/settings", { enabled: this.before });
  }
}

/** Press and keep pressing, as a finger does. */
export async function hold(page: Page, at: Locator, ms: number) {
  await at.scrollIntoViewIfNeeded();
  const b = (await at.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(ms);
  await page.mouse.up();
}

/** Pictures for a person to look at, when SHOTS_DIR says where (never part of pass or fail). */
export async function shot(page: Page, name: string, fullPage = false) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage });
}
