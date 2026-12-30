// What the desktop app's booking browser may press by itself (`agent.js`), run here in a page: at
// which buttons it stops, what counts as only going on, and when a person has to show up. The same
// script serves the chat beside the browser's pages, which is not to change by it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { layout } from "@/test/layout";
import DRIVER from "../../../shell/src-tauri/src/web/agent.js?raw";

interface Ask {
  why: string;
  label: string;
  step?: boolean;
}
interface Said {
  ask?: Ask;
  done?: boolean;
  error?: string;
  about?: boolean;
  text?: string;
}
interface Pp {
  booking(how: { typed: boolean } | null): void;
  read(a: object): { text: string };
  click(a: { target: number; allowed?: string }): Said;
  type(a: { target: number; text: string; submit?: boolean; private?: boolean; allowed?: string }): Said;
  human(): { why: string; soon: boolean } | null;
}
const pp = () => (globalThis as unknown as { pp: Pp }).pp;

let pressed: string[];
beforeEach(() => {
  layout();
  Reflect.deleteProperty(globalThis, "pp");
  (0, eval)(DRIVER);
  HTMLFormElement.prototype.requestSubmit = () => void pressed.push("(sent)");
  pressed = [];
  document.title = "Harbour Lane";
  history.replaceState(null, "", "/");
});

afterEach(() => vi.unstubAllGlobals());

