// @vitest-environment jsdom
// Unit tests for the pieces that don't need layout. The real corpus runs in browsers.
import { describe, expect, it, beforeEach } from "vitest";

import { b64u, fromB64u, utf8 } from "../bytes";
import { signingInput } from "../format";
import { ed25519Public, ed25519Sign } from "../primitives";
import { analyzePage, detailForm, saysSignIn, tokens } from "./classify";
import { capture, decideOffer, looksFailed, requestVerdict } from "./capture";
import { fillField, fillFields, fillSplit } from "./fill";
import { advance, afterFill, codeStep, flowFor, loginToFillOnOpen, nextFor, type OpenLogin, type OpenRules } from "./flow";
import { checkAtClick, visibilityV2 } from "./guard";
import { applyRule, describeForm, learntFits, openSignedPack, ruleForHost, selectorFor } from "./rules";

const DOM = { noLayout: true };
const set = (html: string) => {
  document.body.innerHTML = html;
};

beforeEach(() => set(""));

describe("classifier basics", () => {
  it("tokens split camelCase and separators", () => {
    expect(tokens("userName_field").words).toEqual(new Set(["user", "name", "field"]));
    expect(tokens("userName_field").joined).toBe("usernamefield");
  });

  it("sign-in", () => {
    set(`<form action="/login"><input name="user"><input type="password" name="pw"><button>Log in</button></form>`);
    const { best } = analyzePage(document, DOM);
    expect(best?.kind).toBe("signin");
    expect(best?.fields.map((f) => f.role)).toEqual(["username", "password"]);
    expect(best?.submit?.textContent).toBe("Log in");
  });

  it("a contact form is left alone, unless the person said their details go in it", () => {
    set(`<form><label>Your name <input name="name"></label><label>Email <input name="email"></label><label>City <input name="city"></label><label>Message <textarea name="m"></textarea></label><button>Send message</button></form>`);
    expect(analyzePage(document, DOM).best).toBeNull();
    expect(detailForm(document, DOM)?.fields.map((f) => f.role)).toEqual(["full-name", "email", "city"]);
  });

  it("their details never go in a password box, or in a lone email box", () => {
    set(`<form><input name="email" type="email"><input type="password" name="pw"><button>Join</button></form>`);
    expect(detailForm(document, DOM)).toBeNull();
    set(`<form><label>Name <input name="name"></label><input name="email" type="email"><input type="password" name="pw"><button>Join</button></form>`);
    expect(detailForm(document, DOM)?.fields.map((f) => f.role)).toEqual(["full-name", "email"]);
  });

  it("CSS classes can't make a field something it isn't", () => {
    // Real sites' utility classes, found on public pages: these are all just styling.
    const noise = "min-h-10 max-w-md search-wrap comment-box phone-row coupon-style address-grid length-4 policy-note gift-card-shadow member-form";
    set(`<form><input id="email" type="email" class="${noise}"><input id="password" type="password" autocomplete="current-password" class="${noise}"><button>Log in</button></form>`);
    const { best } = analyzePage(document, DOM);
    expect(best?.kind).toBe("signin");
    expect(best?.fields.map((f) => f.role)).toEqual(["username", "password"]);
  });

  it("a box for a phone or an email is an identifier, whatever autocomplete says", () => {
    set(`<form><h1>Log in or sign up</h1><input id="phone-or-email" autocomplete="tel-national"><button>Continue</button></form>`);
    const { best } = analyzePage(document, DOM);
    expect(best?.kind).toBe("email-first");
  });

  it("a search box and a newsletter box don't count", () => {
    set(`<form role="search"><input name="q"><button>Go</button></form><form><h3>Newsletter</h3><input type="email" name="email"><button>Subscribe</button></form>`);
    const page = analyzePage(document, DOM);
    expect(page.best).toBeNull();
    expect(page.forms.map((f) => f.kind).sort()).toEqual(["newsletter", "search"]);
  });

  it("autocomplete attributes win over misleading names", () => {
    set(`<form><input name="field1" autocomplete="username"><input type="password" name="field2" autocomplete="current-password"><button type="submit">Go</button></form>`);
    expect(analyzePage(document, DOM).best?.fields.map((f) => f.role)).toEqual(["username", "password"]);
  });

  it("change-password in three boxes", () => {
    set(`<form><h2>Change password</h2><input type="password" name="current"><input type="password" name="new"><input type="password" name="confirm"><button>Save</button></form>`);
    const b = analyzePage(document, DOM).best;
    expect(b?.kind).toBe("change-password");
    expect(b?.fields.map((f) => f.role)).toEqual(["current-password", "new-password", "confirm-password"]);
  });

  it("sign-up with two password boxes", () => {
    set(`<form><h2>Create your account</h2><input type="email" name="email"><input type="password" name="password"><input type="password" name="password2"><button>Sign up</button></form>`);
    const b = analyzePage(document, DOM).best;
    expect(b?.kind).toBe("signup");
    expect(b?.fields.map((f) => f.role)).toEqual(["username", "new-password", "confirm-password"]);
  });

  it("disabled inputs and hidden ones are skipped", () => {
    set(`<form><input type="hidden" name="user"><input name="user" disabled><input name="user2"><input type="password"><button>Sign in</button></form>`);
    expect(analyzePage(document, DOM).best?.fields.map((f) => f.role)).toEqual(["username", "password"]);
  });

  it("honeypots named as such, or aria-hidden, are skipped", () => {
    set(`<form><input name="honeypot"><div aria-hidden="true"><input name="email2"></div><input name="login"><input type="password"><button>Sign in</button></form>`);
    const b = analyzePage(document, DOM).best;
    expect((b?.fields[0].el as HTMLInputElement).name).toBe("login");
  });

  it("a page with 1000 inputs stays within budget", () => {
    set(Array.from({ length: 1000 }, (_, i) => `<input name="f${i}">`).join(""));
    const t = performance.now();
    analyzePage(document, DOM);
    expect(performance.now() - t).toBeLessThan(4000);
  });
});

