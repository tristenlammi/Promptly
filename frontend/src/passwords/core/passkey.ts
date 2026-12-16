// WebAuthn authenticator logic, in plain functions: ES256 keys in portable PKCS#8 form,
// authenticator data, attestation "none", assertions. Written from the W3C WebAuthn
// spec. Any client can use a passkey made by any other, so they sync, and iOS later.
import { getDomain } from "tldts";

import { b64u, buf, concat, fromB64u, randomBytes, utf8 } from "./bytes";
import type { Passkey } from "./model";

// ---- Which site may use which RP ID -------------------------------------------------

/** An RP ID must be the page's host, or a parent domain of it, and never a public
 *  suffix. Checked here, in the background, never in the page's world. */
export function rpIdAllowed(rpId: string, origin: string): boolean {
  let host: string;
  let scheme: string;
  try {
    const u = new URL(origin);
    host = u.hostname.toLowerCase();
    scheme = u.protocol;
  } catch {
    return false;
  }
  const rp = rpId.toLowerCase();
  const local = host === "localhost" || host.endsWith(".localhost");
  if (scheme !== "https:" && !(scheme === "http:" && local)) return false;
  if (!rp || rp.includes("/") || rp.includes(":") || rp.startsWith(".")) return false;
  if (host !== rp && !host.endsWith(`.${rp}`)) return false;
  if (local) return rp === host || rp === "localhost" || host.endsWith(`.${rp}`);
  // Parent domains stop at the registrable domain.
  const registrable = getDomain(host, { allowPrivateDomains: true });
  if (!registrable) return rp === host;
  return rp === registrable || rp.endsWith(`.${registrable}`);
}

// ---- A tiny CBOR writer: only what attestation objects and COSE keys need ------------