/** Puts a page there, and gives the number of what has this text in its line. */
function page(html: string, at?: { title?: string; path?: string; typed?: boolean } | null) {
  document.body.innerHTML = html;
  if (at?.title) document.title = at.title;
  if (at?.path) history.replaceState(null, "", at.path);
  for (const e of document.querySelectorAll("a,button,input"))
    e.addEventListener("click", (ev) => {
      if ((e as HTMLInputElement).type !== "checkbox") ev.preventDefault();
      pressed.push(e.textContent || (e as HTMLInputElement).value || (e as HTMLInputElement).name);
    });
  pp().booking(at === null ? null : { typed: !!at?.typed });
  return (what: string) => {
    const line = pp().read({}).text.split("\n").find((l) => l.includes(what) && /\[\d+ /.test(l));
    const n = new RegExp(`\\[(\\d+) [^\\]]*\\][^\\[]*${what.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).exec(line ?? "") ?? new RegExp(`\\[(\\d+) [^\\]]*${what.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).exec(line ?? "");
    if (!n) throw new Error(`${what} is not on the page: ${pp().read({}).text}`);
    return Number(n[1]);
  };
}
const press = (html: string, what: string, at?: Parameters<typeof page>[1]) => {
  const n = page(html, at)(what);
  return pp().click({ target: n });
};

describe("a step", () => {
  const plain = (b: string) => `<h1>Choose a service</h1><form method="post"><label><input type="radio" name="s"> First visit, 45 minutes, $95</label>${b}</form><footer>12 Harbour Lane. Open Monday to Saturday.</footer>`;

  it.each(["Next", "Continue", "Check availability", "Select", "Choose", "Next step", "See times", "Choose First visit", "Find a time"])("goes on with %s", (name) => {
    expect(press(plain(`<button>${name}</button>`), name).ask).toEqual({ why: "confirm", label: name, step: true });
    expect(pressed).toEqual([]);
  });

  it("also under a page's own plain name", () => {
    expect(press(`<section><h1>Book an appointment</h1><p>Pick a day.</p><button>Next</button></section>`, "Next", { title: "Book online" }).ask?.step).toBe(true);
  });

  it.each(["Book now", "Book", "Confirm", "Confirm booking", "Finish", "Complete", "Reserve", "Submit", "Request appointment", "Continue to confirm", "Continue and book", "Choose and book", "Next: confirm", "Schedule", "Agree and continue", "Accept", "Done", "Place request", "Yes, that's right", "Join waitlist", "Go to checkout", "Buchen", "Confirmer"])("is never %s", (name) => {
    expect(press(plain(`<button>${name}</button>`), name).ask).toEqual({ why: "confirm", label: name, step: false });
  });

  it.each([
    "By continuing you agree to our terms",
    "By clicking Continue, your slot is held",
    "Your appointment will be booked for 3 pm",
    "Free to cancel up to 24 hours before. Cancellation fee $40",
    "Please review the following",
    "A deposit of $20 is taken",
    "Last step",
    "Your card is not charged today",
    "See our booking policy",
    "Terms and conditions apply",
    "We confirm by email",
    "Instantly reserved",
    "Total $95",
  ])("is not there beside: %s", (words) => {
    for (const html of [plain(`<p>${words}</p><button>Continue</button>`), plain(`<button>Continue</button><small>${words}</small>`), `<p>Pick one.</p><p>${words}</p><div><button>Continue</button></div>`, `<div><button>Continue</button></div><div>${words}</div>`])
      expect(press(html, "Continue").ask, html).toMatchObject({ why: "confirm", step: false });
  });

  it.each([{ path: "/booking/confirm" }, { path: "/review" }, { path: "/checkout/2" }, { title: "Review your visit" }, { title: "Payment" }])("is not on a page called %o", (at) => {
    expect(press(plain(`<button>Continue</button>`), "Continue", at).ask?.step).toBe(false);
  });

  it("is not once something about the person is there", () => {
    const next = `<button>Next</button>`;
    expect(press(plain(next), "Next", { typed: true }).ask?.step).toBe(false);
    expect(press(plain(`<input name="email" value="robin@example.test">${next}`), "Next").ask?.step).toBe(false);
    expect(press(`<nav><a href="/out">Log out</a></nav>${plain(next)}`, "Next").ask?.step).toBe(false);
    expect(press(plain(`<textarea name="notes">My knee</textarea>${next}`), "Next").ask?.step).toBe(false);
    // What was looked for is not about them.
    expect(press(plain(`<input type="date" name="day" value="2027-01-06"><input name="suburb" value="Newcastle">${next}`), "Next").ask?.step).toBe(true);
  });

  it("is over as soon as a name was typed on the page", () => {
    const at = page(plain(`<input name="fullname" aria-label="Full name"><button>Next</button>`));
    expect(pp().type({ target: at("Full name"), text: "Robin Example", private: true })).toMatchObject({ done: true, about: true });
    expect(pp().click({ target: at("Next") }).ask?.step).toBe(false);
    expect(pp().read({}).text).toContain("(filled in)");
    expect(pp().read({}).text).not.toContain("Robin");
  });
});

describe("the button that books", () => {
  const review = `<h1>Check your booking</h1><section><dl><dt>When</dt><dd>Tuesday 6 January at 3:30 pm</dd></dl></section><form method="post"><button>Continue</button></form>`;

  it("waits for its own name and no other", () => {
    const at = page(review, { typed: true });
    const n = at("Continue");
    expect(pp().click({ target: n }).ask).toEqual({ why: "confirm", label: "Continue", step: false });
    expect(pp().click({ target: n, allowed: "Confirm" }).ask?.why).toBe("confirm");
    expect(pressed).toEqual([]);
    expect(pp().click({ target: n, allowed: "Continue" }).done).toBe(true);
    expect(pressed).toEqual(["Continue"]);
  });

  it.each(["Let's go", "Lock it in", "OK", "", "See you there", "Go!"])("is stopped at when it is called %o", (name) => {
    expect(press(`<h1>Nearly</h1><button>${name || "<svg></svg>"}</button>`, name || "(no name)", { typed: true }).ask).toMatchObject({ why: "confirm", step: false });
    expect(press(`<h1>Nearly</h1><form method="post"><button>${name || "<svg></svg>"}</button></form>`, name || "(no name)").ask).toMatchObject({ why: "confirm", step: false });
  });

  it("is stopped at in a form that is only asked for, in a notice about consent, and as a link", () => {
    expect(press(`<form method="get"><button>Confirm booking</button></form>`, "Confirm booking").ask?.why).toBe("confirm");
    expect(press(`<div class="consent-form"><button>Accept and book</button></div>`, "Accept and book").ask?.why).toBe("confirm");
    expect(press(`<a href="/confirm?x=1">Confirm my visit</a>`, "Confirm my visit").ask?.why).toBe("confirm");
    expect(press(`<a href="/go">Continue</a>`, "Continue", { typed: true }).ask).toMatchObject({ why: "confirm", step: false });
    expect(press(`<a href="/book">Book online</a>`, "Book online").done).toBe(true);
  });

  it("is stopped at when Enter would press it", () => {
    const at = page(`<form method="post"><input name="email" aria-label="Email"><button>Go</button></form>`);
    expect(pp().type({ target: at("Email"), text: "robin@example.test", submit: true, private: true })).toMatchObject({ about: true, ask: { why: "confirm", step: false } });
    expect(pressed).toEqual([]);
  });

  it("leaves days, times and turning the page alone", () => {
    for (const name of ["3:30 pm", "15:30", "Tue 6 Jan", "Tuesday 6 January 3:30 pm", "Today", "6", "Next month", "Show more", "Back", "Edit", "›"])
      expect(press(`<div><button>${name}</button></div>`, name, { typed: true }).done, name).toBe(true);
    expect(press(`<p>Choose a time to book instantly.</p><div><button>3:30 pm</button><p>One click and it is yours</p></div>`, "3:30 pm", { typed: true }).ask?.why).toBe("confirm");
  });

  it("asks before terms are agreed to", () => {
    expect(press(`<form method="post"><label><input type="checkbox" name="agreed"> I agree to the cancellation terms</label><button>Next</button></form>`, "I agree").ask).toMatchObject({ why: "confirm", step: false });
  });

  it("lets a notice about cookies be closed", () => {
    expect(press(`<div id="cookie-notice"><p>We use cookies.</p><button>Accept all</button></div>`, "Accept all", { typed: true }).done).toBe(true);
    expect(press(`<div class="cmp"><p>Your visit</p><button>Accept all</button></div>`, "Accept all", { typed: true }).ask?.why).toBe("confirm");
  });
});

describe("what is always the person's", () => {
  it.each([
    ["pay", `<form method="post"><input name="cardnumber" autocomplete="cc-number"><button>Continue</button></form>`, "Continue"],
    ["pay", `<button>Pay $95</button>`, "Pay $95"],
    ["pay", `<a href="/p">Pay now</a>`, "Pay now"],
    ["sign_in", `<form method="post"><input name="user"><input type="password" name="p"><button>Sign in</button></form>`, "Sign in"],
    ["sign_in", `<button>Continue with Google</button>`, "Continue with Google"],
    ["download", `<a href="/form.zip" download>Form</a>`, "Form"],
    ["app", `<a href="tel:0255500142">Call us</a>`, "Call us"],
    ["file", `<input type="file" aria-label="Referral">`, "Referral"],
  ])("%s", (why, html, what) => {
    const at = page(html, { typed: true });
    const n = at(what);
    const label = pp().click({ target: n }).ask?.label;
    expect(pp().click({ target: n, allowed: label }).ask?.why).toBe(why);
    expect(pressed).toEqual([]);
  });

  it("a password or a card is not typed", () => {
    const at = page(`<input type="password" aria-label="Password"><input autocomplete="cc-number" aria-label="Card number">`);
    expect(pp().type({ target: at("Password"), text: "x" }).ask?.why).toBe("sign_in");
    expect(pp().type({ target: at("Card number"), text: "4111" }).ask?.why).toBe("pay");
  });
});

describe("showing that somebody is a person", () => {
  const anchor = (more = "") => `<iframe src="https://www.google.com/recaptcha/api2/anchor?k=1${more}" width="304" height="78"></iframe>`;

  it("is noticed when it is in the way", () => {
    page(`<p>Before we show our times.</p>${anchor()}`);
    expect(pp().human()).toMatchObject({ why: "human", soon: true });
    page(`<p>x</p><iframe src="https://www.google.com/recaptcha/api2/bframe?k=1" width="400" height="580"></iframe>`);
    expect(pp().human()).toMatchObject({ soon: false });
    page(`<p>x</p><iframe src="https://newassets.hcaptcha.com/captcha/v1/x/static/hcaptcha.html#frame=challenge" width="400" height="580"></iframe>`);
    expect(pp().human()).not.toBeNull();
    page(`<p>x</p><div class="cf-turnstile" width="300" height="65"></div>`);
    expect(pp().human()).not.toBeNull();
    page(`<h1>clinic.example</h1><p>Checking if the site connection is secure</p>`, { title: "Just a moment..." });
    expect(pp().human()).not.toBeNull();
  });

  it("is not seen in what only lies there", () => {
    const long = `<p>${"We have cared for backs and knees since 1998. ".repeat(40)}</p>`;
    page(`${long}<script src="https://www.google.com/recaptcha/api.js"></script>${anchor("&size=invisible")}`);
    expect(pp().human()).toBeNull();
    page(`${long}<div style="visibility:hidden"><iframe src="https://www.google.com/recaptcha/api2/bframe?k=1" width="400" height="580"></iframe></div>`);
    expect(pp().human()).toBeNull();
    page(`${long}<iframe src="https://www.google.com/recaptcha/api2/bframe?k=1" width="400" height="580" data-top="-10000"></iframe>`);
    expect(pp().human()).toBeNull();
    // Ticked already.
    page(`${long}${anchor()}<textarea name="g-recaptcha-response" style="display:none">03AF</textarea>`);
    expect(pp().human()).toBeNull();
  });

  it("comes after a form that is still to be filled in", () => {
    const at = page(`<form method="post"><input name="day" aria-label="Day">${anchor()}<button>Next</button></form>`);
    expect(pp().human()).toBeNull();
    expect(pp().click({ target: at("Next") }).ask).toEqual({ why: "human", label: "It wants to know that you are a person" });
    expect(pp().read({}).text).toContain("only the person can do it");
  });
});

describe("the chat beside the browser's pages", () => {
  it("is as it was", () => {
    const old = (html: string, what: string) => press(html, what, null);
    expect(old(`<form method="post"><button>Next</button></form>`, "Next").done).toBe(true);
    expect(old(`<button>Continue</button>`, "Continue").done).toBe(true);
    expect(old(`<button>Confirm booking</button>`, "Confirm booking").ask).toEqual({ why: "confirm", label: "Confirm booking" });
    const at = page(`<a href="/x.zip" download>Get it</a><input aria-label="Name"><input type="password" aria-label="Password">`, null);
    expect(pp().click({ target: at("Get it"), allowed: "Get it" }).done).toBe(true);
    expect(pp().type({ target: at("Name"), text: "Robin" })).not.toHaveProperty("about");
    expect(pp().read({}).text).toContain("Robin");
    expect(pp().type({ target: at("Password"), text: "x" }).error).toMatch(/only the person/);
  });
});
