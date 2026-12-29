// The small pieces behind the screens: the clipboard, what's used often, the check-up, the layout.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { checkIsDue, checkUp, couldBeBetter, countsOf, EMPTY_CHECK, reasonText, toChange } from "./checkup";
import { Clip, type ClipState } from "./clip";
import { sha1Hex } from "./health";
import { lookBody, readLook } from "./look";
import { type Item, type ItemBody, newBody } from "./model";
import { type Chip, fits, inFours, linesOf, mainLine, nextLine, ranked, secondLine, siteOf } from "./show";
import { siteFrom, SITES, suggestSites, usualName } from "./sites";
import { movedUses, oftenUsed, used, type Uses } from "./uses";

const NOW = Date.parse("2026-12-30T00:00:00Z");
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
let n = 0;
function login(title: string, password: string, more: Partial<ItemBody> = {}): Item {
  return { id: `i${++n}`, vaultId: "own", revision: 1, deleted: false, updatedAt: ago(1), body: { ...newBody("login", title, { password, urls: [{ url: `https://${title.toLowerCase()}.example` }] }), passwordChangedAt: ago(10), createdAt: ago(10), ...more } };
}

describe("the clipboard", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function make(opts: { front?: () => boolean; read?: () => Promise<string | null> } = {}) {
    let there = "";
    const seen: (ClipState | null)[] = [];
    const clip = new Clip({ write: async (t) => void (there = t), clear: async () => void (there = ""), inFront: opts.front, read: opts.read ?? (async () => there) }, (s) => seen.push(s));
    return { clip, seen, there: () => there, put: (t: string) => (there = t) };
  }

  it("clears a secret when its time is up, and leaves a username", async () => {
    const c = make();
    await c.clip.copy("s3cret", "Password", 30);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(c.there()).toBe("s3cret");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(c.there()).toBe("");
    expect(c.clip.state).toEqual({ step: "cleared", what: "Password" });
    await c.clip.copy("mara", "Username", null);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(c.there()).toBe("mara");
  });

  it("says it couldn't, and tries again as soon as the page is in front", async () => {
    let front = false;
    const c = make({ front: () => front });
    await c.clip.copy("s3cret", "Password", 10);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(c.clip.state).toEqual({ step: "stuck", what: "Password" });
    expect(c.there()).toBe("s3cret");
    // Not to be waved away while it's true.
    c.clip.dismiss();
    expect(c.clip.state?.step).toBe("stuck");
    await c.clip.again();
    expect(c.clip.state?.step).toBe("stuck");
    front = true;
    await c.clip.again();
    expect(c.there()).toBe("");
    expect(c.clip.state?.step).toBe("cleared");
  });

  it("leaves something else that was copied since", async () => {
    const c = make();
    await c.clip.copy("s3cret", "Password", 10);
    c.put("a recipe");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(c.there()).toBe("a recipe");
    expect(c.clip.state?.step).toBe("replaced");
  });

  it("clears where it can't look, and not after something newer was copied here", async () => {
    const c = make({ read: async () => null });
    await c.clip.copy("one", "Password", 10);
    await vi.advanceTimersByTimeAsync(8_000);
    await c.clip.copy("two", "Code", 10);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(c.there()).toBe("two");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(c.there()).toBe("");
    await c.clip.copy("three", "Password", 10);
    c.clip.replaced();
    c.put("own words");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(c.there()).toBe("own words");
  });
});

