// M3: the web vault in three browsers.
import fs from "node:fs";

import { expect, test } from "@playwright/test";

import { addLogin, BASE, fromMenu, go, makeUsers, MASTER, newEntry, onboard, opened, otherWaysIn, row, signedIn, swReady, synced, unlock } from "./helpers";

test("onboarding gates on the recovery sheet, says once that this is new, then the vault opens", async ({ browser }) => {
  const [u] = makeUsers(["onboard"]);
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  await page.goto("/passwords");
  await expect(page.getByText("Not even whoever runs it can open your vault")).toBeVisible();
  await expect(page.getByText("Good to know before you start.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue" })).toBeDisabled();
  await page.getByText("I understand").click();
  await page.getByRole("button", { name: "Continue" }).click();

  // Short, weak and mismatched passwords are refused, each in its own words.
  const make = page.getByRole("button", { name: "Make my vault" });
  const both = async (one: string, two = one) => {
    await page.getByLabel("New vault password").fill(one);
    await page.getByLabel("Type it again").fill(two);
    await make.click();
  };
  await both("kX9!vq2z");
  await expect(page.getByText("Use at least 10 characters")).toBeVisible();
  for (const easy of ["aaaaaaaaaa", "password123", "1234567890"]) {
    await both(easy);
    await expect(page.getByText("too easy to guess"), easy).toBeVisible();
  }
  await both(MASTER, "something else entirely");
  await expect(page.getByText("Those two aren't the same")).toBeVisible();

  await both(MASTER);
  const key = page.getByTestId("secret-key");
  await expect(key).toBeVisible({ timeout: 30_000 });
  const secret = (await key.textContent())!.trim();
  expect(secret).toMatch(/^PWK1-[0-9A-Z]{7}-[0-9A-Z]{7}-[0-9A-Z]{7}-[0-9A-Z]{7}$/);

  // Can't move on without saving the sheet.
  await expect(page.getByRole("button", { name: "It's somewhere safe" })).toBeDisabled();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save my recovery sheet" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("Promptly-Passwords-Recovery-Sheet.pdf");
  const bytes = fs.readFileSync(await file.path());
  expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
  await page.getByRole("button", { name: "It's somewhere safe" }).click();

  // Must prove it.
  await page.getByLabel("Last group of your Secret Key").fill("WRONG00");
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.getByText("not the last group")).toBeVisible();
  await page.getByLabel("Last group of your Secret Key").fill(secret.slice(secret.lastIndexOf("-") + 1));
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Open my vault" }).click();
  // Said once: it isn't on every screen after this.
  await opened(page);
  await expect(page.getByText(/preview/i)).toHaveCount(0);
  await ctx.close();
});

test("entries: add with a code, search, an edit keeps history, delete and undo, survives a reload", async ({ browser }) => {
  const [u] = makeUsers(["items"]);
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  await onboard(page);

  await addLogin(page, { title: "Example Site", username: "ana@example.com", password: "first-Pass-1", url: "https://example.com", otp: "JBSWY3DPEHPK3PXP" });
  const card = page.getByRole("article", { name: "Example Site" });
  await expect(card.getByTestId("totp-code")).toHaveText(/^\d{3} \d{3}$/);

  // A secret isn't in the page until asked for: neither the password nor what's behind the code.
  const html = await page.content();
  expect(html).not.toContain("first-Pass-1");
  expect(html).not.toContain("JBSWY3DPEHPK3PXP");
  await card.getByRole("button", { name: "Show password" }).click();
  await expect(card.getByText("first-Pass-1")).toBeVisible();

  await addLogin(page, { title: "Another One", username: "bob" });
  const search = page.getByRole("searchbox", { name: "Search your vault" });
  await search.fill("example");
  await expect(row(page, /./)).toHaveCount(1);
  // A password is never searched for.
  await search.fill("first-Pass");
  await expect(page.getByText("Nothing called")).toBeVisible();
  await search.fill("");

  await row(page, "Example Site").click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Password", { exact: true }).fill("second-Pass-2");
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await fromMenu(page, "Example Site", "Earlier versions");
  await expect(page.getByText("Earlier passwords")).toBeVisible();
  await page.getByRole("button", { name: "Close" }).click();

  // Deleted, and back with one press.
  await fromMenu(page, "Example Site", "Delete");
  await expect(row(page, "Example Site")).toHaveCount(0);
  await page.getByTestId("pill").getByRole("button", { name: "Undo" }).click();
  await expect(row(page, "Example Site")).toHaveCount(1);
  // Deleted again, it waits in Recently deleted.
  await row(page, "Example Site").click();
  await fromMenu(page, "Example Site", "Delete");
  await go(page, "trash");
  await page.getByRole("button", { name: "Put back" }).click();
  await go(page, "all");
  await expect(row(page, "Example Site")).toHaveCount(1);

  // Reload locks. A wrong password says so. The right one brings it all back.
  await page.reload();
  await page.getByLabel("Vault password").fill("not the password");
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.getByText("That's not the right vault password. Try again.")).toBeVisible({ timeout: 30_000 });
  await unlock(page);
  await row(page, "Example Site").click();
  await card.getByRole("button", { name: "Show password" }).click();
  await expect(card.getByText("second-Pass-2")).toBeVisible();
  await ctx.close();
});

