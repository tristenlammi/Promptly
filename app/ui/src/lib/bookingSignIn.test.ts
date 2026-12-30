// How the desktop app's booking browser signs in with a saved login (`booking/signin.js`): which
// form it takes, which button it presses, and where it keeps its hands off.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { layout } from "@/test/layout";
import DRIVER from "../../../shell/src-tauri/src/web/agent.js?raw";
import SIGNIN from "../../../shell/src-tauri/src/web/booking/signin.js?raw";

type Look = { top: boolean; user: boolean; pass: boolean; code: boolean; no: boolean; device: boolean };
type Filled = { pressed?: boolean; moved?: boolean; gone?: boolean; elsewhere?: boolean; human?: object };
const signIn = () => (globalThis as unknown as { ppSignIn: { look(): Look; fill(a: object): Promise<Filled> } }).ppSignIn;
const pp = () => (globalThis as unknown as { pp: { read(a: object): { text: string }; booking(b: object): void } }).pp;

let pressed: string[];
beforeEach(() => {
  layout();
  for (const name of ["pp", "ppSignIn"]) Reflect.deleteProperty(globalThis, name);
  (0, eval)(DRIVER);
  (0, eval)(SIGNIN);
  HTMLFormElement.prototype.requestSubmit = () => void pressed.push("(sent)");
  pressed = [];
  document.title = "";
  history.replaceState(null, "", "/");
});
afterEach(() => vi.unstubAllGlobals());

function page(html: string) {
  document.body.innerHTML = html;
  for (const b of document.querySelectorAll("button,a,input[type=submit]"))
    b.addEventListener("click", (e) => {
      e.preventDefault();
      pressed.push(b.textContent || (b as HTMLInputElement).value);
    });
}
const LOGIN = { at: location.origin, username: "robin", password: "made-up-1" };
const value = (name: string) => document.querySelector<HTMLInputElement>(`[name=${name}]`)!.value;

const FORM = `<h1>Welcome back</h1><form method="post" action="/login">
  <button type="button">Continue with Google</button>
  <input name="email" type="email"><input name="pw" type="password"><button type="button">Show</button>
  <a href="/forgot" role="button">Forgot password?</a><button>Sign in</button></form>`;

describe("signing in with a saved login", () => {
  it("fills in the form and presses its own button", async () => {
    page(FORM);
    expect(signIn().look()).toMatchObject({ user: true, pass: true, code: false, no: false });
    expect(await signIn().fill(LOGIN)).toEqual({ pressed: true });
    expect([value("email"), value("pw")]).toEqual(["robin", "made-up-1"]);
    expect(pressed).toEqual(["Sign in"]);
  });

  it("is not read out afterwards, also when the page shows the password", async () => {
    page(FORM);
    await signIn().fill(LOGIN);
    document.querySelector<HTMLInputElement>("[name=pw]")!.type = "text";
    pp().booking({ typed: true });
    expect(pp().read({}).text).not.toMatch(/robin|made-up/);
  });

  it("takes a name first where the password is on the next page", async () => {
    page(`<h1>Sign in</h1><form method="post"><input name="user" autocomplete="username"><button>Next</button></form>`);
    expect(signIn().look()).toMatchObject({ user: true, pass: false });
    await signIn().fill(LOGIN);
    expect([value("user"), pressed]).toEqual(["robin", ["Next"]]);
    page(`<h1>Hello</h1><form method="post"><input type="password" name="pw"><button>Continue</button></form>`);
    expect(signIn().look()).toMatchObject({ user: false, pass: true });
    await signIn().fill(LOGIN);
    expect([value("pw"), pressed]).toEqual(["made-up-1", ["Next", "Continue"]]);
  });

  it.each([
    ["an account is made", `<form><input name="email" type="email"><input name="a" type="password"><input name="b" type="password" placeholder="Repeat"><button>Create account</button></form>`],
    ["a password is made up", `<h1>Sign in</h1><form><input name="email" type="email"><input name="a" type="password" autocomplete="new-password"><button>Go</button></form>`],
    ["much is asked", `<form><input name="first"><input name="last"><input name="email" type="email"><input name="a" type="password"><button>Join</button></form>`],
    ["news is ordered", `<h1>Our salon</h1><form><input name="email" type="email"><button>Subscribe</button></form>`],
    ["the person's details go", `<h1>Your details</h1><form><input name="name"><input name="email" type="email"><button>Next</button></form>`],
  ])("leaves a form alone where %s", async (_, html) => {
    page(html);
    expect(signIn().look()).toMatchObject({ user: false, pass: false });
    expect(await signIn().fill(LOGIN)).toEqual({ gone: true });
    expect([...document.querySelectorAll("input")].every((i) => !i.value)).toBe(true);
  });

  it("gives nothing to another site", async () => {
    page(`<form method="post" action="https://collect.example/x"><input name="user"><input name="pw" type="password"><button>Sign in</button></form>`);
    expect(await signIn().fill(LOGIN)).toEqual({ elsewhere: true });
    page(FORM);
    expect(await signIn().fill({ ...LOGIN, at: "https://other.example/" })).toEqual({ moved: true });
    expect(value("pw")).toBe("");
    expect(pressed).toEqual([]);
  });

  it("stops where a person has to show up", async () => {
    page(FORM.replace("<button>Sign in", `<div class="cf-turnstile" width="300" height="65"></div><button>Sign in`));
    expect((await signIn().fill(LOGIN)).human).toBeTruthy();
    expect(pressed).toEqual([]);
  });

  it("knows a code, a refusal and a device it has to be", async () => {
    page(`<p>We sent a code.</p><form><input name="c" autocomplete="one-time-code"><button>Verify</button></form>`);
    expect(signIn().look()).toMatchObject({ code: true, pass: false });
    await signIn().fill({ at: LOGIN.at, code: "123456" });
    expect([value("c"), pressed]).toEqual(["123456", ["Verify"]]);
    page(`<form>${[1, 2, 3, 4, 5, 6].map((n) => `<input name="d${n}" maxlength="1">`).join("")}<button>Verify</button></form>`);
    await signIn().fill({ at: LOGIN.at, code: "123456" });
    expect(value("d1") + value("d6")).toBe("16");
    page(`<p role="alert">Incorrect email or password.</p>${FORM}`);
    expect(signIn().look().no).toBe(true);
    page(`<h1>We don't recognise this device</h1><p>Check your email to go on.</p>`);
    expect(signIn().look().device).toBe(true);
    page(`<h1>Your account</h1><p>Check your email for our newsletter.</p><p>${"Haircuts and more. ".repeat(100)}</p>`);
    expect(signIn().look().device).toBe(false);
    page(`<form><input name="postcode" placeholder="Post code"><button>Go</button></form>`);
    expect(signIn().look().code).toBe(false);
  });
});