describe("filling", () => {
  it("gets past a React-style value tracker", async () => {
    set(`<input id="a">`);
    const el = document.getElementById("a") as HTMLInputElement;
    let tracked = "";
    // What React does: override value on the instance, so a plain assignment is
    // invisible to it. Only the prototype's setter plus an input event is noticed.
    const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
    Object.defineProperty(el, "value", {
      configurable: true,
      get() {
        return desc.get!.call(this);
      },
      set(v) {
        tracked = v;
        desc.set!.call(this, v);
      },
    });
    const seen: string[] = [];
    el.addEventListener("input", () => {
      if (el.value !== tracked) seen.push(el.value);
    });
    await fillField(el, "secret");
    expect(el.value).toBe("secret");
    expect(seen).toEqual(["secret"]);
  });

  it("sends events in the order a person's typing would", async () => {
    set(`<input id="a">`);
    const el = document.getElementById("a") as HTMLInputElement;
    const order: string[] = [];
    for (const t of ["focus", "keydown", "input", "keyup", "change", "blur"]) el.addEventListener(t, () => order.push(t));
    await fillField(el, "x");
    expect(order.indexOf("keydown")).toBeLessThan(order.indexOf("input"));
    expect(order.indexOf("input")).toBeLessThan(order.indexOf("change"));
    expect(order.indexOf("change")).toBeLessThan(order.indexOf("blur"));
    expect(order[0]).toBe("focus");
  });

  it("types per character if a page wipes a set value", async () => {
    set(`<input id="a">`);
    const el = document.getElementById("a") as HTMLInputElement;
    let bulk = true;
    el.addEventListener("input", (e) => {
      // Rejects anything that doesn't arrive one character at a time.
      if ((e as InputEvent).data && (e as InputEvent).data!.length > 1 && bulk) {
        bulk = false;
        el.value = "";
      }
    });
    const r = await fillField(el, "abc");
    expect(r.method).toBe("type");
    expect(el.value).toBe("abc");
  });

  it("waits out readonly-until-focus", async () => {
    set(`<input id="a" readonly>`);
    const el = document.getElementById("a") as HTMLInputElement;
    el.addEventListener("focus", () => setTimeout(() => (el.readOnly = false), 20));
    expect((await fillField(el, "ok")).ok).toBe(true);
    expect(el.value).toBe("ok");
  });

  it("selects by value, text, or a month and year written differently", async () => {
    set(`<select id="m"><option value="">--</option><option value="01">Jan</option><option value="12">Dec</option></select><select id="y"><option value="29">2029</option><option value="30">2030</option></select>`);
    const m = document.getElementById("m") as HTMLSelectElement;
    const y = document.getElementById("y") as HTMLSelectElement;
    expect((await fillField(m, "12")).ok).toBe(true);
    expect(m.value).toBe("12");
    expect((await fillField(m, "1")).ok).toBe(true);
    expect(m.value).toBe("01");
    expect((await fillField(y, "2030")).ok).toBe(true);
    expect(y.value).toBe("30");
    expect((await fillField(m, "notamonth")).ok).toBe(false);
  });

  it("split OTP: box by box, and a paste handler if the page has one", async () => {
    set(`<input class="d" maxlength="1"><input class="d" maxlength="1"><input class="d" maxlength="1">`);
    const boxes = [...document.querySelectorAll<HTMLInputElement>(".d")];
    await fillSplit(boxes, "123");
    expect(boxes.map((b) => b.value)).toEqual(["1", "2", "3"]);

    set(`<input class="p" maxlength="1"><input class="p" maxlength="1">`);
    const p = [...document.querySelectorAll<HTMLInputElement>(".p")];
    p[0].addEventListener("paste", (e) => {
      const text = (e as ClipboardEvent).clipboardData!.getData("text/plain");
      p.forEach((b, i) => (b.value = text[i]));
    });
    (globalThis as Record<string, unknown>).DataTransfer ??= class {
      store = new Map<string, string>();
      setData(k: string, v: string) {
        this.store.set(k, v);
      }
      getData(k: string) {
        return this.store.get(k) ?? "";
      }
    };
    (globalThis as Record<string, unknown>).ClipboardEvent ??= class extends Event {
      clipboardData: unknown;
      constructor(t: string, init: { clipboardData: unknown } & EventInit) {
        super(t, init);
        this.clipboardData = init.clipboardData;
      }
    };
    expect((await fillSplit(p, "45"))[0].method).toBe("paste");
    expect(p.map((b) => b.value)).toEqual(["4", "5"]);
  });

  it("fills only the roles asked for, and an email for a username box", async () => {
    set(`<form><input name="login"><input type="password" name="pw"><button>Log in</button></form>`);
    const b = analyzePage(document, DOM).best!;
    await fillFields(b.fields, { email: "a@b.example" });
    expect((b.fields[0].el as HTMLInputElement).value).toBe("a@b.example");
    expect((b.fields[1].el as HTMLInputElement).value).toBe("");
  });
});

