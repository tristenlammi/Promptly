// The sign counter: 0 for passkeys made here, and always rising for ones brought over with a
// count, so a site that has seen that count doesn't refuse them as copies.
import { describe, expect, it } from "vitest";

import { buf, concat, fromB64u } from "./bytes";
import { getAssertion, makeCredential, nextSignCount, otherWay, saidBackedUp } from "./passkey";

const AT = new Date("2026-11-26T00:00:00Z");
const SINCE_2020 = Math.floor(AT.getTime() / 1000) - 1_577_836_800;

async function made() {
  return makeCredential({ rpId: "example.com", userHandle: "dWlk", userName: "ana", challenge: "Y2g", origin: "https://example.com", crossOrigin: false, uv: true, discoverable: true });
}

function counterOf(authData: string): number {
  const a = fromB64u(authData);
  return ((a[33] << 24) | (a[34] << 16) | (a[35] << 8) | a[36]) >>> 0;
}

async function verifies(pkcs8: string, authData: string, clientDataJSON: string, signature: string): Promise<boolean> {
  const priv = await crypto.subtle.importKey("pkcs8", buf(fromB64u(pkcs8)), { name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
  const jwk = await crypto.subtle.exportKey("jwk", priv);
  const pub = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y }, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  // DER back to r||s for WebCrypto.
  const der = fromB64u(signature);
  const int = (at: number) => {
    const len = der[at + 1];
    let v = der.slice(at + 2, at + 2 + len);
    while (v.length > 32 && v[0] === 0) v = v.slice(1);
    const out = new Uint8Array(32);
    out.set(v, 32 - v.length);
    return { v: out, next: at + 2 + len };
  };
  const r = int(2);
  const s = int(r.next);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", buf(fromB64u(clientDataJSON))));
  return crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, buf(concat(r.v, s.v)), buf(concat(fromB64u(authData), hash)));
}

describe("sign counter", () => {
  it("stays 0 for a passkey made here", async () => {
    const m = await made();
    expect(counterOf(m.authenticatorData)).toBe(0);
    const a = await getAssertion({ passkey: m.passkey, challenge: "YzI", origin: "https://example.com", crossOrigin: false, uv: true }, AT);
    expect(a.signCount).toBe(0);
    expect(counterOf(a.authenticatorData)).toBe(0);
    expect(await verifies(m.passkey.key, a.authenticatorData, a.clientDataJSON, a.signature)).toBe(true);
  });

  it("rises above an imported count, and the signature covers it", async () => {
    const m = await made();
    const imported = { ...m.passkey, signCount: 41 };
    const a = await getAssertion({ passkey: imported, challenge: "YzI", origin: "https://example.com", crossOrigin: false, uv: true }, AT);
    expect(a.signCount).toBe(SINCE_2020);
    expect(a.signCount).toBeGreaterThan(41);
    expect(counterOf(a.authenticatorData)).toBe(a.signCount);
    expect(await verifies(m.passkey.key, a.authenticatorData, a.clientDataJSON, a.signature)).toBe(true);
    // The flags byte is still UP, UV, BE, BS.
    expect(fromB64u(a.authenticatorData)[32]).toBe(0x1d);
    expect(fromB64u(a.authenticatorData).length).toBe(37);
  });

  it("keeps rising when used twice in the same second, or with a clock behind the last count", () => {
    expect(nextSignCount({ signCount: SINCE_2020 }, AT)).toBe(SINCE_2020 + 1);
    expect(nextSignCount({ signCount: SINCE_2020 + 500 }, AT)).toBe(SINCE_2020 + 501);
    expect(nextSignCount({ signCount: 3 }, new Date(AT.getTime() + 60_000))).toBe(SINCE_2020 + 60);
  });

  it("treats a missing or odd count as none", () => {
    expect(nextSignCount({ signCount: 0 }, AT)).toBe(0);
    expect(nextSignCount({ signCount: Number.NaN }, AT)).toBe(0);
    expect(nextSignCount({ signCount: -5 }, AT)).toBe(0);
    expect(nextSignCount({ signCount: undefined as unknown as number }, AT)).toBe(0);
  });

  it("never goes past 32 bits", () => {
    expect(nextSignCount({ signCount: 0xffffffff }, AT)).toBe(0xffffffff);
  });
});

// A site keeps whether a passkey said it was backed up when it was made, and may refuse one that
// says otherwise later. Bitwarden said no until early 2024, and its passkeys come with an import.
describe("what a passkey says about being backed up", () => {
  const GUID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
  const sign = async (p: Awaited<ReturnType<typeof made>>["passkey"]) => {
    const a = await getAssertion({ passkey: p, challenge: "YzI", origin: "https://example.com", crossOrigin: false, uv: true }, AT);
    expect(await verifies(p.key, a.authenticatorData, a.clientDataJSON, a.signature)).toBe(true);
    return { flags: fromB64u(a.authenticatorData)[32], count: a.signCount };
  };

  it("is yes for one made here, whenever that was", async () => {
    const m = await made();
    expect((await sign(m.passkey)).flags).toBe(0x1d);
    expect((await sign({ ...m.passkey, createdAt: "2023-12-01T00:00:00Z" })).flags).toBe(0x1d);
  });

  it("is no for one Bitwarden made before it said so, and yes after", async () => {
    const m = await made();
    expect((await sign({ ...m.passkey, credentialId: GUID, createdAt: "2023-12-01T00:00:00.000Z" })).flags).toBe(0x05);
    expect((await sign({ ...m.passkey, credentialId: GUID, createdAt: "2024-06-01T00:00:00.000Z" })).flags).toBe(0x1d);
    expect(saidBackedUp({ credentialId: GUID, createdAt: "not a date" })).toBe(true);
  });

  it("can be tried the other way, with a count that starts rising, and stays as it was left", async () => {
    const m = await made();
    const p = { ...m.passkey, credentialId: GUID, createdAt: "2024-03-10T00:00:00.000Z" };
    const other = otherWay(p);
    expect(await sign(other)).toEqual({ flags: 0x05, count: SINCE_2020 });
    expect(saidBackedUp({ ...other, createdAt: "2026-01-01T00:00:00Z" })).toBe(false);
    expect((await sign(otherWay({ ...other, signCount: SINCE_2020 }))).flags).toBe(0x1d);
  });
});