describe("often used", () => {
  it("puts what's kept on top first, then what's used most, and forgets slowly", () => {
    const [a, b, c, d] = [login("A", "x"), login("B", "x", { favorite: true }), login("C", "x"), login("D", "x")];
    let uses: Uses = {};
    for (let i = 0; i < 3; i++) uses = used(uses, c.id, NOW);
    for (let i = 0; i < 2; i++) uses = used(uses, a.id, NOW);
    uses = used(uses, d.id, NOW);
    expect(oftenUsed([a, b, c, d], uses, 6, NOW).map((i) => i.body.title)).toEqual(["B", "C", "A"]);
    expect(oftenUsed([a, b, c, d], uses, 2, NOW).map((i) => i.body.title)).toEqual(["B", "C"]);
    expect(oftenUsed([a, b, c, d], uses, 6, NOW + 60 * DAY).map((i) => i.body.title)).toEqual(["B"]);
    expect(oftenUsed([a, b], {}, 6, NOW).map((i) => i.body.title)).toEqual(["B"]);
    const moved = movedUses(uses, c.id, "new");
    expect(moved[c.id]).toBeUndefined();
    expect(moved.new).toEqual(uses[c.id]);
  });

  it("doesn't grow without end", () => {
    let uses: Uses = {};
    for (let i = 0; i < 700; i++) uses = used(uses, `x${i}`, NOW + i);
    expect(Object.keys(uses)).toHaveLength(500);
    expect(uses.x699).toBeDefined();
  });
});

describe("the check-up", () => {
  it("stops the moment the vault locks, and doesn't start over next time", async () => {
    const all = Array.from({ length: 300 }, (_, i) => login(`Site ${i}`, `Tst-${i}-kettle`));
    let seen = 0;
    let kept = EMPTY_CHECK;
    const stop = (done: number) => {
      seen = done;
      if (done === 260) throw new Error("locked");
    };
    await expect(checkUp(all, EMPTY_CHECK, { now: NOW, onProgress: stop, keep: (n) => (kept = n) })).rejects.toThrow("locked");
    expect(seen).toBe(260);
    expect(Object.keys(kept.known)).toHaveLength(250);
    expect(kept.at).toBeNull();
    const done = await checkUp(all, kept, { now: NOW });
    expect(Object.keys(done.known)).toHaveLength(300);
  });

  const strong = "vR7!pudding-Quay-92";
  it("shows each login once, under its worst reason, worst first", async () => {
    const leaked = login("Origin", "Tr4mline-Kettle", { passwordChangedAt: ago(900) });
    const easy = login("Kmart", "kmart2019");
    const same = [login("Netflix", "Sunflower-22-Gate-o"), login("Bunnings", "Sunflower-22-Gate-o")];
    const old = login("School", "Blue-kite-204-anvil!", { passwordChangedAt: ago(1000) });
    const fine = login("Bank", strong);
    const all = [fine, old, ...same, easy, leaked, login("Gone", "kmart2019", { archived: true })];
    const hash = await sha1Hex("Tr4mline-Kettle");
    const prefixes: string[] = [];
    const range = async (p: string) => {
      prefixes.push(p);
      return p === hash.slice(0, 5) ? `${hash.slice(5)}:41\r\n${"0".repeat(35)}:0` : `${"0".repeat(35)}:0`;
    };
    const note = await checkUp(all, EMPTY_CHECK, { range, now: NOW });
    const list = toChange(all, note, NOW);
    expect(list.map((f) => [f.item.body.title, f.reason])).toEqual([["Origin", "leaked"], ["Kmart", "easy"], ["Netflix", "reused"], ["Bunnings", "reused"], ["School", "old"]]);
    expect(list.map((f) => reasonText(f, NOW))).toEqual(["Seen in a leak, so strangers may have it", "Easy to guess", "The same password as one other", "The same password as one other", "2 years old"]);
    expect(countsOf(list)).toEqual({ weak: 1, reused: 2, breached: 1, old: 1 });
    // Five characters, once per password, and nothing that says what it is in the note.
    expect(prefixes.every((p) => /^[0-9A-F]{5}$/.test(p))).toBe(true);
    expect(prefixes).toHaveLength(5);
    expect(JSON.stringify(note)).not.toMatch(/Sunflower|kmart2019|Tr4mline/);
    expect(checkIsDue(note, NOW + DAY - 1)).toBe(false);
    expect(checkIsDue(note, NOW + DAY)).toBe(true);
  });

  it("asks about one changed login only, and drops what was fixed at once", async () => {
    const a = login("A", "password1");
    const b = login("B", strong);
    let asked = 0;
    const range = async () => (asked++, "");
    const note = await checkUp([a, b], EMPTY_CHECK, { range, now: NOW });
    expect(asked).toBe(2);
    expect(toChange([a, b], note, NOW)).toHaveLength(1);
    const fixed = { ...a, body: { ...a.body, password: "Harbour!62violet-Tern", passwordChangedAt: ago(0) } };
    expect(toChange([fixed, b], note, NOW)).toHaveLength(0);
    const next = await checkUp([fixed, b], note, { range, now: NOW + 1000 });
    expect(asked).toBe(3);
    expect(next.at).toBe(note.at);
    await checkUp([fixed, b], next, { range, now: NOW + 2 * DAY });
    expect(asked).toBe(5);
  });

  it("keeps what it knew when the server can't be reached, and stays due", async () => {
    const a = login("A", "Harbour!62violet-Tern");
    const note = { v: 1 as const, at: ago(3), known: {} };
    const first = await checkUp([a], note, { range: async () => { throw new Error("offline"); }, now: NOW });
    expect(first.at).toBe(note.at);
    expect(checkIsDue(first, NOW)).toBe(true);
    expect(toChange([a], first, NOW)).toEqual([]);
  });

  it("offers codes and passkeys apart, and leaves things at home alone", () => {
    const git = login("Git", strong, { urls: [{ url: "https://github.com" }] });
    const shop = login("Shop", strong, { urls: [{ url: "https://shop.example" }] });
    const nas = login("Nas", strong, { urls: [{ url: "http://nas:5000/" }] });
    const plain = login("Plain", strong, { urls: [{ url: "http://plain.example/" }] });
    const r = couldBeBetter([git, shop, nas, plain], { twofa: { "shop.example": { documentation: "https://x" }, "github.com": {} }, passkeys: { "github.com": {} } });
    expect(r.passkeys.map((i) => i.id)).toEqual([git.id]);
    expect(r.codes.map((x) => x.item.id)).toEqual([shop.id]);
    expect(r.http.map((i) => i.id)).toEqual([plain.id]);
  });
});

