// Against vectors.json, which the Android app tests against too, and what must not open.
import { describe, expect, it } from "vitest";

import { backinWords, finishInput, makeKit, openAnswer, openShare, shareInput, waitOf, wrapOf } from "./backin";
import { fromHex, hex, utf8 } from "./bytes";
import { aad, open, unpad } from "./format";
import { decodeKeyset, deriveJoin, encodeKeyset, openJoin, publicKeysOf } from "./keys";
import { aesKey, ed25519Verify, hkdf, type KdfParams } from "./primitives";
import V from "./vectors.json";

const b = V.backin;
const h = fromHex;
const owner = { x25519: h(b.owner_x25519_sk_hex), ed25519: h(b.owner_ed25519_seed_hex) };
const trusted = { x25519: h(b.trusted_x25519_sk_hex), ed25519: h("77".repeat(32)) };
const pub = publicKeysOf(owner);

describe("back in with a trusted person: vectors", () => {
  it("the trusted person's half opens for them, signed by the owner", async () => {
    expect(hex(shareInput(b.account_id, b.owner_id, b.trusted_id, h(b.share_hex)))).toBe(b.share_input_hex);
    const r = await openShare({ userId: b.trusted_id, keyset: trusted }, { userId: b.owner_id, accountId: b.account_id, ed25519: pub.ed25519 }, h(b.share_hex), h(b.share_sig_hex));
    expect(hex(r)).toBe(b.r_hex);
    // Bound to who it's for and whose it is.
    await expect(openShare({ userId: b.owner_id, keyset: trusted }, { userId: b.owner_id, accountId: b.account_id, ed25519: pub.ed25519 }, h(b.share_hex), h(b.share_sig_hex))).rejects.toThrow();
    await expect(openShare({ userId: b.trusted_id, keyset: trusted }, { userId: b.trusted_id, accountId: b.account_id, ed25519: pub.ed25519 }, h(b.share_hex), h(b.share_sig_hex))).rejects.toThrow();
  });

  it("the answer and the box open on the device that asked, and give the same keys", async () => {
    const k = await openAnswer(h(b.device_x25519_sk_hex), b.request_id, b.account_id, h(b.payload_hex), h(b.keyset_box_hex));
    expect(hex(encodeKeyset(k))).toBe(V.keyset.encoded_hex);
    expect(hex(await hkdf(h(b.r_hex), new Uint8Array(0), "promptly-pw/v1/backin"))).toBe(b.wrap_hex);
    // Another request, another account, another device.
    await expect(openAnswer(h(b.device_x25519_sk_hex), b.account_id, b.account_id, h(b.payload_hex), h(b.keyset_box_hex))).rejects.toThrow();
    await expect(openAnswer(h(b.device_x25519_sk_hex), b.request_id, b.request_id, h(b.payload_hex), h(b.keyset_box_hex))).rejects.toThrow();
    await expect(openAnswer(h(b.trusted_x25519_sk_hex), b.request_id, b.account_id, h(b.payload_hex), h(b.keyset_box_hex))).rejects.toThrow();
  });

  it("the words, and what the owner signs at the end", async () => {
    expect(await backinWords(h(b.device_x25519_pub_hex), b.owner_id, b.request_id)).toEqual(b.words);
    const f = b.finish;
    const input = finishInput(b.account_id, b.request_id, f.kdf as KdfParams, h(f.salt_hex), h(f.auth_hex), h(f.wrapped_hex));
    expect(hex(input)).toBe(f.input_hex);
    expect(ed25519Verify(h(f.sig_hex), input, pub.ed25519)).toBe(true);
  });

  it("a kit made here opens the same way, and the two halves are both needed", async () => {
    const kit = await makeKit({ userId: b.owner_id, accountId: b.account_id, keyset: owner }, { userId: b.trusted_id, x25519: publicKeysOf(trusted).x25519 });
    const r = await openShare({ userId: b.trusted_id, keyset: trusted }, { userId: b.owner_id, accountId: b.account_id, ed25519: pub.ed25519 }, kit.share, kit.signature);
    expect(decodeKeyset(await open(await wrapOf(r), kit.keyset_box, aad(b.account_id, "", "backin_keyset")))).toEqual(owner);
    // A second kit has a key of its own.
    const again = await makeKit({ userId: b.owner_id, accountId: b.account_id, keyset: owner }, { userId: b.trusted_id, x25519: publicKeysOf(trusted).x25519 });
    await expect(open(await wrapOf(r), again.keyset_box, aad(b.account_id, "", "backin_keyset"))).rejects.toThrow();
  });
});

it("a device's own notes: vector", async () => {
  const n = V.device_notes;
  const key = await hkdf(h(n.vault_key_hex), utf8(n.vault_id), "promptly-pw/v1/device-notes");
  expect(hex(key)).toBe(n.notes_key_hex);
  const plain = unpad(await open(await aesKey(key), h(n.blob_hex), aad(n.vault_id, "", `notes:${n.name}`)));
  expect(new TextDecoder().decode(plain)).toBe(n.json);
});

describe("the wait, by this device's own clock", () => {
  const DAY = 24 * 3600 * 1000;
  const t = Date.parse("2030-01-10T12:00:00Z");
  const row = (asked: number, opens: number) => ({ asked_at: new Date(t + asked).toISOString(), opens_at: new Date(t + opens).toISOString() });
  const heard = new Date(t).toISOString();

  it("is three days at least, whatever the server calls over", () => {
    expect(waitOf(row(0, 0), heard, t + 3 * DAY - 1).over).toBe(false);
    expect(waitOf(row(0, 0), heard, t + 3 * DAY).over).toBe(true);
    // A longer one, from before, holds.
    expect(waitOf(row(0, 14 * DAY), heard, t + 3 * DAY).over).toBe(false);
  });
  it("a clock set back can only make it longer, and nonsense never ends it", () => {
    expect(waitOf(row(0, 3 * DAY), heard, t - DAY).over).toBe(false);
    expect(waitOf({ asked_at: "x", opens_at: "y" }, heard, t).over).toBe(false);
    expect(waitOf({ asked_at: "x", opens_at: "y" }, null, t).heardLate).toBe(true);
  });
  it("says so when it only just heard of an old one", () => {
    expect(waitOf(row(0, 3 * DAY), null, t + 3 * DAY)).toMatchObject({ over: true, heardLate: true });
    expect(waitOf(row(0, 3 * DAY), heard, t + 3 * DAY)).toMatchObject({ over: true, heardLate: false });
  });
});

it("the vault password alone: vector", async () => {
  const j = V.join;
  const { check, lock } = await deriveJoin(j.password, h(j.salt_hex), j.kdf as KdfParams);
  expect(hex(check)).toBe(j.check_hex);
  expect(hex(await openJoin(lock, j.account_id, h(j.box_hex)))).toBe(j.secret_key_hex);
  // Another account's box doesn't open.
  await expect(openJoin(lock, b.request_id, h(j.box_hex))).rejects.toThrow();
});