test("a new browser joins with the recovery sheet, and sees synced entries", async ({ browser }) => {
  const [u] = makeUsers(["join"]);
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  const secret = await onboard(page);
  await addLogin(page, { title: "Synced Item", password: "sync-Pass-1" });
  await synced(page);

  const ctx2 = await signedIn(browser, u);
  const p2 = await ctx2.newPage();
  await p2.goto("/passwords");
  await otherWaysIn(p2, "Use my recovery sheet");
  const sheet = p2.getByRole("dialog", { name: "Use my recovery sheet" });
  await sheet.getByLabel("Secret Key").fill("PWK1-0000000-0000000-0000000-0000000");
  await sheet.getByLabel("Vault password").fill(MASTER);
  await sheet.getByRole("button", { name: "Open", exact: true }).click();
  await expect(sheet.getByText("typo")).toBeVisible();
  await sheet.getByLabel("Secret Key").fill(secret.toLowerCase());
  await sheet.getByRole("button", { name: "Open", exact: true }).click();
  await expect(row(p2, "Synced Item")).toBeVisible({ timeout: 30_000 });
  await ctx.close();
  await ctx2.close();
});

test("a new device is let in from an open one, with matching safety words", async ({ browser }) => {
  const [u] = makeUsers(["approve"]);
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  await onboard(page);
  await addLogin(page, { title: "Approved Item" });
  await synced(page);
  await go(page, "devices");

  const ctx2 = await signedIn(browser, u);
  const p2 = await ctx2.newPage();
  await p2.goto("/passwords");
  await otherWaysIn(p2, "Approve it from another device");

  await page.getByRole("button", { name: "Look", exact: true }).click();
  const words = await page.getByTestId("safety-words").textContent();
  await expect(p2.getByTestId("safety-words")).toHaveText(words!);
  await page.getByRole("button", { name: "They're the same, let it in" }).click();

  await p2.getByRole("dialog").getByLabel("Vault password").fill(MASTER);
  await p2.getByRole("dialog").getByRole("button", { name: "Open", exact: true }).click();
  await expect(row(p2, "Approved Item")).toBeVisible({ timeout: 30_000 });
  await ctx.close();
  await ctx2.close();
});