describe("the layout", () => {
  it("is the list until someone chooses, only from their own vault, and keeps what it doesn't know", () => {
    expect(readLook([], "own").look.layout).toBe("list");
    const body = lookBody(null, { layout: "wallet" });
    const item: Item = { id: "l", vaultId: "own", revision: 1, deleted: false, updatedAt: ago(0), body: { ...body, prefs: { ...body.prefs, later: 1 } } };
    expect(readLook([item], "own").look.layout).toBe("wallet");
    expect(readLook([item], "other").look.layout).toBe("list");
    expect(readLook([item], null).look.layout).toBe("list");
    expect(lookBody(item.body, { layout: "list" }).prefs).toEqual({ layout: "list", later: 1 });
    expect(readLook([{ ...item, body: { ...item.body, prefs: { layout: "<b>" } } }], "own").look.layout).toBe("list");
  });
});

describe("what an entry shows", () => {
  const make = (kind: ItemBody["kind"], title: string, extra: Partial<ItemBody>): Item => ({ id: title, vaultId: "own", revision: 1, deleted: false, updatedAt: ago(0), body: newBody(kind, title, extra) });

  it("copies the password first and then offers the code, or the back of a card", () => {
    const git = make("login", "Git", { username: "mara", password: "x", totp: { secret: "GEZDGNBV" }, urls: [{ url: "https://www.git.example/a" }] });
    expect(linesOf(git).map((l) => l.id)).toEqual(["username", "password", "code"]);
    expect(mainLine(git)?.id).toBe("password");
    expect(nextLine(git, "username")?.id).toBe("password");
    expect(nextLine(git, "password")?.id).toBe("code");
    expect(nextLine(git, "code")).toBeNull();
    expect(siteOf(git)).toBe("git.example");
    const card = make("card", "Visa", { cardNumber: "4111 1111 1111 1111", cardCvv: "123", cardExpMonth: "4", cardExpYear: "2031" });
    expect(linesOf(card).map((l) => [l.id, l.value])).toEqual([["cardNumber", "4111 1111 1111 1111"], ["expires", "04/31"], ["cardCvv", "123"]]);
    expect(nextLine(card, "cardNumber")?.id).toBe("cardCvv");
    expect(secondLine(card, "Card")).toBe("Ends in 1111");
    expect(inFours("4111-1111-1111-1111")).toBe("4111 1111 1111 1111");
  });

  it("gives nothing secret where someone may only fill", () => {
    const wifi = make("wifi", "Home", { ssid: "Net", wifiPassword: "pw", fields: [{ name: "Pin", value: "1", type: "hidden" }, { name: "Room", value: "Hall", type: "text" }] });
    expect(linesOf(wifi, true).map((l) => l.label)).toEqual(["Network", "Room"]);
    expect(mainLine(make("login", "A", { username: "u", password: "p", totp: { secret: "GEZDGNBV" } }), true)?.id).toBe("username");
    expect(nextLine(make("login", "A", { username: "u", password: "p" }), "username", true)).toBeNull();
  });

  it("puts each entry under one of the four", () => {
    const code = make("login", "a", { totp: { secret: "GEZDGNBV" } });
    expect(["all", "codes", "cards", "other"].map((c) => fits(code, c as Chip))).toEqual([true, true, false, false]);
    expect(fits(make("document", "Passport", {}), "cards")).toBe(true);
    expect(fits(make("note", "n", {}), "other")).toBe(true);
    expect(fits(make("login", "n", {}), "other")).toBe(false);
  });

  it("finds the likely one first", () => {
    const items = ["Annette's Netflix", "Internet", "Netball club", "Netflix", "Planet Fitness"].map((t) => make("login", t, {}));
    expect(ranked(items, "net", {}, NOW).map((i) => i.id)).toEqual(["Netball club", "Netflix", "Annette's Netflix", "Internet", "Planet Fitness"]);
    expect(ranked(items, "net", { Netflix: [3, NOW] }, NOW)[0].id).toBe("Netflix");
  });
});

