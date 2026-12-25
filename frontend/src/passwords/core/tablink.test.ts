import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

import { ApiError, OfflineError } from "./api";
import { deriveSyncKey, openRecord } from "./browsersync";
import { b64u, fromHex, hex, randomBytes, utf8 } from "./bytes";
import { pad, sealWithNonce } from "./format";
import type { LiveSocket } from "./live";
import { aesKey } from "./primitives";
import { cleanOpenTabs, cleanSentTabs, deriveTabsKey, fitOpenTabs, MAX_OPEN, type OpenTabs, openTabs, sealTabs, type Sent, tabAad, TabChannel, type TabKey, type TabKind, TabLink } from "./tablink";

const VAULT = "22222222-2222-4222-8222-222222222222";
const PHONE = "5b0c1f5e-0d1b-4e4f-9a3e-1c2d3e4f5a6b";
const PC = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const ID = "0f1e2d3c-4b5a-4968-8776-655443322110";
const key = async (raw = randomBytes(32), scope = VAULT): Promise<TabKey> => ({ key: await aesKey(await deriveTabsKey(raw, scope)), scope });

describe("the format", () => {
  it("is bound to its kind, device and slot, so the server can't move a record", async () => {
    const k = await key();
    const blob = await sealTabs(k, "sent", PHONE, ID, { v: 1 });
    await expect(openTabs(k, "sent", PHONE, ID, blob)).resolves.toEqual({ v: 1 });
    await expect(openTabs(k, "sent", PC, ID, blob)).rejects.toThrow();
    await expect(openTabs(k, "sent", PHONE, "another", blob)).rejects.toThrow();
    await expect(openTabs(k, "open", PHONE, ID, blob)).rejects.toThrow();
    await expect(openTabs(await key(), "sent", PHONE, ID, blob)).rejects.toThrow();
  });

  it("has a key that opens nothing of the older browser sync, nor the other way about", async () => {
    const raw = randomBytes(32);
    const mine = await key(raw.slice());
    const older = await deriveSyncKey(raw.slice(), VAULT);
    const blob = await sealTabs(mine, "sent", PHONE, ID, { v: 1 });
    await expect(openRecord(older, "sent", PHONE, ID, blob)).rejects.toThrow();
  });

  // app/docs/browser-sync-vectors.json is what the Android app tests against as well.
  // GEN_VECTORS=1 writes it again: that is a change of the format.
  it("matches the vectors", async () => {
    const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../app/docs/browser-sync-vectors.json");
    const vaultKey = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
    const tabsKey = await deriveTabsKey(fromHex(vaultKey), VAULT);
    const k = { key: await aesKey(tabsKey.slice()), scope: VAULT };
    if (process.env.GEN_VECTORS) {
      const cases: [string, TabKind, string, string, unknown][] = [
        ["one tab, sent to a phone", "sent", PHONE, ID, { v: 1, from: "Kitchen PC", at: 1766600000000, tabs: [{ url: "https://example.org/a?b=1#c", title: "Größe & 日本" }] }],
        ["a group, sent to a computer", "sent", PC, ID, { v: 1, from: "Pixel", at: 1766600000000, tabs: [{ url: "https://example.org/1", title: "One" }, { url: "http://192.168.1.10:8080/", title: "" }], group: { name: "Trip", colour: "blue" } }],
        ["what is open on a computer", "open", PC, "", { v: 1, name: "Kitchen PC", at: 1766600000000, tabs: [{ url: "https://example.org/", title: "Example", used: 1766599990000, pinned: true }, { url: "https://example.org/2", title: "Two", used: 1766599980000, group: 0 }], groups: [{ name: "Trip", colour: "blue" }] }],
        ["a shared part", "shared", "", "settings", { v: 1, anything: true }],
      ];
      const nonce = (n: number) => Uint8Array.from({ length: 12 }, (_, i) => n * 16 + i);
      const records = await Promise.all(
        cases.map(async ([what, kind, device, slot, value], n) => {
          const json = JSON.stringify(value);
          const ad = tabAad(VAULT, kind, device, slot);
          return { what, kind, device, slot, aad_hex: hex(ad), nonce_hex: hex(nonce(n)), json, blob: b64u(await sealWithNonce(k.key, nonce(n), pad(utf8(json)), ad)) };
        }),
      );
      fs.writeFileSync(file, `${JSON.stringify({ about: "Test vectors for app/docs/browser-sync.md. Made by frontend/src/passwords/core/tablink.test.ts.", info: "promptly-pw/v1/browser-tabs", field: "browser-tabs", personal_vault_id: VAULT, personal_vault_key_hex: vaultKey, tabs_key_hex: hex(tabsKey), records }, null, 2)}\n`);
    }
    const v = JSON.parse(fs.readFileSync(file, "utf8")) as { tabs_key_hex: string; records: { kind: TabKind; device: string; slot: string; aad_hex: string; nonce_hex: string; json: string; blob: string }[] };
    expect(hex(tabsKey)).toBe(v.tabs_key_hex);
    expect(v.records).toHaveLength(4);
    for (const r of v.records) {
      expect(hex(tabAad(VAULT, r.kind, r.device, r.slot))).toBe(r.aad_hex);
      expect(b64u(await sealWithNonce(k.key, fromHex(r.nonce_hex), pad(utf8(r.json)), tabAad(VAULT, r.kind, r.device, r.slot)))).toBe(r.blob);
      expect(await openTabs(k, r.kind, r.device, r.slot, r.blob)).toEqual(JSON.parse(r.json));
    }
  });
});