function head(major: number, n: number): Uint8Array {
  if (n < 24) return new Uint8Array([(major << 5) | n]);
  if (n < 256) return new Uint8Array([(major << 5) | 24, n]);
  if (n < 65536) return new Uint8Array([(major << 5) | 25, n >> 8, n & 255]);
  return new Uint8Array([(major << 5) | 26, (n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
}

export function cborInt(n: number): Uint8Array {
  return n >= 0 ? head(0, n) : head(1, -1 - n);
}
const cborBytes = (b: Uint8Array) => concat(head(2, b.length), b);
const cborText = (s: string) => {
  const u = utf8(s);
  return concat(head(3, u.length), u);
};

// ---- Keys ---------------------------------------------------------------------------

const ALG = { name: "ECDSA", namedCurve: "P-256" } as const;

export async function newEs256Key(): Promise<{ pkcs8: Uint8Array; x: Uint8Array; y: Uint8Array }> {
  const pair = await crypto.subtle.generateKey(ALG, true, ["sign", "verify"]);
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return { pkcs8, x: raw.slice(1, 33), y: raw.slice(33, 65) };
}

export async function publicKeyOf(pkcs8: Uint8Array): Promise<{ x: Uint8Array; y: Uint8Array; spki: Uint8Array }> {
  const priv = await crypto.subtle.importKey("pkcs8", buf(pkcs8), ALG, true, ["sign"]);
  const jwk = await crypto.subtle.exportKey("jwk", priv);
  const pub = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, ext: true }, ALG, true, ["verify"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pub));
  return { x: raw.slice(1, 33), y: raw.slice(33, 65), spki: new Uint8Array(await crypto.subtle.exportKey("spki", pub)) };
}

function coseEs256(x: Uint8Array, y: Uint8Array): Uint8Array {
  // {1: 2 (EC2), 3: -7 (ES256), -1: 1 (P-256), -2: x, -3: y}, in canonical order.
  return concat(new Uint8Array([0xa5]), cborInt(1), cborInt(2), cborInt(3), cborInt(-7), cborInt(-1), cborInt(1), cborInt(-2), cborBytes(x), cborInt(-3), cborBytes(y));
}

/** WebCrypto gives r||s; WebAuthn wants ASN.1 DER. */
export function derSignature(rs: Uint8Array): Uint8Array {
  const part = (b: Uint8Array) => {
    let i = 0;
    while (i < b.length - 1 && b[i] === 0) i++;
    const t = b.slice(i);
    return t[0] & 0x80 ? concat(new Uint8Array([0]), t) : t;
  };
  const r = part(rs.slice(0, 32));
  const s = part(rs.slice(32, 64));
  const body = concat(new Uint8Array([2, r.length]), r, new Uint8Array([2, s.length]), s);
  return concat(new Uint8Array([0x30, body.length]), body);
}

async function sha256(d: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", buf(d)));
}

const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_BE = 0x08; // backup eligible: passkeys here sync
const FLAG_BS = 0x10; // backed up
const FLAG_AT = 0x40;

/** 2020-01-01 in Unix seconds. Counting from here keeps the counter well inside 32 bits. */
const COUNTER_EPOCH = 1_577_836_800;

/** The counter to sign with. A passkey made here reports 0, as the spec expects of keys that
 *  sync, and sites accept 0 for ever. One brought over from another manager can come with a
 *  count the site has already seen (Bitwarden's older passkeys count up on every use), and a
 *  site that has seen a count refuses anything not above it, as a sign the key was copied. So
 *  that one keeps counting up: seconds since 2020, or one more than the last count if that's
 *  higher. Time rises on every device without them having to agree, so it holds while the
 *  vault syncs. */
export function nextSignCount(passkey: Pick<Passkey, "signCount">, now = new Date()): number {
  const last = Number(passkey.signCount) || 0;
  if (last <= 0) return 0;
  const byTime = Math.floor(now.getTime() / 1000) - COUNTER_EPOCH;
  return Math.min(Math.max(last + 1, byTime), 0xffffffff);
}

/** Bitwarden told sites its passkeys weren't backed up until its pull request 7947 (merged 16
 *  February 2024, in the release about two weeks later). */
const BITWARDEN_SAYS_BACKED_UP = Date.parse("2024-03-01T00:00:00Z");

/** Made by another manager that uses 16-byte ids, as Bitwarden does. Ours are 32. */
export function broughtOver(passkey: Pick<Passkey, "credentialId">): boolean {
  try {
    return fromB64u(siteCredentialId(passkey.credentialId)).length === 16;
  } catch {
    return false;
  }
}

/** Whether this passkey says it's backed up. A site keeps what it was told when the passkey was
 *  made, and the spec has it refuse a sign-in that says otherwise (go-webauthn does: "Backup
 *  Eligible flag inconsistency"). So one Bitwarden made while it still said no keeps saying no. */
export function saidBackedUp(passkey: Pick<Passkey, "credentialId" | "createdAt" | "backedUp">): boolean {
  if (typeof passkey.backedUp === "boolean") return passkey.backedUp;
  const made = Date.parse(passkey.createdAt);
  return !(broughtOver(passkey) && made < BITWARDEN_SAYS_BACKED_UP);
}

/** The same passkey, signing the other way it could have been set up elsewhere: for when a site
 *  has just refused it and a person says to try again differently. What was said about backup is
 *  swapped, and a count starts rising if there wasn't one (a site that only knows 0 accepts any
 *  higher count). Saved on the passkey, so the way that worked is the way it stays. */
export function otherWay(passkey: Passkey): Passkey {
  return { ...passkey, backedUp: !saidBackedUp(passkey), signCount: Math.max(1, Number(passkey.signCount) || 0) };
}

async function authData(rpId: string, opts: { uv: boolean; attested?: Uint8Array; signCount?: number; backedUp?: boolean }): Promise<Uint8Array> {
  const flags = FLAG_UP | (opts.uv ? FLAG_UV : 0) | (opts.backedUp === false ? 0 : FLAG_BE | FLAG_BS) | (opts.attested ? FLAG_AT : 0);
  const n = opts.signCount ?? 0;
  const counter = new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
  return concat(await sha256(utf8(rpId)), new Uint8Array([flags]), counter, opts.attested ?? new Uint8Array(0));
}

export type ClientData = { type: "webauthn.create" | "webauthn.get"; challenge: string; origin: string; crossOrigin: boolean; topOrigin?: string };

/** Key order and shape as the spec's serialization asks. */
export function clientDataJson(c: ClientData): string {
  const parts = [`"type":${JSON.stringify(c.type)}`, `"challenge":${JSON.stringify(c.challenge)}`, `"origin":${JSON.stringify(c.origin)}`, `"crossOrigin":${c.crossOrigin ? "true" : "false"}`];
  if (c.crossOrigin && c.topOrigin) parts.push(`"topOrigin":${JSON.stringify(c.topOrigin)}`);
  return `{${parts.join(",")}}`;
}

export type MakeRequest = { rpId: string; rpName?: string; userHandle: string; userName: string; userDisplayName?: string; challenge: string; origin: string; crossOrigin: boolean; topOrigin?: string; uv: boolean; discoverable: boolean };

export type MakeResult = {
  passkey: Passkey;
  credentialId: string;
  clientDataJSON: string;
  attestationObject: string;
  authenticatorData: string;
  publicKey: string; // SPKI
  publicKeyAlgorithm: number;
};

export async function makeCredential(req: MakeRequest, now = new Date()): Promise<MakeResult> {
  const key = await newEs256Key();
  const credId = randomBytes(32);
  const aaguid = new Uint8Array(16); // No make or model is claimed.
  const cose = coseEs256(key.x, key.y);
  const attested = concat(aaguid, new Uint8Array([0, credId.length]), credId, cose);
  const auth = await authData(req.rpId, { uv: req.uv, attested });
  const attestationObject = concat(new Uint8Array([0xa3]), cborText("fmt"), cborText("none"), cborText("attStmt"), new Uint8Array([0xa0]), cborText("authData"), cborBytes(auth));
  const { spki } = await publicKeyOf(key.pkcs8);
  const clientData = clientDataJson({ type: "webauthn.create", challenge: req.challenge, origin: req.origin, crossOrigin: req.crossOrigin, topOrigin: req.topOrigin });
  return {
    passkey: {
      credentialId: b64u(credId),
      rpId: req.rpId,
      rpName: req.rpName,
      userHandle: req.userHandle,
      userName: req.userName,
      userDisplayName: req.userDisplayName,
      key: b64u(key.pkcs8),
      alg: -7,
      signCount: 0,
      createdAt: now.toISOString(),
      discoverable: req.discoverable,
    },
    credentialId: b64u(credId),
    clientDataJSON: b64u(utf8(clientData)),
    attestationObject: b64u(attestationObject),
    authenticatorData: b64u(auth),
    publicKey: b64u(spki),
    publicKeyAlgorithm: -7,
  };
}

export type AssertRequest = { passkey: Passkey; challenge: string; origin: string; crossOrigin: boolean; topOrigin?: string; uv: boolean };

export type AssertResult = { credentialId: string; clientDataJSON: string; authenticatorData: string; signature: string; userHandle: string };

/** `signCount` is the counter it signed with: save it on the passkey, so the next one is higher. */
export async function getAssertion(req: AssertRequest, now = new Date()): Promise<AssertResult & { signCount: number }> {
  const clientData = clientDataJson({ type: "webauthn.get", challenge: req.challenge, origin: req.origin, crossOrigin: req.crossOrigin, topOrigin: req.topOrigin });
  const clientBytes = utf8(clientData);
  const signCount = nextSignCount(req.passkey, now);
  const auth = await authData(req.passkey.rpId, { uv: req.uv, signCount, backedUp: saidBackedUp(req.passkey) });
  const key = await crypto.subtle.importKey("pkcs8", buf(fromB64u(req.passkey.key)), ALG, false, ["sign"]);
  const signed = concat(auth, await sha256(clientBytes));
  const rs = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, buf(signed)));
  return {
    credentialId: siteCredentialId(req.passkey.credentialId),
    clientDataJSON: b64u(clientBytes),
    authenticatorData: b64u(auth),
    signature: b64u(derSignature(rs)),
    userHandle: req.passkey.userHandle,
    signCount,
  };
}

/** Passkeys in the vault this request may use: right RP, and on the allow list if given. */
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The id a website knows a passkey by, base64url of its raw bytes. Another manager's export can
 *  hold it another way: Bitwarden writes a GUID, or "b64." and base64url. Without this, a passkey
 *  brought over from there matches nothing a site asks for, and answers with the wrong id. */
export function siteCredentialId(id: string): string {
  if (id.startsWith("b64.")) return id.slice(4);
  if (!GUID.test(id)) return id;
  const hex = id.replace(/-/g, "");
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return b64u(bytes);
}

export function usablePasskeys(all: { itemId: string; passkey: Passkey; title: string }[], rpId: string, allow: string[] | undefined) {
  return all.filter(({ passkey }) => passkey.rpId === rpId && (!allow?.length ? passkey.discoverable : allow.includes(siteCredentialId(passkey.credentialId))));
}
