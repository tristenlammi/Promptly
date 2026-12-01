// The sign counter: 0 for passkeys made here, and always rising for ones brought over with a
// count, so a site that has seen that count doesn't refuse them as copies.
import { describe, expect, it } from "vitest";

import { buf, concat, fromB64u } from "./bytes";
import { getAssertion, makeCredential, nextSignCount } from "./passkey";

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
