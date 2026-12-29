// Back in with a trusted person (CRYPTO_SPEC.md section 14): the protocol's own steps, with no
// server and no storage. VaultClient does the rest. Every building block is one this vault
// already used.
import { b64u, concat, fromB64u, fromUtf8, lp, randomBytes, utf8 } from "./bytes";
import { aad, open, openSealed, seal, sealTo, signingInput } from "./format";
import { decodeKeyset, encodeKeyset, type Keyset, type PublicKeys, publicKeysOf } from "./keys";
import { aesKey, ed25519Sign, ed25519Verify, hkdf, type KdfParams, sha256 } from "./primitives";
import { wordsFromHash } from "./safety";

export const WAIT_DAYS = 3;
const DAY = 24 * 3600 * 1000;

export type BackinKit = { keyset_box: Uint8Array; share: Uint8Array; signature: Uint8Array };

const boxAad = (accountId: string) => aad(accountId, "", "backin_keyset");
const shareAad = (accountId: string, trustedId: string) => aad(accountId, "", `backin_share:${trustedId}`);
const payloadAad = (requestId: string) => aad(requestId, "", "backin_payload");

export const wrapOf = async (r: Uint8Array): Promise<CryptoKey> => aesKey(await hkdf(r, new Uint8Array(0), "promptly-pw/v1/backin"));

export const shareInput = (accountId: string, ownerId: string, trustedId: string, share: Uint8Array): Uint8Array => signingInput("backin_share", [accountId, ownerId, trustedId, share]);

/** On the owner's unlocked device. The two halves: the server gets both and can open neither. */
export async function makeKit(owner: { userId: string; accountId: string; keyset: Keyset }, trusted: { userId: string; x25519: Uint8Array }, r = randomBytes(32)): Promise<BackinKit> {
  const keyset_box = await seal(await wrapOf(r), encodeKeyset(owner.keyset), boxAad(owner.accountId));
  const share = await sealTo(trusted.x25519, r, shareAad(owner.accountId, trusted.userId));
  return { keyset_box, share, signature: ed25519Sign(owner.keyset.ed25519, shareInput(owner.accountId, owner.userId, trusted.userId, share)) };
}

/** On the trusted person's device. ``owner.ed25519`` is from its own trust book, never from the
 *  answer the share came in. */
export async function openShare(me: { userId: string; keyset: Keyset }, owner: { userId: string; accountId: string; ed25519: Uint8Array }, share: Uint8Array, signature: Uint8Array): Promise<Uint8Array> {
  if (!ed25519Verify(signature, shareInput(owner.accountId, owner.userId, me.userId, share), owner.ed25519)) throw new Error("That isn't signed by the person it claims to be from");
  const r = await openSealed(me.keyset.x25519, share, shareAad(owner.accountId, me.userId));
  if (r.length !== 32) throw new Error("bad share");
  return r;
}

/** The words both people see. The owner's device makes them from the key it made itself. */
export async function backinWords(devicePub: Uint8Array, ownerId: string, requestId: string): Promise<string[]> {
  return wordsFromHash(await sha256(concat(utf8("promptly-pw/v1/backin-words"), new Uint8Array([0]), lp(devicePub), lp(ownerId), lp(requestId))), 6);
}

export function sealAnswer(devicePub: Uint8Array, requestId: string, r: Uint8Array, owner: { x25519: string; ed25519: string }): Promise<Uint8Array> {
  return sealTo(devicePub, utf8(JSON.stringify({ r: b64u(r), x25519: owner.x25519, ed25519: owner.ed25519 })), payloadAad(requestId));
}

/** Back on the owner's device. Gives the keyset only if it's the one the trusted person knows. */
export async function openAnswer(deviceSk: Uint8Array, requestId: string, accountId: string, payload: Uint8Array, keysetBox: Uint8Array): Promise<Keyset> {
  const said = JSON.parse(fromUtf8(await openSealed(deviceSk, payload, payloadAad(requestId)))) as { r?: unknown; x25519?: unknown; ed25519?: unknown };
  if (typeof said.r !== "string") throw new Error("bad answer");
  const keyset = decodeKeyset(await open(await wrapOf(fromB64u(said.r)), keysetBox, boxAad(accountId)));
  const pub: PublicKeys = publicKeysOf(keyset);
  if (b64u(pub.x25519) !== said.x25519 || b64u(pub.ed25519) !== said.ed25519) throw new Error("These aren't the keys your trusted person knows you by");
  return keyset;
}

export const kdfText = (k: KdfParams): string => `${k.alg}:${k.m}:${k.t}:${k.p}`;

export const finishInput = (accountId: string, requestId: string, kdf: KdfParams, salt: Uint8Array, authKey: Uint8Array, wrapped: Uint8Array): Uint8Array =>
  signingInput("backin_finish", [accountId, requestId, kdfText(kdf), salt, authKey, wrapped]);

/** Whether a request may be answered, by this device's own clock and memory. The server keeps the
 *  wait, and could lie about it: `heardLate` is for saying so out loud. */
export function waitOf(row: { asked_at: string; opens_at: string }, firstHeard: string | null, now = Date.now()): { over: boolean; heardLate: boolean; opensAt: number } {
  const asked = Date.parse(row.asked_at);
  // The longer of what the server says and three days, so it can't shorten the wait.
  const opensAt = Math.max(Date.parse(row.opens_at), asked + WAIT_DAYS * DAY);
  const heard = firstHeard ? Date.parse(firstHeard) : now;
  return { over: Number.isFinite(opensAt) && now >= opensAt, heardLate: !(heard <= asked + DAY), opensAt };
}