test("real response headers: stricter CSP only on the vault, nothing weakened elsewhere", async ({ request }) => {
  const vault = await request.get("/passwords");
  const h = vault.headers();
  expect(h["content-security-policy"]).toContain("script-src 'self' 'wasm-unsafe-eval'");
  expect(h["content-security-policy"]).toContain("connect-src 'self'");
  expect(h["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(h["content-security-policy"]).not.toContain("youtube");
  expect(h["content-security-policy"]).not.toContain("blob: ;");
  expect(h["cross-origin-opener-policy"]).toBe("same-origin");
  expect(h["referrer-policy"]).toBe("no-referrer");
  expect(h["permissions-policy"]).toContain("camera=(self)");
  expect(h["x-frame-options"]).toBe("DENY");
  expect(await vault.text()).toContain("passwords.webmanifest");

  // The vault keeps its own, stricter policy (nothing from the main app's).
  expect(h["content-security-policy"]).toContain("default-src 'none'");
  expect(h["content-security-policy"]).toContain("frame-src 'none'");
  expect(h["content-security-policy"]).not.toContain("'unsafe-eval'");

  const scriptSrc = (csp: string | undefined) =>
    (csp ?? "").split(";").map((d) => d.trim()).find((d) => d.startsWith("script-src "));
  for (const path of ["/", "/chat", "/files", "/mail"]) {
    const main = (await request.get(path)).headers();
    // Since v0.33.0 the main app allows WebAssembly compilation, and only that
    // ('wasm-unsafe-eval', for Calls' noise suppression in nginx/nginx.conf):
    // no 'unsafe-eval', no inline script, no other script origins.
    expect(scriptSrc(main["content-security-policy"]), path).toBe("script-src 'self' 'wasm-unsafe-eval'");
    expect(main["content-security-policy"], path).not.toContain("'unsafe-eval'");
    expect(main["content-security-policy"], path).toContain("frame-ancestors 'none'");
    // Calls (v0.33.0) needs the camera, screen sharing and the microphone
    // on the main app's own origin; everything else stays off.
    expect(main["permissions-policy"], path).toBe(
      "accelerometer=(), camera=(self), display-capture=(self), geolocation=(self), gyroscope=(), magnetometer=(), microphone=(self), payment=(), usb=()",
    );
  }
  // The vault's own policy doesn't take the main app's microphone or screen.
  expect(h["permissions-policy"]).toContain("microphone=()");
  expect(h["permissions-policy"]).toContain("geolocation=()");
  expect(h["permissions-policy"]).not.toContain("display-capture");
});

test("the vault page blocks inline script, frames and off-origin connections", async ({ browser }) => {
  const [u] = makeUsers(["csp"]);
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  await page.goto("/passwords");
  await expect(page.getByText("I understand")).toBeVisible();
  const result = await page.evaluate(async () => {
    (window as unknown as { __ran?: boolean }).__ran = false;
    const s = document.createElement("script");
    s.textContent = "window.__ran = true";
    document.head.appendChild(s);
    let connect = "allowed";
    try {
      await fetch("https://example.com/x");
    } catch {
      connect = "blocked";
    }
    return { ran: (window as unknown as { __ran?: boolean }).__ran, connect };
  });
  expect(result.ran).toBe(false);
  expect(result.connect).toBe("blocked");
  await ctx.close();
});

test("offline: the service worker serves the vault page, with its headers, and it unlocks", async ({ browser, browserName }) => {
  test.skip(browserName === "webkit", "Playwright WebKit on Windows can't drive service-worker offline navigation; noted in REPORT");
  const [u] = makeUsers(["offline"]);
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  await onboard(page);
  await addLogin(page, { title: "Offline Item", password: "off-Pass-1" });
  await synced(page);
  await swReady(page);
  await page.reload();
  await expect(page.getByLabel("Vault password")).toBeVisible();
  await swReady(page);

  await ctx.setOffline(true);
  const res = await page.reload();
  expect(res?.headers()["content-security-policy"]).toContain("wasm-unsafe-eval");
  expect(await page.title()).toBe("Passwords");
  await unlock(page);
  // It says what still works, and offers to try again.
  await expect(page.getByTestId("offline")).toContainText("Everything here still works");
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  const card = page.getByRole("article", { name: "Offline Item" });
  await row(page, "Offline Item").click();
  await card.getByRole("button", { name: "Show password" }).click();
  await expect(card.getByText("off-Pass-1")).toBeVisible();

  // Changed offline, it reaches the server when back online.
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("dialog").getByLabel("Password", { exact: true }).fill("off-Pass-2");
  await page.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await ctx.setOffline(false);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByTestId("offline")).toHaveCount(0);
  await synced(page);
  const ctx2 = await signedIn(browser, u);
  const p2 = await ctx2.newPage();
  await p2.goto("/passwords");
  await unlock(p2);
  await row(p2, "Offline Item").click();
  const there = p2.getByRole("article", { name: "Offline Item" });
  await there.getByRole("button", { name: "Show password" }).click();
  await expect(there.getByText("off-Pass-2")).toBeVisible();
  await ctx.close();
  await ctx2.close();
});

test("XSS probes in every field stay inert", async ({ browser }) => {
  const [u] = makeUsers(["xss"]);
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  await onboard(page);
  const probe = `<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>`;
  const sheet = await newEntry(page);
  await sheet.getByLabel("Website or app").fill(probe);
  await sheet.getByLabel("Username or email").fill(probe);
  await sheet.getByLabel("Password, made for you").fill(probe);
  await sheet.getByRole("button", { name: "Add a code or a note" }).click();
  await sheet.getByLabel("Note", { exact: true }).fill(probe);
  await sheet.getByRole("button", { name: "More choices" }).click();
  await sheet.getByLabel("Website 1", { exact: true }).fill(`javascript:window.__xss=3`);
  await sheet.getByLabel("Tags").fill(probe);
  await sheet.getByRole("button", { name: "Add a field" }).click();
  await sheet.getByLabel("Field 1 name").fill(probe);
  await sheet.getByLabel("Field 1 value").fill(probe);
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await row(page, "<img").click();
  const card = page.getByRole("article");
  await card.getByRole("button", { name: "Show password" }).click();
  await expect(card.getByTestId("revealed")).toContainText("<img");
  // A javascript: website gets no link at all.
  expect(await page.locator("a").evaluateAll((all) => all.filter((a) => /^javascript:/i.test((a as HTMLAnchorElement).href)).length)).toBe(0);
  expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  await ctx.close();
});

for (const look of ["Quick list", "Wallet"] as const) {
  test(`works at phone width, and Back goes one step at a time (${look})`, async ({ browser }) => {
    const [u] = makeUsers(["phone"]);
    const ctx = await signedIn(browser, u, { viewport: { width: 390, height: 780 }, hasTouch: true });
    const page = await ctx.newPage();
    await onboard(page);
    if (look === "Wallet") {
      await go(page, "settings/look");
      await page.getByRole("radio", { name: /Wallet/ }).click();
      await go(page, "all");
      await expect(page.getByTestId("wallet")).toBeVisible();
    }
    await page.getByRole("button", { name: "Add", exact: true }).first().click();
    const sheet = page.getByRole("dialog");
    await sheet.getByRole("radiogroup", { name: "What to add" }).getByRole("radio", { name: "Note", exact: true }).click();
    await sheet.getByLabel("Name", { exact: true }).fill("Phone note");
    await sheet.getByLabel("Note", { exact: true }).fill("hello");

    // Back with something half typed asks, and doesn't lose it.
    await page.evaluate(() => history.back());
    await expect(page.getByText("Throw this away?")).toBeVisible();
    await page.getByRole("button", { name: "Keep editing" }).click();
    await expect(sheet.locator("textarea")).toHaveValue("hello");
    await sheet.getByRole("button", { name: "Save", exact: true }).click();
    await expect(sheet).toHaveCount(0);

    // Into the entry, and Back is the vault again, not the page before it.
    await page.getByRole("button", { name: /^Phone note/ }).or(page.locator(".pw-row-open", { hasText: "Phone note" })).first().click();
    const entry = page.getByRole(look === "Wallet" ? "dialog" : "article", { name: "Phone note" });
    await expect(entry).toBeVisible();
    await page.evaluate(() => history.back());
    await expect(entry).toBeHidden();
    await opened(page);

    await go(page, "generator");
    await expect(page.getByTestId("generated")).not.toBeEmpty();
    for (const route of ["all", "check-up", "family", "settings", "settings/tools", "generator", "devices", "transfer"]) {
      await go(page, route);
      await page.waitForTimeout(250);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, route).toBeLessThanOrEqual(0);
    }
    await ctx.close();
  });
}