describe("capture and offers", () => {
  const loc = { hostname: "a.example", href: "https://a.example/login" } as Location;

  it("captures, and notices a refused login", () => {
    set(`<form><input name="user" value="ana"><input type="password" name="pw" value="pw1"><button>Log in</button></form>`);
    const form = analyzePage(document, DOM).best!;
    const c = capture(form, loc)!;
    expect(c).toMatchObject({ username: "ana", password: "pw1", kind: "signin" });
    expect(looksFailed(document, c, DOM)).toBe(true);
    set(`<h1>Welcome back</h1>`);
    expect(looksFailed(document, c, DOM)).toBe(false);
    set(`<div role="alert">Incorrect password</div>`);
    expect(looksFailed(document, c, DOM)).toBe(true);
  });

  it("offers Save, Update or nothing as it should", () => {
    const c = { kind: "signin" as const, username: "ana", password: "new", host: "a.example", url: "u", at: 1 };
    expect(decideOffer(c, [], [])).toMatchObject({ kind: "save", password: "new" });
    expect(decideOffer(c, [{ id: "1", username: "ana", password: "new" }], [])).toBeNull();
    expect(decideOffer(c, [{ id: "1", username: "ana", password: "old" }], [])).toMatchObject({ kind: "update", itemId: "1" });
    expect(decideOffer(c, [{ id: "1", username: "other", password: "x" }], [])).toMatchObject({ kind: "save" });
    expect(decideOffer(c, [], ["a.example"])).toBeNull();
    const change = { kind: "change-password" as const, newPassword: "n2", password: "n1", host: "a.example", url: "u", at: 1 };
    expect(decideOffer(change, [{ id: "1", username: "ana", password: "n1" }], [])).toMatchObject({ kind: "update", itemId: "1", password: "n2", username: "ana" });
  });
});

describe("flow across pages", () => {
  const same = (a: string, b: string) => a.split(".").slice(-2).join(".") === b.split(".").slice(-2).join(".");
  it("keeps the item for the same site, for a while", () => {
    const f = { itemId: "i", host: "login.example.com", filled: ["username"], at: 1000 };
    expect(flowFor(f, "auth.example.com", same, 2000)?.itemId).toBe("i");
    expect(flowFor(f, "evil.test", same, 2000)).toBeNull();
    expect(flowFor(f, "login.example.com", same, 1000 + 6 * 60 * 1000)).toBeNull();
    expect(advance(f, ["password"], 3000).filled).toEqual(["username", "password"]);
  });
  it("says what's next", () => {
    expect(nextFor("email-first", false, null).fill).toEqual(["username"]);
    expect(nextFor("password-next", false, null).fill).toEqual(["password"]);
    expect(nextFor("signin", true, null)).toEqual({ fill: ["username", "password"], copyOtp: true });
    expect(nextFor("otp", true, null).fill).toEqual(["otp"]);
    expect(nextFor("search", true, null).fill).toEqual([]);
  });
});

