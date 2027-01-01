import { expect, stamp, test } from "../fixtures";
import { invite, join, phone, screen } from "../lib/joining";

/** "Invite Sam": a link made on a computer, joined with on a phone, the setup
 *  one page at a time (done, skipped, carried on with), the same link a second
 *  time, a computer that brings the phone along, and the groups they're in. */

test("an invite, from the link to a phone that's set up", async ({ dana: admin, browser }) => {
  test.setTimeout(240_000);
  const name = `Sam${stamp}`;
  const url = await invite(admin, name);
  const row = admin.getByTestId("invite-row").filter({ hasText: name });
  await expect(row).toHaveAttribute("data-state", "waiting");

  const page = await phone(browser);
  await join(page, url, name);
  await page.getByRole("button", { name: "Not now" }).click();
  await expect(page.getByTestId("join-screen")).toHaveAttribute("data-screen", /^notifications/);

  // The admin sees that they joined, and what's still to do.
  await admin.reload();
  await expect(row).toHaveAttribute("data-state", "joined");
  await expect(row).toContainText("Still to do: notifications");

  // The phone drops the page: it carries on where it was.
  await page.goto("/");
  await expect(page).toHaveURL(/\/welcome$/, { timeout: 30_000 });
  await expect(page.getByTestId("join-screen")).toHaveAttribute("data-screen", /^notifications/);
  await page.getByRole("button", { name: /^(Later|Next)$/ }).click();
  await expect(screen(page, "hi")).toBeVisible();
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(screen(page, "end")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Go to Promptly" }).click();
  await expect(page).toHaveURL(/\/today$/);
  await expect(page.getByTestId("today-beginning")).toBeVisible();

  // Been through it: nothing for the admin to keep an eye on.
  await admin.reload();
  await expect(admin.getByRole("button", { name: "Invite", exact: true })).toBeVisible();
  await expect(row).toHaveCount(0);

  // A second go at the same link, from another phone.
  const other = await phone(browser);
  await other.goto(url);
  await expect(other.getByRole("heading", { name: "This link doesn’t work any more" })).toBeVisible();
  await other.context().close();
  await page.context().close();
});

test("a child joins on a computer and brings a phone along", async ({ dana: admin, browser }) => {
  test.setTimeout(180_000);
  const name = `Kim${stamp}`;
  const url = await invite(admin, name, "A child");

  const ctx = await browser.newContext();
  const computer = await ctx.newPage();
  const codes: string[] = [];
  computer.on("response", async (r) => {
    if (r.url().endsWith("/api/join/phone/start") && r.ok()) codes.push((await r.json()).code);
  });
  await join(computer, url, name);
  await computer.getByRole("button", { name: "Not now" }).click();
  await computer.getByRole("button", { name: /^(Later|Next)$/ }).click();
  await computer.getByRole("button", { name: "Later", exact: true }).click();
  await expect(screen(computer, "end")).toBeVisible();
  await computer.getByRole("button", { name: "Put it on your phone too" }).click();
  await expect(computer.getByRole("img", { name: "Code to scan with your phone" })).toBeVisible();

  const mobile = await phone(browser);
  await mobile.goto(`/join#phone.${codes[codes.length - 1]}`);
  await expect(mobile).toHaveURL(/\/welcome\?phone=1$/, { timeout: 30_000 });
  // It asks about the phone itself, and not once more what was done already.
  await expect(mobile.getByTestId("join-screen")).toHaveAttribute("data-screen", /^notifications/);
  await expect(screen(computer, "phone-used")).toBeVisible({ timeout: 15_000 });
  await mobile.getByRole("button", { name: /^(Later|Next)$/ }).click();
  await expect(screen(mobile, "end")).toBeVisible();
  await mobile.context().close();
  await ctx.close();
});

test("an invite puts them in the groups that were ticked", async ({ dana: admin, browser }) => {
  test.setTimeout(180_000);
  const auth = await (async () => {
    const asked = admin.waitForRequest((r) => r.url().includes("/api/") && !!r.headers().authorization);
    await admin.goto("/rooms");
    return (await asked).headers().authorization;
  })();
  const family = `Family ${stamp}`;
  const work = `Shed ${stamp}`;
  for (const group of [family, work]) {
    const r = await admin.request.post("/api/rooms/spaces", { headers: { Authorization: auth }, data: { name: group } });
    expect(r.ok(), await r.text()).toBe(true);
  }
  const name = `Pip${stamp}`;
  const url = await invite(admin, name, "An adult", async (form) => {
    for (const [group, on] of [[family, true], [work, false]] as const) {
      const box = form.getByRole("checkbox", { name: group });
      if ((await box.getAttribute("aria-checked")) !== String(on)) await box.click();
      await expect(box).toHaveAttribute("aria-checked", String(on));
    }
    await expect(form.getByRole("switch", { name: /They can read what was said before/ })).toBeVisible();
  });
  const page = await phone(browser);
  await join(page, url, name);
  await page.goto("/rooms");
  await expect(page.getByText(family).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(work)).toHaveCount(0);
  await page.context().close();
});