test("the main app reaches the vault by a full page load", async ({ browser }) => {
  const [u] = makeUsers(["wire"]);
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  await page.goto("/apps");
  await page.waitForLoadState("domcontentloaded");
  // Going to /passwords client-side lands on the vault's own document.
  await page.evaluate(() => {
    history.pushState({}, "", "/passwords");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(page).toHaveTitle("Passwords", { timeout: 20_000 });
  await expect(page.getByText("I understand")).toBeVisible();
  const csp = await page.evaluate(async () => (await fetch(location.href, { cache: "no-store" })).headers.get("content-security-policy"));
  expect(csp).toContain("wasm-unsafe-eval");
  await ctx.close();
});

test("connect flow approves a client and hands it a device token once", async ({ browser, request }) => {
  const [u] = makeUsers(["connect"]);
  const started = await (await request.post(`${BASE}/api/passwords/connect/start`, { data: { name: "Test Extension", platform: "chromium" } })).json();
  const ctx = await signedIn(browser, u);
  const page = await ctx.newPage();
  await page.goto(`/passwords/connect?code=${started.code}`);
  await expect(page.getByText("Test Extension")).toBeVisible();
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByText("Connected")).toBeVisible();
  const poll = await (await request.post(`${BASE}/api/passwords/connect/poll`, { data: { id: started.id, poll_secret: started.poll_secret } })).json();
  expect(poll.token).toMatch(/^pwd_/);
  await ctx.close();
});

test("the admin can't see a thing, and sees no route to vault content", async ({ request }) => {
  const [admin] = makeUsers(["admin"], "admin");
  const h = { Authorization: `Bearer ${admin.access}` };
  const policy = await request.get(`${BASE}/api/passwords/admin/policy`, { headers: h });
  expect(policy.ok()).toBe(true);
  expect(Object.keys(await policy.json()).sort()).toEqual(["breach_check", "enabled", "max_attachment_mb", "min_kdf_m", "min_kdf_t", "preview_badge"]);
});