describe("rules", () => {
  it("a site rule finds fields, and a bad selector is just no match", () => {
    set(`<input id="u"><input id="p" type="password"><button id="go">Go</button>`);
    const form = applyRule(document, { host: "a.example", username: "#u", password: "#p", submit: "#go" })!;
    expect(form.kind).toBe("signin");
    expect(form.fields.map((f) => f.role)).toEqual(["username", "password"]);
    expect(form.submit?.id).toBe("go");
    expect(applyRule(document, { host: "a.example", username: ":::" })).toBeNull();
    expect(applyRule(document, { host: "a.example", never: true, username: "#u" })).toBeNull();
    // A selector aimed at something that isn't a field does nothing.
    expect(applyRule(document, { host: "a.example", username: "#go" })).toBeNull();
  });

  it("the most specific host wins", () => {
    const rules = [{ host: "example.com", username: "#a" }, { host: "login.example.com", username: "#b" }];
    expect(ruleForHost(rules, "login.example.com")?.username).toBe("#b");
    expect(ruleForHost(rules, "x.example.com")?.username).toBe("#a");
    expect(ruleForHost(rules, "notexample.com")).toBeNull();
  });

  it("a rule taught on a port is for that port alone", () => {
    const rules = [{ host: "192.168.1.5", username: "#any" }, { host: "192.168.1.5:8989", username: "#son" }, { host: "tower.example:32400", username: "#plex" }];
    expect(ruleForHost(rules, "192.168.1.5", "8989")?.username).toBe("#son");
    expect(ruleForHost(rules, "192.168.1.5", "7878")?.username).toBe("#any");
    expect(ruleForHost(rules, "192.168.1.5")?.username).toBe("#any");
    expect(ruleForHost(rules, "tower.example")).toBeNull();
    expect(ruleForHost(rules, "a.tower.example", "32400")).toBeNull();
  });

  it("a learnt rule is for its own port alone, and gives way to a taught one", () => {
    const learnt = { host: "192.168.1.5:8080", username: "#l", learnt: true };
    expect(ruleForHost([learnt], "192.168.1.5", "8080")?.username).toBe("#l");
    expect(ruleForHost([learnt], "192.168.1.5", "8081")).toBeNull();
    expect(ruleForHost([{ host: "example.com", username: "#l", learnt: true }], "www.login.example.com")).toBeNull();
    expect(ruleForHost([learnt, { host: "192.168.1.5:8080", username: "#t" }], "192.168.1.5", "8080")?.username).toBe("#t");
    expect(ruleForHost([learnt, { host: "192.168.1.5", username: "#any" }], "192.168.1.5", "8080")?.username).toBe("#any");
  });

  it("a learnt rule that finds no password box gives way to a form that has one", () => {
    set(`<input id="u"><form><h1>Sign in</h1><input name="username"><input id="p" type="password"><button>Sign in</button></form>`);
    const forms = analyzePage(document, DOM).forms;
    const rule = { host: "example.com", username: "#u", password: "#gone", learnt: true };
    const found = applyRule(document, rule)!;
    expect(learntFits(rule, found, forms)).toBe(false);
    expect(learntFits({ ...rule, learnt: undefined }, found, forms)).toBe(true);
    expect(learntFits(rule, found, [])).toBe(true);
    expect(learntFits(rule, applyRule(document, { ...rule, password: "#p" })!, forms)).toBe(true);
  });

  it("signed packs verify, and anything else is refused", () => {
    const seed = new Uint8Array(32).fill(9);
    const pub = ed25519Public(seed);
    const sign = (o: unknown) => {
      const bytes = utf8(JSON.stringify(o));
      return { pack: b64u(bytes), signature: b64u(ed25519Sign(seed, signingInput("rules_pack", [bytes]))) };
    };
    const good = sign({ version: 3, rules: [{ host: "a.example", username: "#u" }] });
    expect(openSignedPack(good, pub).rules).toHaveLength(1);
    expect(() => openSignedPack(good, ed25519Public(new Uint8Array(32).fill(1)))).toThrow(/signed/);
    expect(() => openSignedPack({ ...good, pack: b64u(utf8('{"version":3,"rules":[]}')) }, pub)).toThrow(/signed/);
    expect(() => openSignedPack(good, pub, 4)).toThrow(/out of date/);
    expect(() => openSignedPack(sign({ version: 1, rules: [{ host: "BAD HOST" }] }), pub)).toThrow(/malformed/);
    expect(() => openSignedPack(sign({ version: 1, rules: [{ host: "a.example", username: 5 }] }), pub)).toThrow(/malformed/);
  });

  it("selectors for a clicked element prefer stable ids and names", () => {
    set(`<form><input id="stable"><input id="input-12345" name="login"><input id="x12345"></form>`);
    const [a, c, d] = [...document.querySelectorAll("input")];
    expect(selectorFor(a)).toBe("#stable");
    expect(selectorFor(c)).toBe('input[name="login"]');
    expect(document.querySelector(selectorFor(d))).toBe(d);
  });

  it("a form report has structure and never a value", () => {
    set(`<form><input name="user" value="ana-private"><input type="password" value="hunter2"><button>Log in</button></form>`);
    const report = describeForm(document, "a.example");
    expect(report).toContain('"name": "user"');
    expect(report).toContain('"has_value": true');
    expect(report).not.toContain("ana-private");
    expect(report).not.toContain("hunter2");
  });
});

describe("generated passwords and save offers", () => {
  const at = { kind: "signup" as const, host: "site.test", url: "https://site.test/join", at: 1 };

  it("a sign-up with the password we generated finishes that item, even on a never site", () => {
    const offer = decideOffer({ ...at, username: "ana@site.test", newPassword: "made-here" }, [{ id: "a", password: "made-here", unconfirmed: true }], ["site.test"]);
    expect(offer).toMatchObject({ kind: "save", itemId: "a", username: "ana@site.test", generated: "signup" });
  });

  it("a different password on the same site is a separate login, and respects never", () => {
    const known = [{ id: "a", password: "made-here", unconfirmed: true }];
    expect(decideOffer({ ...at, username: "ana@site.test", newPassword: "typed" }, known, [])?.generated).toBeUndefined();
    expect(decideOffer({ ...at, username: "ana@site.test", newPassword: "typed" }, known, ["site.test"])).toBeNull();
  });

  it("a settled login with the same password isn't a sign-up", () => {
    expect(decideOffer({ ...at, username: "ana", password: "same" }, [{ id: "a", username: "ana", password: "same" }], [])).toBeNull();
  });

  it("a change with the waiting password commits it, keeping the saved username", () => {
    const offer = decideOffer({ ...at, kind: "change-password", password: "old", newPassword: "new" }, [{ id: "a", username: "ana", password: "old", pendingPassword: "new" }], []);
    expect(offer).toMatchObject({ kind: "update", itemId: "a", username: "ana", generated: "change" });
  });

  it("a change to some other password isn't that commit", () => {
    const offer = decideOffer({ ...at, kind: "change-password", username: "ana", newPassword: "other" }, [{ id: "a", username: "ana", password: "old", pendingPassword: "new" }], []);
    expect(offer?.generated).toBeUndefined();
    expect(offer?.kind).toBe("update");
  });

  it("what a page's requests say", () => {
    expect(requestVerdict(200)).toBe("ok");
    expect(requestVerdict(302)).toBe("ok");
    expect(requestVerdict(401)).toBe("failed");
    expect(requestVerdict(422)).toBe("failed");
    expect(requestVerdict(0)).toBe("unknown");
    expect(requestVerdict(500)).toBe("unknown");
    expect(requestVerdict(404)).toBe("unknown");
  });

  it("looksFailed needs only the kind of form that was submitted", () => {
    set(`<form><input name="user"><input type="password" name="pw"><button>Log in</button></form>`);
    expect(looksFailed(document, { kind: "signin" }, DOM)).toBe(true);
    expect(looksFailed(document, { kind: "signup" }, DOM)).toBe(false);
  });
});

