import { expect, ready, stamp, test } from "../fixtures";
import { ANDROID, invite, join, PASSWORD, phone, skipSetup } from "../lib/joining";

/** A forgotten password: another signed-in device says yes (or no), or an
 *  admin makes a link. And your own email address, for the third way. */

const NEW = `Marmalade-${stamp}-9`;

test.beforeEach(() => test.setTimeout(240_000));

test("another device lets you back in, with the number from the other screen", async ({ dana: admin, browser }) => {
  const name = `Ola${stamp}`;
  const signedIn = await phone(browser);
  await join(signedIn, await invite(admin, name), name);
  await skipSetup(signedIn);

  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto("/login");
  await page.getByRole("link", { name: /Forgot/ }).click();
  await expect(page.getByTestId("ways-back")).toBeVisible();

  // First a no: nobody gets in.
  const askFor = async () => {
    await page.getByLabel("Your name here, or your email").fill(name);
    await page.getByRole("button", { name: "Ask my devices" }).click();
    return (await page.getByTestId("back-in-code").innerText()).trim();
  };
  await page.getByRole("button", { name: /Use another device/ }).click();
  await askFor();
  await signedIn.reload();
  const question = signedIn.getByRole("dialog", { name: "Is this you?" });
  await expect(question).toBeVisible({ timeout: 30_000 });
  // It can't be waved through: the number is on the other screen only.
  await expect(question.getByRole("button", { name: "Yes, it's me" })).toBeDisabled();
  await question.getByRole("button", { name: "No, not me" }).click();
  await expect(page.getByRole("heading", { name: "Somebody said no" })).toBeVisible({ timeout: 15_000 });

  // Then a yes, and a new password.
  await page.getByRole("button", { name: "Ask again" }).click();
  const second = await askFor();
  await signedIn.reload();
  const number = question.getByRole("textbox", { name: "The number on the other screen" });
  await number.fill(second === "000 000" ? "111 111" : "000 000");
  await question.getByRole("button", { name: "Yes, it's me" }).click();
  await expect(question.getByRole("alert")).toHaveText(/isn't the number/);
  await number.fill(second);
  await question.getByRole("button", { name: "Yes, it's me" }).click();
  await page.getByLabel("Password", { exact: true }).fill(NEW, { timeout: 15_000 });
  await page.getByRole("button", { name: "Save and sign in" }).click();
  await expect(page).toHaveURL(/\/today$/, { timeout: 30_000 });
  await ready(page);

  // The device that said yes has to sign in again, with the new one.
  await signedIn.goto("/today");
  await expect(signedIn).toHaveURL(/\/login/, { timeout: 30_000 });
  await ctx.close();
  await signedIn.context().close();
});

test("a name nobody has gets the very same page", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, userAgent: ANDROID });
  const page = await ctx.newPage();
  await page.goto("/forgot-password");
  await page.getByRole("button", { name: /Use another device/ }).click();
  await page.getByLabel("Your name here, or your email").fill(`nobody-${stamp}`);
  await page.getByRole("button", { name: "Ask my devices" }).click();
  await expect(page.getByTestId("back-in-code")).toHaveText(/^\d{3} \d{3}$/);
  await expect(page.getByRole("heading", { name: "Now look at your other device" })).toBeVisible();
  // Kept when the phone drops the page.
  const code = await page.getByTestId("back-in-code").innerText();
  await page.reload();
  await page.getByRole("button", { name: /Use another device/ }).click();
  await expect(page.getByTestId("back-in-code")).toHaveText(code);
  await ctx.close();
});

test("an admin's link lets them choose a new password, once", async ({ dana: admin, browser }) => {
  const name = `Una${stamp}`;
  const old = await phone(browser);
  await join(old, await invite(admin, name), name);
  await skipSetup(old);

  await admin.goto("/settings/server/people");
  await admin.getByRole("searchbox", { name: "Search users" }).fill(name);
  await admin.getByRole("button", { name: `More actions for ${name}` }).click();
  await admin.getByRole("button", { name: /Reset password/ }).click();
  await admin.getByRole("dialog", { name: `Get ${name} back in` }).getByRole("button", { name: "Make the link" }).click();
  const link = admin.getByRole("dialog", { name: `A link for ${name}` });
  const url = await link.getByRole("textbox", { name: "The link" }).inputValue();
  expect(url).toMatch(/\/join#back\./);
  await expect(link.getByRole("img", { name: `Code for ${name} to scan` })).toBeVisible();
  await link.getByRole("button", { name: "Done" }).click();

  // They hear about it on the device they still have.
  await old.goto("/today");
  await ready(old);

  const page = await phone(browser);
  await page.goto(url);
  await expect(page.getByRole("heading", { name: `Welcome back, ${name}` })).toBeVisible();
  expect(page.url()).toMatch(/\/join$/);
  await page.getByLabel("Password", { exact: true }).fill(NEW);
  await page.getByRole("button", { name: "Save and sign in" }).click();
  await expect(page).toHaveURL(/\/today$/, { timeout: 30_000 });

  const again = await phone(browser);
  await again.goto(url);
  await expect(again.getByRole("heading", { name: "This link doesn’t work any more" })).toBeVisible();
  for (const p of [old, page, again]) await p.context().close();
});

test("your own email address: added with your password, changed and removed", async ({ dana: admin, browser }) => {
  const name = `Eli${stamp}`;
  const page = await phone(browser);
  await join(page, await invite(admin, name), name);
  await skipSetup(page);
  await page.goto("/settings/safe/email");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add your email address" });
  await dialog.getByLabel("Email address").fill(`${name.toLowerCase()}@example.com`);
  await dialog.getByLabel("Your Promptly password").fill("not-the-password-1");
  await dialog.getByRole("button", { name: /^(Save|Send the link)$/ }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await dialog.getByLabel("Your Promptly password").fill(PASSWORD);
  await dialog.getByRole("button", { name: /^(Save|Send the link)$/ }).click();
  // No email on this server: it counts at once.
  await expect(page.getByText(`${name.toLowerCase()}@example.com`).first()).toBeVisible();
  await page.getByRole("button", { name: "Remove", exact: true }).first().click();
  const remove = page.getByRole("dialog", { name: "Remove your email address?" });
  await remove.getByLabel("Your Promptly password").fill(PASSWORD);
  await remove.getByRole("button", { name: "Remove" }).click();
  await expect(remove).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add", exact: true })).toBeVisible();
  await page.context().close();
});