describe("adding a login", () => {
  it("knows an address from a name, and a name from an address", () => {
    expect(suggestSites("dis").map((s) => s.name)).toEqual(["Discord", "Disney+"]);
    expect(siteFrom("netflix")).toEqual({ title: "Netflix", url: "https://netflix.com" });
    expect(siteFrom("https://www.github.com/login")).toEqual({ title: "GitHub", url: "https://www.github.com/login" });
    expect(siteFrom("shop.example.org")).toEqual({ title: "Shop", url: "https://shop.example.org" });
    expect(siteFrom("http://192.168.1.4:5000")).toEqual({ title: "192.168.1.4:5000", url: "http://192.168.1.4:5000" });
    expect(siteFrom("Mum's old router")).toEqual({ title: "Mum's old router", url: null });
    expect(siteFrom("Dr. Smith")).toEqual({ title: "Dr. Smith", url: null });
    expect(siteFrom("4.5")).toEqual({ title: "4.5", url: null });
  });

  it("has only whole addresses in its list, each name once", () => {
    for (const s of SITES) expect(s.host).toMatch(/^[a-z0-9.-]+\.[a-z]{2,}$/);
    expect(new Set(SITES.map((s) => s.name)).size).toBe(SITES.length);
  });

  it("fills in the usual email, and nothing when there isn't one", () => {
    expect(usualName(["a@x.example", "mara", "a@x.example", "mara", undefined])).toBe("a@x.example");
    expect(usualName(["a@x.example"])).toBe("");
    expect(usualName([])).toBe("");
  });
});