describe("shapes", () => {
  it("lets only web addresses through", () => {
    expect(cleanSentTabs({ v: 1, from: "A", at: 1, tabs: [{ url: "javascript:alert(1)" }, { url: "file:///c:/x" }] })).toBeNull();
    expect(cleanSentTabs({ v: 2, tabs: [{ url: "https://example.org/" }] })).toBeNull();
    expect(cleanSentTabs(null)).toBeNull();
    const s = cleanSentTabs({ v: 1, from: 3, at: "x", tabs: [{ url: "https://example.org/", title: 4 }, "no", { url: "intent://x" }], group: "x" });
    expect(s).toEqual({ v: 1, from: "", at: 0, tabs: [{ url: "https://example.org/", title: "" }] });
    expect(cleanOpenTabs({ v: 1, tabs: [{ url: "https://example.org/", title: "a", group: 3 }, { url: "data:x" }] })).toEqual({ v: 1, name: "", at: 0, tabs: [{ url: "https://example.org/", title: "a" }], groups: [] });
  });

  it("leaves out the least recently used when a list is too big, and says how many", () => {
    const tabs = Array.from({ length: 3000 }, (_, i) => ({ url: `https://example.org/${i}`, title: "日".repeat(60), used: i }));
    const p: OpenTabs = { v: 1, name: "A", at: 1, tabs, groups: [] };
    const fit = fitOpenTabs(p);
    expect(utf8(JSON.stringify(fit)).length).toBeLessThanOrEqual(MAX_OPEN);
    expect(fit.tabs.at(-1)?.used).toBe(2999);
    expect(fit.tabs.length + (fit.left ?? 0)).toBe(3000);
    expect(fitOpenTabs({ ...p, tabs: tabs.slice(0, 3) }).left).toBeUndefined();
  });
});