describe("flows across pages", () => {
  const same = (a: string, b: string) => a === b;
  const flow = { itemId: "a", host: "site.test", filled: ["username"], at: 1000 };

  it("a different pick replaces the flow, and never restores the earlier item", () => {
    expect(afterFill(flow, "b", "site.test", ["password"], same, 2000)).toEqual({ itemId: "b", host: "site.test", filled: ["password"], at: 2000 });
  });

  it("the same item adds to what's filled", () => {
    expect(afterFill(flow, "a", "site.test", ["password"], same, 2000).filled).toEqual(["username", "password"]);
  });

  it("another site, or too much time, starts again", () => {
    expect(afterFill(flow, "a", "other.test", ["password"], same, 2000).filled).toEqual(["password"]);
    expect(afterFill(flow, "a", "site.test", ["password"], same, 1000 + 6 * 60_000).filled).toEqual(["password"]);
  });

  const page = (code: boolean, pw: boolean) => ({ hasCodeField: code, hasPasswordField: pw });

  it("the 2FA code waits for the password, and for the page to move on", () => {
    expect(codeStep(flow, true, page(false, false)), "email step only").toBe("none");
    const past = { ...flow, filled: ["username", "password"] };
    expect(codeStep(past, true, page(false, true)), "still on the form").toBe("wait");
    expect(codeStep(past, true, page(true, false)), "a box for it").toBe("wait");
    expect(codeStep(past, true, page(false, false)), "next page, no box").toBe("copy");
  });

  it("the 2FA code is copied once, and not when it was filled or there isn't one", () => {
    const past = { ...flow, filled: ["username", "password"] };
    expect(codeStep({ ...past, otpDone: true }, true, page(false, false))).toBe("none");
    expect(codeStep({ ...past, filled: ["password", "otp"] }, true, page(false, false))).toBe("none");
    expect(codeStep(past, false, page(false, false))).toBe("none");
    expect(codeStep(null, true, page(false, false))).toBe("none");
    // Filled as the page opened, and nobody has signed in with it.
    expect(codeStep({ ...past, unsent: true }, true, page(false, false))).toBe("none");
  });
});

describe("filling as a page opens (plan 6.6, D153)", () => {
  const signin = { url: "https://site.test/login", frameId: 0, kind: "signin" };
  const ok: OpenLogin = { id: "a", kind: "host", optedIn: true, reprompt: false, downgrade: false, username: "ana" };
  const plain = { ...ok, optedIn: false };
  const pick = (page: Partial<typeof signin>, list: OpenLogin[], rules: Partial<OpenRules> = {}) => loginToFillOnOpen({ ...signin, ...page }, list, { everyLogin: false, ...rules })?.id ?? null;
  const all = { everyLogin: true };

  it("one login's own setting: exact host, top frame, https, the only match", () => {
    expect(pick({}, [ok])).toBe("a");
    expect(pick({}, [{ ...ok, kind: "exact" }])).toBe("a");
    expect(pick({}, [plain])).toBeNull();
    expect(pick({}, [ok, { ...ok, id: "b" }])).toBeNull();
    expect(pick({}, [ok, { ...plain, id: "b", kind: "base" }])).toBeNull();
    expect(pick({}, [])).toBeNull();
  });

  it("every login: the same limits, whatever the setting", () => {
    for (const rules of [{}, all]) {
      for (const kind of ["base", "shared", "regex", "prefix", "anyport", "sibling"]) expect(pick({}, [{ ...ok, kind }], rules), kind).toBeNull();
      expect(pick({ frameId: 4 }, [ok], rules)).toBeNull();
      expect(pick({ url: "http://site.test/login" }, [ok], rules)).toBeNull();
      expect(pick({ url: "nonsense" }, [ok], rules)).toBeNull();
      for (const kind of ["signup", "change-password", "otp", "card", "identity", undefined]) expect(pick({ kind: kind as string }, [ok], rules), kind).toBeNull();
      expect(pick({}, [{ ...ok, reprompt: true }], rules)).toBeNull();
      expect(pick({}, [{ ...ok, downgrade: true }], rules)).toBeNull();
    }
    expect(pick({}, [plain], all)).toBe("a");
  });

  it("several logins: the one last used here, and before that the one saved for the fewest addresses", () => {
    const two = [plain, { ...plain, id: "b", username: "bob" }];
    expect(pick({}, two, all)).toBe("a");
    expect(pick({}, [{ ...two[0], addresses: 12 }, { ...two[1], addresses: 1 }], all)).toBe("b");
    expect(pick({}, [{ ...two[0], addresses: 12, usedAt: 3 }, { ...two[1], addresses: 1 }], all)).toBe("a");
    expect(pick({}, [{ ...two[0], usedAt: 5 }, { ...two[1], usedAt: 9 }], all)).toBe("b");
    expect(pick({}, [two[0], { ...two[1], usedAt: 9 }], all)).toBe("b");
    // The last used one asks for the master password again: not another one in its place.
    expect(pick({}, [{ ...two[0], usedAt: 5 }, { ...two[1], usedAt: 9, reprompt: true }], all)).toBeNull();
    // One that only matches loosely doesn't count, however lately it was used.
    expect(pick({}, [two[0], { ...two[1], kind: "base", usedAt: 9 }], all)).toBe("a");
  });

  it("the password step carries on with whoever the step before was for", () => {
    const two = [{ ...plain, usedAt: 9 }, { ...plain, id: "b", username: "Bob" }];
    const next = { kind: "password-next" };
    expect(pick(next, two, { ...all, typedUser: "bob" })).toBe("b");
    expect(pick(next, two, { ...all, typedUser: "carol", flowItem: "a" })).toBeNull();
    expect(pick(next, two, { ...all, flowItem: "b" })).toBe("b");
    expect(pick({ kind: "email-first" }, [{ ...plain, username: undefined }], all)).toBeNull();
    // Nothing known about the step before: the page has to say more for itself.
    expect(loginToFillOnOpen({ ...signin, ...next }, [plain], all)).toEqual({ id: "a", care: "lone" });
    expect(loginToFillOnOpen({ ...signin, ...next }, [{ ...plain, username: undefined }], all)?.care).toBe("page");
    expect(loginToFillOnOpen(signin, [ok], all)?.care).toBe("asked");
    expect(loginToFillOnOpen(signin, [plain], all)?.care).toBe("page");
  });

  it("plain http only where the caller allows, and hostile look-alikes of localhost don't pass", () => {
    const allowPlainHttp = (u: URL) => u.hostname === "localhost" || u.hostname.endsWith(".localhost");
    expect(pick({ url: "http://localhost:8111/login" }, [ok], { allowPlainHttp })).toBe("a");
    expect(pick({ url: "http://localhost.evil.test/login" }, [ok], { allowPlainHttp })).toBeNull();
    expect(pick({ url: "http://localhost@evil.test/login" }, [ok], { allowPlainHttp })).toBeNull();
    expect(pick({ url: "ftp://localhost/login" }, [ok], { allowPlainHttp: () => true })).toBeNull();
  });
});

