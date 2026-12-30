// @vitest-environment node
// What the desktop app gets of the vault while it books (passwords/extension/src/applogin.ts):
// which logins it is offered for a page, and which it may take without the person.
import { describe, expect, it } from "vitest";

import { matchItems } from "./core/match";
import type { Item } from "./core/model";

// Loaded by a path the main app's type check doesn't follow (see extclipboard.test.ts).
const APPLOGIN = "../../../passwords/extension/src/applogin";
const { answerAppLogin, mayFillAt } = (await import(/* @vite-ignore */ APPLOGIN)) as {
  answerAppLogin: (m: object, d: object) => Promise<{ locked: boolean; logins?: { id: string; name: string; guarded: boolean }[]; login?: { username: string; password: string; code: boolean } | null; code?: string | null }>;
  mayFillAt: (url: string, local?: boolean) => boolean;
};

const login = (id: string, url: string, more: object = {}) =>
  ({ id, vaultId: "own", body: { kind: "login", title: id, username: `${id}@example.test`, password: `secret-${id}`, urls: [{ url }], ...more } }) as unknown as Item;

const items = [
  login("salon", "https://salon.example"),
  login("salon-two", "https://salon.example/login"),
  login("asks", "https://asks.example", { reprompt: true }),
  login("shared", "https://shared.example"),
  login("maybe", "https://maybe.example", { tags: ["unconfirmed"] }),
  login("code", "https://code.example", { totp: { secret: "x" } }),
  login("nas", "http://nas.example"),
  login("local", "http://127.0.0.1:8199"),
  login("empty", "https://empty.example", { password: "" }),
];
const deps = (unlocked = true) => ({
  connected: true,
  unlocked,
  matches: (url: string) => matchItems(unlocked ? items : [], url),
  canReveal: (i: Item) => i.id !== "shared",
  code: async () => "123456",
  unconfirmed: "unconfirmed",
});
const list = async (url: string, more: object = {}) => (await answerAppLogin({ t: "appLogins", url, ...more }, deps())).logins ?? [];
const take = (url: string, itemId: string, more: object = {}) => answerAppLogin({ t: "appLogin", url, itemId, what: "login", ...more }, deps());

describe("a login for a booking", () => {
  it("is offered by the vault's own rules, without what opens it", async () => {
    expect((await list("https://salon.example/book")).map((l) => l.id)).toEqual(["salon", "salon-two"]);
    expect(JSON.stringify(await list("https://salon.example/book"))).not.toContain("secret");
    expect(await list("https://salon.example.evil.example/")).toEqual([]);
    expect(await list("https://sa1on.example/")).toEqual([]);
    expect(await list("https://empty.example/")).toEqual([]);
  });

  it("goes over https only", async () => {
    expect(await list("http://salon.example/")).toEqual([]);
    expect(await list("http://nas.example/")).toEqual([]);
    expect(await list("http://127.0.0.1:8199/")).toEqual([]);
    expect((await list("http://127.0.0.1:8199/", { local: true })).map((l) => l.id)).toEqual(["local"]);
    expect(await list("http://nas.example/", { local: true })).toEqual([]);
    for (const no of ["", "javascript:1", "chrome-extension://x/vault.html", "https://a:b@salon.example/"]) expect(mayFillAt(no, true)).toBe(false);
  });

  it("is given for the page it fits, and for no other", async () => {
    expect((await take("https://salon.example/", "salon")).login).toEqual({ username: "salon@example.test", password: "secret-salon", code: false });
    expect((await take("https://other.example/", "salon")).login).toBeNull();
    expect((await take("http://salon.example/", "salon")).login).toBeNull();
    expect((await take("https://salon.example/", "code")).login).toBeNull();
  });

  it("waits for the person where Passwords does", async () => {
    for (const id of ["asks", "shared", "maybe"]) {
      expect((await list(`https://${id}.example/`))[0]).toMatchObject({ id, guarded: true });
      expect((await take(`https://${id}.example/`, id)).login).toBeNull();
      expect((await take(`https://${id}.example/`, id, { what: "code" })).code).toBeUndefined();
    }
  });

  it("gives a code only for its own site", async () => {
    expect((await take("https://code.example/2fa", "code", { what: "code" })).code).toBe("123456");
    expect((await take("https://salon.example/", "code", { what: "code" })).code).toBeUndefined();
  });

  it("gives nothing while the vault is locked", async () => {
    const locked = await answerAppLogin({ t: "appLogin", url: "https://salon.example/", itemId: "salon", what: "login" }, deps(false));
    expect(locked).toEqual({ locked: true, logins: [] });
    // Where there is no vault, there is nothing to unlock.
    const none = await answerAppLogin({ t: "appLogins", url: "https://salon.example/" }, { ...deps(false), connected: false });
    expect(none).toMatchObject({ locked: false, logins: [] });
  });
});
