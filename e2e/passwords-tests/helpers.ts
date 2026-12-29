// Fresh throwaway users on the isolated stack, signed in by a minted refresh cookie.
// The vault password flow goes through the real UI.
import { execFileSync } from "node:child_process";

import { type Browser, type BrowserContext, expect, type Locator, type Page, test } from "@playwright/test";

export const BACKEND = process.env.PW_BACKEND ?? "PromptlyPw-Backend";
export const BASE = process.env.PW_E2E_URL ?? "http://localhost:8092";

const SEED = `
import asyncio, json, os, secrets, uuid
import app.db_models
from app.auth.models import User
from app.auth.utils import create_refresh_token, create_access_token, hash_password
from app.database import SessionLocal

async def main():
    out = []
    async with SessionLocal() as db:
        for tag in os.environ["PW_USERS"].split(","):
            s = uuid.uuid4().hex[:10]
            password = "E2e-" + secrets.token_urlsafe(16) + "!9"
            u = User(email=f"pw-e2e-{tag}-{s}@example.com", username=f"pwe2e{tag}{s}", password_hash=hash_password(password), role=os.environ.get("PW_ROLE", "user"),
                     # Already welcomed: the first-sign-in dialog would sit over every main-app page.
                     settings={"features_chosen": True})
            db.add(u)
            await db.flush()
            out.append({"tag": tag, "id": str(u.id), "username": u.username, "password": password,
                        "refresh": create_refresh_token(u.id, token_version=u.token_version),
                        "access": create_access_token(u.id, token_version=u.token_version)})
        await db.commit()
    print("PW_RESULT " + json.dumps(out))

asyncio.run(main())
`;


const PRUNE = `
import asyncio
import app.db_models
from sqlalchemy import text
from app.database import SessionLocal

async def main():
    async with SessionLocal() as db:
        r = await db.execute(text("DELETE FROM users WHERE email LIKE 'pw-%@example.com' AND created_at < now() - interval '2 hours'"))
        await db.commit()
        print("PW_PRUNED", r.rowcount)

asyncio.run(main())
`;

/**
 * Clears out the throwaway users earlier runs left on the isolated stack (every
 * suite names them pw-...@example.com). They used to pile up for good, and past
 * 2,000 of them the "share with" list, which stops at 2,000 names, no longer
 * held the people a test had just made. Only ones older than two hours go, so
 * a run that's still going keeps its own.
 */