describe("a form that says it's a way in", () => {
  const says = (html: string, button = false) => {
    set(html);
    document.title = "";
    const { best } = analyzePage(document, DOM);
    return best ? saysSignIn(best, document, button) : null;
  };

  it("its button, its heading or its autocomplete", () => {
    expect(says(`<form><input name="user"><input type="password" name="pw"><button>Log in</button></form>`)).toBe(true);
    expect(says(`<form><input name="user"><input type="password" name="pw"><button>Anmelden</button></form>`)).toBe(true);
    expect(says(`<form><h2>Sign in</h2><input name="user"><input type="password" name="pw"><button>Go</button></form>`)).toBe(true);
    expect(says(`<form><input name="user"><input type="password" name="pw" autocomplete="current-password"><button>OK</button></form>`)).toBe(true);
  });

  it("not a mail server's settings, a new user, or a lone box that only saves", () => {
    expect(says(`<form><h2>Mail server</h2><input name="user"><input type="password" name="pw"><button>Save</button></form>`)).toBe(false);
    expect(says(`<form><h2>Users</h2><input name="user"><input type="password" name="pw"><button>Add user</button></form>`)).toBe(false);
    expect(says(`<form><h2>Sign in</h2><input name="user"><input type="password" name="pw"><button>Save</button></form>`)).toBe(false);
    expect(says(`<form><h2>Sign in settings</h2><input type="password" name="password"><button>Confirm</button></form>`, true)).toBe(false);
    expect(says(`<form><input type="password" name="password"><button>Log in</button></form>`, true)).toBe(true);
  });
});

describe("IntersectionObserver v2 as an extra check", () => {
  const box = () => {
    set(`<div id="m"></div>`);
    return document.getElementById("m")!;
  };
  const state = { shownAt: 0, rect: { left: 0, top: 0, width: 0, height: 0 } };

  it("has no effect where the browser doesn't have it", () => {
    expect(visibilityV2(false, undefined)).toBeUndefined();
    expect(visibilityV2(false, false)).toBeUndefined();
  });

  it("where it does, no reading yet counts as not visible", () => {
    expect(visibilityV2(true, undefined)).toBe(false);
    expect(visibilityV2(true, false)).toBe(false);
    expect(visibilityV2(true, true)).toBe(true);
  });

  it("not visible stops a click that every other check would pass", () => {
    expect(checkAtClick(box(), state, { now: 1000, isTrusted: true, visibleV2: false })).toEqual({ ok: false, reason: "not-visible" });
  });

  it("the dwell still comes first", () => {
    expect(checkAtClick(box(), state, { now: 10, isTrusted: true, visibleV2: false })).toEqual({ ok: false, reason: "too-fast" });
  });
});