describe("the client", () => {
  const where = async () => ({ server: "https://home.example.org", token: "pwd_x" });
  const reply = (status: number, body?: unknown) => (async () => new Response(body === undefined ? null : JSON.stringify(body), { status })) as unknown as typeof fetch;

  it("sends only ciphertext, and to the device it's for", async () => {
    const k = await key();
    let seen: { url: string; init: RequestInit } | null = null;
    const link = new TabLink(where, k, (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response(JSON.stringify({ rev: 2, before: 1 }), { status: 200 });
    }) as unknown as typeof fetch);
    const p: Sent = { v: 1, from: "Kitchen PC", at: 5, tabs: [{ url: "https://example.org/secret", title: "Secret" }] };
    await link.send(ID, PHONE, p);
    const { url, init } = seen!;
    expect(url).toBe("https://home.example.org/api/browser-sync/sent");
    expect(String(init.body)).not.toMatch(/example\.org|Secret|Kitchen/);
    const body = JSON.parse(String(init.body)) as { blob: string; id: string; target: string };
    expect([body.id, body.target]).toEqual([ID, PHONE]);
    expect(await openTabs(k, "sent", PHONE, ID, body.blob)).toEqual(p);
    await expect(link.send(ID, PHONE, { ...p, tabs: [{ url: "file:///x", title: "" }] })).rejects.toThrow();
  });

  it("gives what doesn't open as null rather than failing the rest", async () => {
    const k = await key();
    const good = { v: 1, from: "A", at: 1, tabs: [{ url: "https://example.org/", title: "" }] };
    const link = new TabLink(
      where,
      k,
      reply(200, {
        rev: 9,
        me: PC,
        devices: [],
        more: false,
        parts: { tabs: 7 },
        sent: [
          { id: "a", blob: await sealTabs(k, "sent", PC, "a", good), created_at: "" },
          { id: "b", blob: await sealTabs(await key(), "sent", PC, "b", good), created_at: "" },
        ],
        shared: [{ part: "tabs", rev: 7, blob: await sealTabs(await key(), "shared", "", "tabs", {}) }],
      }),
    );
    const r = await link.look();
    expect(r.sent).toEqual([{ id: "a", sent: good }, { id: "b", sent: null }]);
    expect(r.shared).toEqual([{ part: "tabs", rev: 7, doc: null }]);
  });

  it("says when somebody else wrote first, and tells being offline from being refused", async () => {
    const k = await key();
    expect(await new TabLink(where, k, reply(409, { detail: "moved_on" })).putShared("tabs", 1, {})).toBeNull();
    await expect(new TabLink(where, k, reply(401)).look()).rejects.toMatchObject({ status: 401 });
    await expect(new TabLink(where, k, (async () => Promise.reject(new TypeError("x"))) as unknown as typeof fetch).look()).rejects.toBeInstanceOf(OfflineError);
    await expect(new TabLink(async () => null, k).look()).rejects.toBeInstanceOf(ApiError);
    await expect(new TabLink(where, k, reply(200, {})).putShared("tabs", 0, "x".repeat(600_000))).rejects.toThrow("too_big");
  });
});

describe("being told", () => {
  it("connects once, hears numbers, comes back after a drop, and gives up for a while when refused", async () => {
    vi.useFakeTimers();
    const socks: (LiveSocket & { said: string[] })[] = [];
    const heard: number[] = [];
    let refused = 0;
    const ch = new TabChannel(
      async () => ({ server: "http://localhost:1", token: "pwd_x" }),
      (r) => heard.push(r),
      () => refused++,
      () => {
        const s = { readyState: 1, onopen: null, onmessage: null, onclose: null, onerror: null, said: [] as string[], send: (d: string) => void s.said.push(d), close: () => undefined } as LiveSocket & { said: string[] };
        socks.push(s);
        return s;
      },
    );
    ch.start();
    ch.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(socks).toHaveLength(1);
    socks[0].onopen!({});
    expect(JSON.parse(socks[0].said[0])).toEqual({ token: "pwd_x", tabs: true });
    socks[0].onmessage!({ data: JSON.stringify({ t: "hello", tabs: 4 }) });
    socks[0].onmessage!({ data: JSON.stringify({ t: "ping" }) });
    socks[0].onmessage!({ data: "nonsense" });
    socks[0].onmessage!({ data: JSON.stringify({ t: "tabs", rev: 5 }) });
    expect(heard).toEqual([4, 5]);
    socks[0].onclose!({ code: 1006 });
    await vi.advanceTimersByTimeAsync(3000);
    expect(socks).toHaveLength(2);
    // Silence is a dead link too.
    socks[1].onopen!({});
    await vi.advanceTimersByTimeAsync(80_000);
    expect(socks).toHaveLength(3);
    socks[2].onclose!({ code: 4401 });
    expect(refused).toBe(1);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(socks).toHaveLength(3);
    ch.stop();
    await vi.advanceTimersByTimeAsync(3600_000);
    expect(socks).toHaveLength(3);
    vi.useRealTimers();
  });
});