export function pruneOldUsers(): void {
  try {
    execFileSync("docker", ["exec", "-i", BACKEND, "python", "-"], { input: PRUNE, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
  } catch {
    // A stack that can't prune still runs the tests.
  }
}

export type User = { tag: string; id: string; username: string; password: string; refresh: string; access: string };

export function makeUsers(tags: string[], role = "user"): User[] {
  const out = execFileSync("docker", ["exec", "-i", "-e", `PW_USERS=${tags.join(",")}`, "-e", `PW_ROLE=${role}`, BACKEND, "python", "-"], {
    input: SEED,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
  });
  const line = out.split(/\r?\n/).find((l) => l.startsWith("PW_RESULT "));
  if (!line) throw new Error(out);
  return JSON.parse(line.slice("PW_RESULT ".length));
}

/** The test that last signed someone in: see ``signedIn``. */
let signingIn = "";

export async function signedIn(browser: Browser, user: User, opts: Parameters<Browser["newContext"]>[0] = {}): Promise<BrowserContext> {
  // Most tests here leave their windows open, and one browser serves the whole
  // run. By the middle of it a dozen vaults were still open and syncing behind
  // the test in hand: Chromium shrugged, Firefox slowed until clicks timed out.
  // So the first sign-in of each test closes whatever earlier tests left.
  const now = test.info().testId;
  if (now !== signingIn) {
    signingIn = now;
    for (const left of browser.contexts()) await left.close().catch(() => undefined);
  }
  const host = new URL(BASE).hostname;
  return browser.newContext({
    ...opts,
    storageState: {
      cookies: [
        { name: "promptly_refresh", value: user.refresh, domain: host, path: "/api/auth", expires: Math.floor(Date.now() / 1000) + 86400, httpOnly: true, secure: false, sameSite: "Strict" },
      ],
      origins: [],
    },
  });
}

export const MASTER = "correct horse battery staple 7!";

/** The vault's own places are there: it's open, at any width and in either layout. */
export async function opened(page: Page, timeout = 30_000): Promise<void> {
  await expect(page.getByRole("tablist", { name: "Passwords" }).or(page.getByRole("navigation", { name: "Passwords", exact: true })).or(page.getByTestId("wallet")).first()).toBeVisible({ timeout });
}

/** Up to the recovery sheet: what it is, and a vault password. Gives the Secret Key. */
export async function choosePassword(page: Page, master = MASTER): Promise<string> {
  await page.getByText("I understand").click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("New vault password").fill(master);
  await page.getByLabel("Type it again").fill(master);
  await page.getByRole("button", { name: "Make my vault" }).click();
  const key = page.getByTestId("secret-key");
  await expect(key).toBeVisible({ timeout: 30_000 });
  return (await key.textContent())!.trim();
}

/** The sheet saved, and its last group typed. */
export async function proveSheet(page: Page | Locator, secret: string): Promise<void> {
  await page.getByRole("button", { name: "Save my recovery sheet" }).click();
  await page.getByRole("button", { name: "It's somewhere safe" }).click();
  await page.getByLabel("Last group of your Secret Key").fill(secret.slice(secret.lastIndexOf("-") + 1));
  await page.getByRole("button", { name: "Done", exact: true }).click();
}

export async function onboard(page: Page, master = MASTER): Promise<string> {
  await page.goto("/passwords");
  const secret = await choosePassword(page, master);
  await proveSheet(page, secret);
  await page.getByRole("button", { name: "Open my vault" }).click();
  await opened(page);
  return secret;
}

/** To a place in the vault by its address, as a link or a bookmark goes there. */
export async function go(page: Page, route: string): Promise<void> {
  await page.evaluate((r) => { location.hash = `#/${r}`; }, route);
}

/** The line of an entry in the list, the part that opens it. */
export const row = (page: Page, title: string | RegExp): Locator => page.getByRole("list", { name: "Items" }).locator(".pw-row-open").filter({ hasText: title });

/** Everything here is on the server, and everything there is here. */
export async function synced(page: Page): Promise<void> {
  // What's in the making (a save's own sync) first, then one from start to end.
  await page.waitForTimeout(400);
  const done = page.waitForResponse((r) => /\/api\/passwords\/vaults\/[^/]+\/changes\?/.test(r.url()) && r.ok());
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await done;
  await page.waitForTimeout(300);
}

type Kind = "Login" | "Card" | "ID" | "Note" | "Wi-Fi" | "Bank account" | "Name and address" | "One-time code" | "API key" | "SSH key";

/** The sheet for something new, with its kind chosen. */
export async function newEntry(page: Page, kind: Kind = "Login"): Promise<Locator> {
  await page.getByRole("button", { name: "Add", exact: true }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toBeVisible();
  if (["Card", "ID", "Note"].includes(kind)) await sheet.getByRole("radiogroup", { name: "What to add" }).getByRole("radio", { name: kind, exact: true }).click();
  else if (kind !== "Login") {
    await sheet.getByRole("button", { name: "More kinds" }).click();
    await page.getByRole("menuitemradio", { name: kind }).click();
  }
  return sheet;
}

export async function addLogin(page: Page, fields: { title: string; username?: string; password?: string; url?: string; otp?: string }) {
  const sheet = await newEntry(page);
  await sheet.getByLabel("Website or app").fill(fields.title);
  await sheet.getByLabel("Username or email").fill(fields.username ?? "");
  // One is made for them; a test says what it wants, or none.
  await sheet.getByLabel("Password, made for you").fill(fields.password ?? "");
  if (fields.otp) {
    await sheet.getByRole("button", { name: "Add a code or a note" }).click();
    await sheet.getByLabel("One-time code").fill(fields.otp);
  }
  if (fields.url) {
    await sheet.getByRole("button", { name: "More choices" }).click();
    await sheet.getByLabel("Website 1", { exact: true }).fill(fields.url);
  }
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await row(page, fields.title).first().click();
  await expect(page.getByRole("article", { name: fields.title })).toBeVisible();
}

/** Something from the menu of the entry that's open. */
export async function fromMenu(page: Page, title: string, what: string): Promise<void> {
  await page.getByRole("button", { name: `More for ${title}` }).click();
  await page.getByRole("menuitem", { name: what }).click();
}

export async function unlock(page: Page, master = MASTER) {
  await page.getByLabel("Vault password").fill(master);
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await opened(page);
}

/** Wait for this page's service worker to be in control, so it can serve offline. */
export async function swReady(page: Page) {
  await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>((r) => {
        navigator.serviceWorker.addEventListener("controllerchange", () => r(), { once: true });
        reg.active?.postMessage({ type: "SKIP_WAITING" });
        setTimeout(r, 3000);
      });
    }
  });
}

/** A new device asks for the vault password alone when the server has its locked copy. This goes
 *  past that, to the other ways in, whichever of the two screens comes. */
export async function otherWaysIn(page: Page, way: "Approve it from another device" | "Use my recovery sheet"): Promise<void> {
  const past = page.getByRole("button", { name: "Other ways" });
  const straight = page.getByRole("button", { name: way });
  await past.or(straight).first().waitFor();
  if (await past.isVisible()) await past.click();
  await straight.click();
}