describe("rules pack contents", () => {
  const seed = new Uint8Array(32).fill(7);
  const pub = ed25519Public(seed);
  const sign = (pack: unknown) => {
    const bytes = utf8(JSON.stringify(pack));
    return { pack: b64u(bytes), signature: b64u(ed25519Sign(seed, signingInput("rules_pack", [bytes]))) };
  };

  it("takes the known fields, and refuses anything else", () => {
    expect(openSignedPack(sign({ version: 1, rules: [{ host: "a.example", username: "#u", password: "#p", submit: "#s", otp: "#o", never: false }] }), pub).rules).toHaveLength(1);
    for (const extra of [{ script: "alert(1)" }, { eval: "x" }, { onload: "y" }, { __proto__x: 1 }]) {
      expect(() => openSignedPack(sign({ version: 1, rules: [{ host: "a.example", ...extra }] }), pub), JSON.stringify(extra)).toThrow(/malformed/);
    }
  });

  it("sign-pack.mjs signs what openSignedPack checks, with a key from a file", async () => {
    const { execFileSync } = await import("node:child_process");
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-sign-pack-"));
    const script = path.resolve(process.cwd(), "../passwords/extension/rules/sign-pack.mjs");
    const key = path.join(dir, "key.jwk.json");
    const made = execFileSync(process.execPath, [script, "--new-key", key], { encoding: "utf8" });
    const publicKey = made.trim().split(/\r?\n/).at(-1)!;
    const packFile = path.join(dir, "pack.json");
    const sigFile = path.join(dir, "pack.sig");
    fs.writeFileSync(packFile, JSON.stringify({ version: 3, rules: [{ host: "a.example", username: "#u" }] }));
    execFileSync(process.execPath, [script, "--key", key, "--in", packFile, "--out", sigFile], { encoding: "utf8" });
    const signed = { pack: b64u(new Uint8Array(fs.readFileSync(packFile))), signature: fs.readFileSync(sigFile, "utf8") };
    expect(openSignedPack(signed, fromB64u(publicKey)).version).toBe(3);
    // Not with another key, and it won't overwrite a key that exists.
    expect(() => openSignedPack(signed, pub)).toThrow(/signed/);
    expect(() => execFileSync(process.execPath, [script, "--new-key", key], { encoding: "utf8", stdio: "pipe" })).toThrow();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("the pack in the repo is signed by the key that's pinned for it", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const dir = path.resolve(process.cwd(), "../passwords/extension");
    const keySource = fs.readFileSync(path.join(dir, "src/rules-key.ts"), "utf8");
    // The owner's key once there is one, and until then the test key on an empty pack.
    const release = /RELEASE_PUBLIC_KEY: string \| null = "([^"]+)"/.exec(keySource)?.[1];
    const key = release ?? /__TEST_BUILD__ \? "([^"]+)"/.exec(keySource)![1];
    const signed = { pack: b64u(new Uint8Array(fs.readFileSync(path.join(dir, "rules/pack.json")))), signature: fs.readFileSync(path.join(dir, "rules/pack.sig"), "utf8").trim() };
    const pack = openSignedPack(signed, fromB64u(key));
    if (!release) expect(pack.rules).toEqual([]);
  });
});

describe("offers from a subdomain", () => {
  const at = { kind: "signin" as const, host: "evil.bank.test", url: "https://evil.bank.test/login", at: 1, username: "ana", password: "typed-here" };

  it("can't change what's saved for the parent: a new login at most", () => {
    const offer = decideOffer(at, [], [], [{ id: "bank", username: "ana", password: "real-one" }]);
    expect(offer?.kind).toBe("save");
    expect(offer?.itemId).toBeUndefined();
  });

  it("isn't asked about a password the parent's login already has", () => {
    expect(decideOffer({ ...at, password: "real-one" }, [], [], [{ id: "bank", username: "ana", password: "real-one" }])).toBeNull();
  });

  it("an exact host still updates", () => {
    expect(decideOffer(at, [{ id: "own", username: "ana", password: "old" }], [])).toMatchObject({ kind: "update", itemId: "own" });
  });
});

describe("fill asks before every box", () => {
  it("skips a box it's told not to fill, and one the page swapped in", async () => {
    set(`<form><input id="u" name="user"><input id="p" type="password" name="pw"><button>Log in</button></form>`);
    const { best } = analyzePage(document, DOM);
    const results = await fillFields(best!.fields, { username: "ana", password: "secret" }, undefined, (el) => el.id !== "p");
    expect((document.getElementById("u") as HTMLInputElement).value).toBe("ana");
    expect((document.getElementById("p") as HTMLInputElement).value).toBe("");
    expect(results.find((r) => r.el.id === "p")?.method).toBe("skipped");
  });

  it("a relocated box goes through the same check", async () => {
    set(`<form><input id="u" name="user"><input id="p" type="password" name="pw"><button>Log in</button></form>`);
    const { best } = analyzePage(document, DOM);
    const pw = best!.fields.find((f) => f.role === "password")!;
    pw.el.remove();
    const swapped = document.createElement("input");
    swapped.id = "swapped";
    document.body.appendChild(swapped);
    await fillFields(best!.fields, { username: "ana", password: "secret" }, () => swapped, (el) => el.id !== "swapped");
    expect(swapped.value).toBe("");
  });
});

