// The extension's passkey requests (passwords/extension/src/passkeys.ts), with a stand-in browser
// and vault: one window a tab, a retry that isn't refused, and the other way of signing for a
// passkey brought over from another manager, offered only straight after a try.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { fromB64u } from "./core/bytes";
import { makeCredential } from "./core/passkey";
import type { Passkey } from "./core/model";

const GUID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const GUID_ID = "PyUE4E-JQdOaDAMF6CwzAQ";
const ORIGIN = "https://id.shop.example";
const EXT = "chrome-extension://abc/";

type Out = Record<string, any>;
let handle: (msg: Out, sender: Out, client: () => unknown, person: () => Promise<boolean>, changed: undefined, guard: unknown) => Promise<any>;
const windows: { id: number; url: string; open: boolean }[] = [];

const event = () => ({ addListener: () => undefined });
vi.stubGlobal("chrome", {
  runtime: { getURL: (p: string) => EXT + p, id: "abc" },
  windows: {
    create: async ({ url }: { url: string }) => {
      const w = { id: windows.length + 1, url, open: true };
      windows.push(w);
      return w;
    },
    remove: async (id: number) => void (windows.find((w) => w.id === id)!.open = false),
    onRemoved: event(),
  },
  tabs: { onRemoved: event(), get: async () => null, sendMessage: async () => undefined },
  webNavigation: { onCommitted: event() },
  storage: { session: { get: async () => ({}), set: async () => undefined } },
});

beforeAll(async () => {
  // Loaded by a path the main app's type check doesn't follow (see extclipboard.test.ts).
  const MOD = "../../../passwords/extension/src/passkeys";
  handle = (await import(/* @vite-ignore */ MOD)).handlePasskey;
});

let item: { id: string; body: Out };
let credentialId = GUID;
const client = {
  unlocked: true,
  allItems: () => [item],
  get: () => item,
  update: async (_: string, body: Out) => void (item = { ...item, body }),
  sync: async () => undefined,
  personalVaultId: async () => "v",
};
const guard = { store: { getMeta: async () => undefined, setMeta: async () => undefined, deleteMeta: async () => undefined }, lockOut: async () => undefined, unlock: async () => undefined };
const ask = (msg: Out, sender: Out) => handle(msg, sender, () => client, async () => true, undefined, guard);
const page = (frameId = 0, tab = 7) => ({ url: `${ORIGIN}/login`, origin: ORIGIN, tab: { id: tab }, frameId });

async function passkey(over: Partial<Passkey> = {}) {
  const m = await makeCredential({ rpId: "shop.example", userHandle: "dWlk", userName: "ana", challenge: "Y2g", origin: ORIGIN, crossOrigin: false, uv: true, discoverable: true });
  item = { id: "i", body: { kind: "login", title: "Shop", passkeys: [{ ...m.passkey, credentialId, ...over }] } };
}
const request = (id: number, sender = page(), more: Out = {}) =>
  ask({ t: "pkRequest", id, op: "get", options: { rpId: "shop.example", challenge: "YzI", allow: [{ id: GUID_ID }] }, ...more }, sender);
const opened = async (n: number) => {
  await vi.waitFor(() => expect(windows.length).toBe(n));
  return windows[n - 1].url.split("id=")[1];
};
const inWindow = (id: string, msg: Out) => ask({ ...msg, id }, { url: `${EXT}passkey.html?id=${id}` });
const flags = (r: Out) => fromB64u(r.result.authenticatorData)[32];

/** One whole sign-in. Returns what the page got, and whether the other way was offered. */
async function signIn(n: number, other = false) {
  const next = windows.length + 1;
  const got = request(n);
  const id = await opened(next);
  const p = await inWindow(id, { t: "pkPrompt" });
  await inWindow(id, { t: "pkUnlock", password: "x" });
  await inWindow(id, { t: "pkAnswer", action: "use", credentialId, ...(other ? { otherWay: true } : {}) });
  return { r: await got, again: p.candidates[0].again as boolean };
}

describe("passkey requests", () => {
  beforeEach(() => {
    windows.length = 0;
  });

  it("gives a second press of the site's button a window of its own, in place of the first", async () => {
    await passkey();
    const first = request(1);
    await opened(1);
    // Asked again in the same breath: still one window, and that one is refused.
    expect(await request(2)).toMatchObject({ ok: false, name: "NotAllowedError" });
    expect(windows.length).toBe(1);
    // A moment later, it's someone pressing the button again.
    const real = Date.now;
    vi.spyOn(Date, "now").mockImplementation(() => real() + 5000);
    void request(2);
    await opened(2);
    expect(await first).toMatchObject({ ok: false, name: "NotAllowedError" });
    expect(windows.map((w) => w.open)).toEqual([false, true]);
    // A request with no click, or from a frame, doesn't push aside what the page asked.
    expect(await request(3, page(0), { noClick: true })).toMatchObject({ ok: false });
    expect(await request(3, page(5))).toMatchObject({ ok: false, name: "NotAllowedError" });
    expect(windows.map((w) => w.open)).toEqual([false, true]);

    vi.restoreAllMocks();
    // The page calls it off: the window goes, and nothing is in the way of the next.
    await ask({ t: "pkCancel", id: 99 }, page());
    expect(windows[1].open).toBe(true);
    await ask({ t: "pkCancel", id: 2 }, page(0, 8));
    expect(windows[1].open).toBe(true);
    await ask({ t: "pkCancel", id: 2 }, page());
    expect(windows[1].open).toBe(false);
  });

  it("offers the other way only after a try, and keeps it", async () => {
    credentialId = GUID;
    await passkey({ createdAt: "2024-03-10T00:00:00.000Z" });
    const one = await signIn(1);
    expect(one.again).toBe(false);
    expect(flags(one.r)).toBe(0x1d);
    const two = await signIn(2, true);
    expect(two.again).toBe(true);
    expect(flags(two.r)).toBe(0x05);
    await vi.waitFor(() => expect(item.body.passkeys[0].backedUp).toBe(false));
    expect(item.body.passkeys[0].signCount).toBeGreaterThan(1);
    expect(flags((await signIn(3)).r)).toBe(0x05);
  });

  it("never offers it for a passkey made here, or takes a page's word for it", async () => {
    const m = await makeCredential({ rpId: "shop.example", userHandle: "dWlk", userName: "ana", challenge: "Y2g", origin: ORIGIN, crossOrigin: false, uv: true, discoverable: true });
    credentialId = m.credentialId;
    item = { id: "i", body: { kind: "login", title: "Shop", passkeys: [m.passkey] } };
    for (const n of [1, 2]) {
      const next = windows.length + 1;
      const got = request(n, page(), { options: { rpId: "shop.example", challenge: "YzI", allow: [] } });
      const id = await opened(next);
      expect((await inWindow(id, { t: "pkPrompt" })).candidates[0].again).toBe(false);
      await inWindow(id, { t: "pkUnlock", password: "x" });
      await inWindow(id, { t: "pkAnswer", action: "use", credentialId, otherWay: true });
      expect(flags(await got)).toBe(0x1d);
    }
  });
});
