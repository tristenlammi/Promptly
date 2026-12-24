// Real Firefox through Selenium and geckodriver. Playwright's own Firefox build
// won't start on this machine (see passwords/DECISIONS.md), and it has no real
// add-on support anyway, so the Firefox side of the suite lives here.
import { execFileSync } from "node:child_process";
import http from "node:http";
import { Builder, By, until } from "selenium-webdriver";
import firefox from "selenium-webdriver/firefox.js";

export const BACKEND = process.env.PW_BACKEND ?? "PromptlyPw-Backend";
export const BASE = process.env.PW_E2E_URL ?? "http://localhost:8092";
export const MASTER = "correct horse battery staple 7!";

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
            u = User(email=f"pw-ff-{tag}-{s}@example.com", username=f"pwff{tag}{s}", password_hash=hash_password(password), role=os.environ.get("PW_ROLE", "user"),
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
export function pruneOldUsers() {
  try {
    execFileSync("docker", ["exec", "-i", BACKEND, "python", "-"], { input: PRUNE, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
  } catch {
    // A stack that can't prune still runs the tests.
  }
}

export function makeUsers(tags, role = "user") {
  const out = execFileSync("docker", ["exec", "-i", "-e", `PW_USERS=${tags.join(",")}`, "-e", `PW_ROLE=${role}`, BACKEND, "python", "-"], {
    input: SEED,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
  });
  const line = out.split(/\r?\n/).find((l) => l.startsWith("PW_RESULT "));
  if (!line) throw new Error(out);
  return JSON.parse(line.slice("PW_RESULT ".length));
}

export async function newFirefox({ headless = true, prefs = {} } = {}) {
  const options = new firefox.Options();
  if (headless) options.addArguments("-headless");
  options.setPreference("dom.serviceWorkers.testing.enabled", true);
  options.setPreference("browser.aboutConfig.showWarning", false);
  for (const [k, v] of Object.entries(prefs)) options.setPreference(k, v);
  // Needed for WebDriver to drive our own moz-extension:// pages.
  const service = new firefox.ServiceBuilder().addArguments("--allow-system-access");
  return new Builder().forBrowser("firefox").setFirefoxOptions(options).setFirefoxService(service).build();
}

/** A local pass-through to the stack that can be switched off, for real offline tests. */
export function startProxy(target = BASE) {
  const t = new URL(target);
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    const up = http.request({ host: t.hostname, port: t.port, path: req.url, method: req.method, headers: { ...req.headers, host: t.host } }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on("error", () => res.destroy());
    req.pipe(up);
  });
  server.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      resolve({
        url: `http://localhost:${port}`,
        port,
        off: () =>
          new Promise((r) => {
            server.close(() => r());
            for (const s of sockets) s.destroy();
          }),
        on: () => new Promise((r) => server.listen(port, "127.0.0.1", () => r())),
      });
    }),
  );
}

export async function signIn(driver, user, base = BASE) {
  await driver.get(`${base}/favicon.png`);
  await driver.manage().addCookie({ name: "promptly_refresh", value: user.refresh, path: "/api/auth", httpOnly: true, sameSite: "Strict" });
}

export const byText = (text, tag = "*") => By.xpath(`//${tag}[contains(normalize-space(.), ${JSON.stringify(text)})]`);
export const button = (text) => By.xpath(`//button[normalize-space(.)=${JSON.stringify(text)} or @aria-label=${JSON.stringify(text)}]`);
export const labelled = (text) => By.xpath(`//label[.//span[normalize-space(.)=${JSON.stringify(text)}]]//*[self::input or self::textarea or self::select]`);

export async function see(driver, locator, timeout = 30000) {
  const el = await driver.wait(until.elementLocated(locator), timeout);
  await driver.wait(until.elementIsVisible(el), timeout);
  return el;
}

export async function click(driver, locator, timeout = 30000) {
  try {
    const el = await see(driver, locator, timeout);
    await driver.wait(until.elementIsEnabled(el), timeout);
    // A toast ("Saved") can sit over a button for a few seconds. Real Firefox refuses the click
    // then, where a person would just wait for it to go.
    for (let tries = 0; ; tries++) {
      try {
        await el.click();
        break;
      } catch (e) {
        if (e.name !== "ElementClickInterceptedError" || tries >= 20) throw e;
        await driver.sleep(500);
      }
    }
  } catch (e) {
    // What was on the page says more than the timeout does.
    const seen = await driver.executeScript(`return location.href + " :: " + document.body.innerText.slice(0, 500)`).catch(() => "");
    e.message += `\nOn the page: ${seen}`;
    throw e;
  }
}

export async function fill(driver, locator, value) {
  const el = await see(driver, locator);
  await el.clear();
  await el.sendKeys(value);
}

export async function onboard(driver, base = BASE, master = MASTER) {
  await driver.get(`${base}/passwords`);
  await click(driver, byText("I understand", "label"));
  await click(driver, button("Continue"));
  await fill(driver, labelled("Master password"), master);
  await fill(driver, labelled("Type it again"), master);
  await click(driver, button("Create vault"));
  const keyEl = await see(driver, By.css('[data-testid="secret-key"]'), 60000);
  const secret = (await keyEl.getText()).trim();
  await click(driver, byText("I've saved my recovery kit", "label"));
  await click(driver, button("Continue"));
  await fill(driver, labelled("Last group of your Secret Key"), secret.slice(secret.lastIndexOf("-") + 1));
  await click(driver, button("Finish"));
  await click(driver, button("Open my vault"));
  await see(driver, By.css('nav[aria-label="Passwords"]'));
  return secret;
}

export async function unlock(driver, master = MASTER) {
  await fill(driver, labelled("Master password"), master);
  await click(driver, button("Unlock"));
  await see(driver, By.css('nav[aria-label="Passwords"]'), 60000);
}

export async function addLogin(driver, { title, username, password, url, otp }) {
  await click(driver, button("New"));
  await click(driver, By.xpath('//*[@role="menuitem"][normalize-space(.)="Login"]'));
  await fill(driver, labelled("Name"), title);
  if (username) await fill(driver, labelled("Username or email"), username);
  if (password) await fill(driver, labelled("Password"), password);
  if (url) await fill(driver, By.css('input[aria-label="Website 1"]'), url);
  if (otp) await fill(driver, labelled("2FA secret or otpauth link"), otp);
  await click(driver, button("Save"));
  await see(driver, By.css(`article[aria-label=${JSON.stringify(title)}]`));
}

/** A new device asks for the vault password alone when the server has its locked copy: past that,
 *  to the other ways in, whichever of the two screens comes. */
export async function useKit(driver) {
  const past = button("Use another device or my recovery kit");
  const kit = button("Use my recovery kit");
  await driver.wait(async () => (await driver.findElements(past)).length || (await driver.findElements(kit)).length, 20_000);
  if ((await driver.findElements(past)).length) await click(driver, past);
  await click(driver, kit);
}

/** Set-up ends with the vault open, since the password was only just typed. These tests start
 *  from a locked one. */
export async function lockAfterSetup(driver) {
  await driver.wait(async () => (await driver.findElements(button("Lock"))).length, 60_000);
  await click(driver, button("Lock"));
  await see(driver, byText("Your vault is locked"), 30_000);
}