// General rules taken from the blind sets' failures. Each is written as its own small page,
// not a copy of any fixture.
describe("lessons from the blind sets", () => {
  const kinds = () => analyzePage(document, DOM).forms.filter((f) => f.fields.length).map((f) => f.kind);

  it("a lone email box isn't the start of a sign-in because of a Log in button above it", () => {
    set(`<div id="app"><div><b>Site</b><input type="search" placeholder="Search"><button type="button">Log in</button></div><p>News</p><div><span>Alerts for your area</span><input type="email" name="email" placeholder="you@example.test"></div></div>`);
    expect(kinds()).toEqual([]);
  });

  it("the same box with its own Continue after it still is", () => {
    set(`<div><h1>Sign in</h1><input type="email" name="email" autocomplete="username"><button type="button">Continue</button></div>`);
    expect(analyzePage(document, DOM).best?.kind).toBe("email-first");
  });

  it("an account box that calls itself the username, with only an arrow button named Next", () => {
    set(`<div><div>nas01</div><input name="username" placeholder="Account" autocomplete="username"><button type="button" aria-label="Next">&rarr;</button></div>`);
    expect(analyzePage(document, DOM).best?.kind).toBe("email-first");
  });

  it("nothing behind an open modal: an inert page can't be typed into", () => {
    set(`<div inert><form><input name="user"><input type="password" name="pw"><button>Log in</button></form></div>`);
    expect(kinds()).toEqual([]);
  });

  it("a password strength tester isn't a sign-in", () => {
    set(`<div><h1>How strong is your password?</h1><form><input type="password" placeholder="Type an example"><button>Check</button></form></div>`);
    expect(kinds()).toEqual([]);
  });

  it("a lone password with a Save button on a settings page isn't one either", () => {
    set(`<form><h2>Backups</h2><input type="password" name="archive_pw"><button>Save</button></form>`);
    expect(kinds()).toEqual([]);
  });

  it("but a lone password asked for in any wording is", () => {
    set(`<dialog open><h2>You've been away a while</h2><form><input type="password" aria-label="Password"><button>Carry on</button></form></dialog>`);
    expect(analyzePage(document, DOM).best?.kind).toBe("password-next");
  });

  it("a masked signing secret on a webhook page is configuration, and a web address isn't a username", () => {
    set(`<form><h1>Webhook</h1><label for="u">Payload URL</label><input id="u" name="url" type="url"><label for="r">Retries</label><input id="r" type="number" value="3"><label for="s">Signing secret</label><input id="s" type="password"><button>Save changes</button></form>`);
    expect(kinds()).toEqual([]);
  });

  it("a secret key beside a username is a login", () => {
    set(`<form><h1>Sign in</h1><label for="a">Username</label><input id="a" name="accessKey"><label for="k">Secret key</label><input id="k" type="password" name="secretKey"><button>Login</button></form>`);
    expect(analyzePage(document, DOM).best?.kind).toBe("signin");
  });

  it("a wireless settings page sets a network, whatever its heading says", () => {
    set(`<form><h1>Wireless</h1><label for="n">Network Name</label><input id="n" name="ssid_5g" value="home-7F"><label for="sec">Security</label><select id="sec"><option>WPA2-PSK</option><option>WPA3-SAE</option></select><label for="k">Password</label><input id="k" type="password"><button>Save</button></form>`);
    expect(kinds()).toEqual([]);
  });

  it("a router's own admin login is still a login", () => {
    set(`<form><h2>Authorization Required</h2><p>Router gw01</p><label for="u">Username</label><input id="u" name="luci_username" value="root"><label for="p">Password</label><input id="p" type="password" name="luci_password"><input type="submit" value="Login"></form>`);
    expect(analyzePage(document, DOM).best?.fields.map((f) => f.role)).toEqual(["username", "password"]);
  });

  it("a button named only by aria-labelledby is read", () => {
    set(`<form><h1>Sign in</h1><input type="email" name="email" autocomplete="username"><span><input type="submit" id="go" aria-labelledby="go-t"><span id="go-t">Continue</span></span></form>`);
    const best = analyzePage(document, DOM).best;
    expect(best?.kind).toBe("email-first");
    expect(best?.submit?.id).toBe("go");
  });

  it("a confirm box is the one whose words say so, not the one named pass2", () => {
    set(`<form><h1>Update your sign-in secret</h1><div><span>Existing</span><input name="pass1" type="password" autocomplete="new-password"></div><div><span>Replacement</span><input name="pass2" type="password" autocomplete="current-password"></div><div><span>Replacement again</span><input name="pass3" type="password"></div><button>Update</button></form>`);
    expect(analyzePage(document, DOM).best?.fields.map((f) => `${(f.el as HTMLInputElement).name}=${f.role}`)).toEqual(["pass1=current-password", "pass2=new-password", "pass3=confirm-password"]);
  });

  it("a text box captioned as the digits on the back of the card is its security code", () => {
    set(`<form><h2>Make a donation</h2><div><div>Card number</div><input name="pan" autocomplete="cc-number"></div><div><div>3 digits on the back of your card</div><input name="sc" type="text" maxlength="4"></div><button>Send my gift</button></form>`);
    const best = analyzePage(document, DOM).best;
    expect(best?.kind).toBe("card");
    expect(best?.fields.find((f) => (f.el as HTMLInputElement).name === "sc")?.role).toBe("card-cvv");
  });
});

describe("dates that aren't a card's expiry", () => {
  const rental = `<iframe></iframe><form><h2>Previous address</h2>
    <label for="e">Contact Email</label><input id="e" type="email">
    <label for="p">Contact Phone</label><input id="p" type="tel">
    <label for="s">Date started living here *</label><input id="s" placeholder="dd/mm/yyyy">
    <label for="f">Date finished living here</label><input id="f" placeholder="dd/mm/yyyy">
    <button>Save</button></form>`;

  it("a day/month/year box on a form with no card is nothing of ours", () => {
    set(rental);
    const page = analyzePage(document, DOM);
    expect(page.forms.some((f) => f.kind === "card")).toBe(false);
    const dated = page.forms.flatMap((f) => f.fields).filter((f) => ["s", "f"].includes((f.el as HTMLInputElement).id));
    expect(dated).toEqual([]);
  });

  it("a date picker and a date of birth aren't an expiry either", () => {
    set(`<iframe></iframe><form><label for="dob">Date of birth</label><input id="dob" type="date"><label for="moved">Moved in (MM/DD/YYYY)</label><input id="moved"><button>Next</button></form>`);
    expect(analyzePage(document, DOM).forms.some((f) => f.kind === "card")).toBe(false);
  });

  it("a real expiry still reads as one", () => {
    set(`<form><h2>Payment</h2><input autocomplete="cc-number"><label for="x">Expiry</label><input id="x" placeholder="MM/YY"><input id="mm" placeholder="MM"><input id="yy" placeholder="YYYY"><button>Pay now</button></form>`);
    const { best } = analyzePage(document, DOM);
    expect(best?.kind).toBe("card");
    expect(best?.fields.map((f) => f.role)).toEqual(expect.arrayContaining(["card-number", "card-exp", "card-exp-month", "card-exp-year"]));
  });
});
