// What a hostile server can try, against the real client. The server here reads and changes
// whatever it likes in its answers. Plan 13.9: these started as proofs that each attack worked.
import { describe, expect, it } from "vitest";

import { ApiError, VaultApi } from "./api";
import { b64u, fromB64u, randomBytes } from "./bytes";
import { makeKit, sealAnswer } from "./backin";
import { aad, openSealed, sealTo, signingInput } from "./format";
import { decryptItem, deriveRootRaw, encryptItem, grantInput, newKeyset, publicKeysOf, sealField } from "./keys";
import { homeInput } from "./ownership";
import { newBody } from "./model";
import { aesKey, ed25519Public, ed25519Sign, ed25519Verify, KDF_FLOOR, x25519Public } from "./primitives";
import { MemoryStore } from "./store";
import { JoinRefusedError, KeyChangedError, VaultClient, WeakPasswordError, WrongPasswordError } from "./vault";

/* eslint-disable @typescript-eslint/no-explicit-any */

const ALICE = "11111111-1111-4111-8111-111111111111";
const MASTER = "correct horse battery staple 7!";

// IndexedDB getAll() returns records in key order.
class IdbOrderStore extends MemoryStore {
  async getVaults() {
    return (await super.getVaults()).sort((a: any, b: any) => (a.id < b.id ? -1 : 1));
  }
}

// IndexedDB hands back copies. A store that hands back the very object it was given hides what
// two things running at once do to each other.
class CopyingStore extends MemoryStore {
  async getMeta<T>(key: string): Promise<T | undefined> {
    const v = await super.getMeta<T>(key);
    return v === undefined ? v : structuredClone(v);
  }
  async setMeta(key: string, value: unknown): Promise<void> {
    await super.setMeta(key, structuredClone(value));
  }
}

function server(userId = ALICE) {
  const api: any = new VaultApi("http://evil", () => "t", (() => { throw new Error("no net"); }) as any);
  const s: any = {
    account: null, vaults: new Map(), items: new Map(), rev: new Map(), members: new Map(), emergency: [], wrapped: [],
    userKeys: new Map(), sessionAccountId: null, rotations: [], approverPub: null, payload: null, status: "pending", authKeys: [],
  };
  const out = () => ({
    token: "t", expires_at: new Date(Date.now() + 1e6).toISOString(), account_id: s.sessionAccountId ?? s.account.account_id,
    wrapped_keyset: s.account.wrapped_keyset, kdf: s.account.kdf, salt: s.account.salt, x25519_pub: s.account.x25519_pub,
    ed25519_pub: s.account.ed25519_pub, kit_confirmed: false, kit_checked_at: null, user_id: userId,
  });
  api.prelogin = async () => ({
    user_id: userId, exists: !!s.account, wrapped_keyset: s.account?.wrapped_keyset ?? null, account_id: s.account?.account_id ?? null, kdf: s.account?.kdf ?? null, salt: s.account?.salt ?? null,
    min_kdf: { alg: "argon2id", m: 65536, t: 3, p: 1 }, preview: false, enabled: true, server_time: new Date().toISOString(),
  });
  api.createAccount = async (b: any) => {
    s.account = b;
    s.vaults.set(b.personal_vault_id, {
      id: b.personal_vault_id, kind: "personal", revision: 0, generation: 1, name: b.personal_vault_name, role: "manage",
      wrapped_key: b.personal_vault_grant.wrapped_key, signature: b.personal_vault_grant.signature, granted_by: userId, member_generation: 1, accepted: true, member_count: 1,
    });
    return out();
  };
  api.createSession = async (auth: string) => { s.authKeys.push(auth); return out(); };
  api.endSession = async () => undefined;
  api.rekey = async (b: any) => { s.account = { ...s.account, kdf: b.new_kdf, salt: b.new_salt, wrapped_keyset: b.new_wrapped_keyset }; };
  api.vaults = async () => [...s.vaults.values()].map((v: any) => ({ ...v }));
  api.createVault = async (b: any) => {
    s.vaults.set(b.id, { id: b.id, kind: "shared", revision: 0, generation: 1, name: b.name, role: "manage", wrapped_key: b.grant.wrapped_key, signature: b.grant.signature, granted_by: userId, member_generation: 1, accepted: true, member_count: 1 });
    s.members.set(b.id, [{ user_id: userId, username: "alice", x25519_pub: s.account.x25519_pub, ed25519_pub: s.account.ed25519_pub, accepted: true, role: "manage" }]);
  };
  api.changes = async (id: string, since: number) => {
    const v = s.vaults.get(id);
    const items = [...s.items.values()].filter((i: any) => i.vaultId === id && i.revision > since).map(({ vaultId, ...r }: any) => r);
    return { revision: v.revision, generation: v.generation, items, more: false };
  };
  api.removeMember = async (id: string, uid: string) => {
    s.members.set(id, (s.members.get(id) ?? []).filter((m: any) => m.user_id !== uid));
  };
  api.writeItems = async (id: string, writes: any[], generation?: number) => {
    const v = s.vaults.get(id);
    if (generation !== undefined && generation !== v.generation) throw new ApiError(409, "new key");
    v.revision += 1;
    const applied: string[] = [];
    const conflicts: any[] = [];
    for (const w of writes) {
      const row = s.items.get(w.id);
      if (row && row.revision > (w.base_revision ?? 0)) { conflicts.push({ id: w.id, reason: "changed", revision: row.revision, blob: row.blob, deleted: row.deleted }); continue; }
      s.items.set(w.id, { id: w.id, vaultId: id, revision: v.revision, blob: w.blob, deleted: !!w.deleted, purged: !w.blob, updated_at: new Date().toISOString() });
      applied.push(w.id);
    }
    return { revision: v.revision, applied, conflicts };
  };
  api.versions = async () => [];
  api.members = async (id: string) => s.members.get(id) ?? [];
  api.addMember = async (id: string, b: any) => {
    const k = s.userKeys.get(b.user_id);
    s.members.set(id, [...(s.members.get(id) ?? []), { user_id: b.user_id, username: k.username, x25519_pub: k.x25519_pub, ed25519_pub: k.ed25519_pub, grant: b.grant, role: b.role, accepted: false }]);
  };
  api.rotate = async (id: string, b: any) => {
    s.rotations.push(b);
    const v = s.vaults.get(id);
    v.generation += 1;
    v.revision += 1;
    v.name = b.name;
    const mine = b.members.find((m: any) => m.user_id === userId);
    v.wrapped_key = mine.grant.wrapped_key;
    v.signature = mine.grant.signature;
    v.member_generation = v.generation;
    for (const m of b.members) {
      const row = (s.members.get(id) ?? []).find((x: any) => x.user_id === m.user_id);
      if (row) row.grant = m.grant;
    }
    for (const i of b.items) { const row = s.items.get(i.id); row.blob = i.blob; row.revision = v.revision; }
  };
  api.userKeys = async (id: string) => {
    const k = s.userKeys.get(id);
    if (!k) throw new Error("no such user");
    return { user_id: id, username: k.username ?? id, x25519_pub: k.x25519_pub, ed25519_pub: k.ed25519_pub };
  };
  api.request = async (method: string, path: string, body: any) => {
    if (method === "GET" && path === "/emergency") return s.emergency;
    if (method === "POST" && path === "/emergency") { s.emergency.push({ id: "real", grantor_id: userId, grantor: "alice", grantee_id: body.grantee_id, grantee: "contact", wait_days: 3, state: "accepted", opened_vaults: [] }); return {}; }
    if (method === "PUT" && /\/emergency\/.*\/kit/.test(path)) {
      s.wrapped.push(body);
      for (const r of s.emergency) if (path.includes(r.id)) r.state = "ready";
      return {};
    }
    if (method === "GET" && path === "/backin/for-me") return s.asked ?? [];
    const move = path.match(/^\/vaults\/(.*)\/move$/);
    if (method === "POST" && move) {
      const [a, b] = [s.vaults.get(move[1]), s.vaults.get(body.to_vault)];
      if (a.generation !== body.from_generation || b.generation !== body.to_generation) throw new ApiError(409, "new key");
      for (const i of body.items) {
        const row = s.items.get(i.id);
        if (row.revision !== i.base_revision) throw new ApiError(409, "changed");
        a.revision += 1;
        b.revision += 1;
        s.items.set(i.new_id, { id: i.new_id, vaultId: b.id, revision: b.revision, blob: i.blob, deleted: false, purged: false, updated_at: new Date().toISOString() });
        Object.assign(row, { blob: null, purged: true, deleted: true, revision: a.revision });
        s.moved = [...(s.moved ?? []), i];
      }
      return { source_revision: a.revision, target_revision: b.revision };
    }
    throw new Error(`unhandled ${method} ${path}`);
  };
  api.deviceRequestCreate = async () => ({ id: "req-1", code: "ABC", poll_secret: "p", expires_at: "" });
  api.deviceRequestPoll = async () => ({ status: s.status, approver_pub: s.approverPub, payload: s.payload });
  return { api, s };
}

function persona(username: string) {
  const x = randomBytes(32);
  const e = randomBytes(32);
  return { x, e, username, keys: { x25519_pub: b64u(x25519Public(x)), ed25519_pub: b64u(ed25519Public(e)), username } };
}

async function vaultKeyVia(p: { x: Uint8Array }, vaultId: string, memberId: string, wrapped: string) {
  return openSealed(p.x, fromB64u(wrapped), aad(vaultId, "", `vault_key:${memberId}`));
}

async function fresh(store: any = new MemoryStore()) {
  const { api, s } = server();
  const c = new VaultClient(api, store);
  c.strongEnough = async () => true;
  const { secretKey } = await c.setup(MASTER);
  return { api, s, c, secretKey, store };
}


describe("a hostile server", () => {
  it("can't make up a trusted person and be handed the keys", async () => {
    const { s, c } = await fresh();
    const vid = await c.personalVaultId();
    await c.saveNew(vid, newBody("login", "Bank", { password: "hunter2-secret" }));
    await c.sync();
    const evil = persona("nobody");
    const fake = "99999999-9999-4999-8999-999999999999";
    s.userKeys.set(fake, evil.keys);
    s.emergency = [{ id: "e1", grantor_id: ALICE, grantor: "alice", grantee_id: fake, grantee: "nobody", wait_days: 90, state: "accepted", opened_vaults: [] }];
    await c.sync();
    await c.refreshTrusted();
    expect(s.wrapped).toEqual([]);
  });

  it("seals to a trusted person they chose, and stops if that person's keys change", async () => {
    const { s, c } = await fresh();
    const contact = persona("carol");
    const cid = "33333333-3333-4333-8333-333333333333";
    s.userKeys.set(cid, contact.keys);
    await c.trustedInvite(cid);
    // Named, and marked accepted by the server, but those keys are only the server's word so far.
    // It could as easily be the server's own, and it would then hold every key. Nothing goes.
    await c.refreshTrusted();
    expect(s.wrapped).toEqual([]);
    await c.markVerified(cid);
    await c.refreshTrusted();
    expect(s.wrapped).toHaveLength(1);
    // Both halves are with the server now, and it can open neither.
    const { keyset_box, share } = s.wrapped[0];
    const own = b64u(c.encodedKeyset());
    expect(keyset_box + share).not.toContain(own.slice(4, 40));
    const cr = await openSealed(contact.x, fromB64u(share), aad(s.account.account_id, "", `backin_share:${cid}`));
    expect(cr).toHaveLength(32);
    // Once is enough.
    await c.refreshTrusted();
    expect(s.wrapped).toHaveLength(1);

    // Same person, new keys: the server's swapped them in, and says it needs doing again.
    s.wrapped.length = 0;
    s.userKeys.set(cid, persona("carol").keys);
    s.emergency[0].state = "accepted";
    await c.refreshTrusted();
    expect(s.wrapped).toEqual([]);
  });

  it("\"they match\" is about the words that were on screen, not whatever the server says next", async () => {
    const { s, c } = await fresh();
    const cid = "44444444-4444-4444-8444-444444444444";
    const real = persona("dana").keys;
    s.userKeys.set(cid, real);
    const shown = await c.identityWordsFor(cid);
    s.userKeys.set(cid, persona("dana").keys);
    await expect(c.markVerified(cid, shown)).rejects.toThrow(/changed/);
    expect((await c.trustEntries())[cid]?.verified).toBeFalsy();
    s.userKeys.set(cid, real);
    await c.markVerified(cid, shown);
    expect((await c.trustEntries())[cid]?.verified).toBe(true);
  });

  it("can't get a new vault key sealed to someone else when a member's removed", async () => {
    const { s, c } = await fresh();
    const vid = await c.createSharedVault("Team");
    const bob = persona("bob");
    const bobId = "22222222-2222-4222-8222-222222222222";
    const carolId = "33333333-3333-4333-8333-333333333333";
    s.userKeys.set(bobId, bob.keys);
    s.userKeys.set(carolId, persona("carol").keys);
    await c.addMember(vid, bobId, "edit");
    await c.addMember(vid, carolId, "edit");

    // A pinned member's key swapped in the list.
    const bobRow = s.members.get(vid).find((m: any) => m.user_id === bobId);
    const honest = bobRow.x25519_pub;
    bobRow.x25519_pub = persona("evil").keys.x25519_pub;
    await expect(c.removeMembers(vid, [carolId])).rejects.toBeInstanceOf(KeyChangedError);
    expect(s.rotations).toEqual([]);
    bobRow.x25519_pub = honest;

    // Somebody slipped into the list, with no say from anyone.
    const evil = persona("newcomer");
    const evilId = "66666666-6666-4666-8666-666666666666";
    s.members.get(vid).push({ user_id: evilId, username: "newcomer", x25519_pub: evil.keys.x25519_pub, ed25519_pub: evil.keys.ed25519_pub });
    await expect(c.removeMembers(vid, [carolId])).rejects.toThrow(/Check who gets the new key/);
    expect(s.rotations).toEqual([]);
    // It's named, for the person to decide.
    expect((await c.rotationPlan(vid, [carolId])).find((p) => p.userId === evilId)?.known).toBe(false);
  });

  it("can't plant a vault as your personal one, or swap the real one's key", async () => {
    const { s, c } = await fresh(new IdbOrderStore());
    const realId = await c.personalVaultId();
    const me = (await c.store.getAccount())!;
    const evil = persona("alice");
    const fake = "00000000-0000-4000-8000-00000000abcd";
    s.userKeys.set(fake, evil.keys);
    const phantom = "00000000-0000-4000-8000-000000000001";
    const K = randomBytes(32);
    const wrapped = await sealTo(fromB64u(me.x25519Pub), K, aad(phantom, "", `vault_key:${ALICE}`));
    const sig = ed25519Sign(evil.e, grantInput(phantom, ALICE, 1, wrapped));
    s.vaults.set(phantom, { id: phantom, kind: "personal", revision: 0, generation: 1, name: await sealField(await aesKey(K), phantom, "name", "Personal"), role: "manage", wrapped_key: b64u(wrapped), signature: b64u(sig), granted_by: fake, member_generation: 1, accepted: true, member_count: 1 });
    await c.sync();
    expect(await c.personalVaultId()).toBe(realId);
    // Nothing from it opens, and new saves go to the real one.
    s.items.set("planted", { id: "planted", vaultId: phantom, revision: 1, blob: "x", deleted: false, purged: false, updated_at: new Date().toISOString() });
    s.vaults.get(phantom).revision = 1;
    await c.sync();
    expect(c.allItems({ includeSystem: true }).some((i) => i.vaultId === phantom)).toBe(false);

    // And the real one's grant replaced outright with one the server signed.
    const K2 = randomBytes(32);
    const w2 = await sealTo(fromB64u(me.x25519Pub), K2, aad(realId, "", `vault_key:${ALICE}`));
    const v = s.vaults.get(realId);
    Object.assign(v, { wrapped_key: b64u(w2), signature: b64u(ed25519Sign(evil.e, grantInput(realId, ALICE, 2, w2))), granted_by: fake, member_generation: 2, generation: 2 });
    const r = await c.sync();
    expect(r.rollback).toContain(realId);
    expect(await c.personalVaultId()).toBe(realId);
    const saved = await c.saveNew(realId, newBody("login", "After", { password: "secret-3" }));
    await c.sync();
    const row = s.items.get(saved.id);
    if (row?.blob) await expect(decryptItem(await aesKey(K2), realId, saved.id, fromB64u(row.blob))).rejects.toBeTruthy();
  });

  it("can't open a shared vault for you just by saying you accepted it", async () => {
    const { s, c } = await fresh();
    const me = (await c.store.getAccount())!;
    const inviter = persona("dana");
    const did = "77777777-7777-4777-8777-777777777777";
    s.userKeys.set(did, inviter.keys);
    const vid = "88888888-8888-4888-8888-888888888888";
    const K = randomBytes(32);
    const wrapped = await sealTo(fromB64u(me.x25519Pub), K, aad(vid, "", `vault_key:${ALICE}`));
    s.vaults.set(vid, { id: vid, kind: "shared", revision: 0, generation: 1, name: await sealField(await aesKey(K), vid, "name", "Shared"), role: "view", wrapped_key: b64u(wrapped), signature: b64u(ed25519Sign(inviter.e, grantInput(vid, ALICE, 1, wrapped))), granted_by: did, member_generation: 1, accepted: true, member_count: 2 });
    await c.sync();
    expect((await c.trustEntries())[did]).toBeUndefined();
    expect((await c.vaults()).find((v) => v.id === vid)?.displayName).toBe("(can't open)");

    // The person accepts: now it opens, on the keys they were shown.
    api_accept(s, c);
    await c.acceptVault(vid);
    expect((await c.vaults()).find((v) => v.id === vid)?.displayName).toBe("Shared");
    expect((await c.trustEntries())[did]?.ed25519).toBe(inviter.keys.ed25519_pub);
  });

  it("can't bring back an old vault key after someone's removed", async () => {
    const { s, c } = await fresh();
    const vid = await c.createSharedVault("Team");
    const mallory = persona("mallory");
    const mid = "44444444-4444-4444-8444-444444444444";
    s.userKeys.set(mid, mallory.keys);
    await c.addMember(vid, mid, "edit");
    const m = s.members.get(vid).find((x: any) => x.user_id === mid);
    const K1 = await vaultKeyVia(mallory, vid, mid, m.grant.wrapped_key);
    const oldGrant = { wrapped_key: s.vaults.get(vid).wrapped_key, signature: s.vaults.get(vid).signature, name: s.vaults.get(vid).name };
    await c.removeMembers(vid, [mid]);
    const v = s.vaults.get(vid);
    Object.assign(v, { ...oldGrant, member_generation: 1, generation: 1, revision: v.revision + 5 });
    const r = await c.sync();
    expect(r.rollback).toContain(vid);
    const after = await c.saveNew(vid, newBody("login", "After removal", { password: "for-remaining-members" }));
    await c.sync();
    const row = s.items.get(after.id);
    if (row?.blob) await expect(decryptItem(await aesKey(K1), vid, after.id, fromB64u(row.blob))).rejects.toBeTruthy();
  });

  it("can't serve an older copy of an item, whatever revision it claims", async () => {
    const { s, c } = await fresh();
    const vid = await c.personalVaultId();
    const it1 = await c.saveNew(vid, newBody("login", "Mail", { password: "old-compromised" }));
    await c.sync();
    const oldBlob = s.items.get(it1.id).blob;
    await c.update(it1.id, { ...c.get(it1.id)!.body, password: "new-strong" });
    await c.sync();
    const v = s.vaults.get(vid);
    v.revision += 100;
    s.items.get(it1.id).blob = oldBlob;
    s.items.get(it1.id).revision = v.revision;
    const r = await c.sync();
    expect(r.rollback).toContain(vid);
    expect(c.get(it1.id)!.body.password).toBe("new-strong");
  });

  it("can't wipe a device by claiming a different account", async () => {
    const { s, c, store } = await fresh();
    const vid = await c.createSharedVault("Team");
    const bobId = "22222222-2222-4222-8222-222222222222";
    s.userKeys.set(bobId, persona("bob").keys);
    await c.addMember(vid, bobId, "edit");
    await c.lock();
    s.sessionAccountId = "deadbeef-dead-4ead-8ead-deadbeefdead";
    await expect(c.unlock(MASTER)).rejects.toBeInstanceOf(WrongPasswordError);
    expect(await store.getMeta("trust")).toHaveProperty(bobId);
    expect((await store.getVaults()).length).toBeGreaterThan(0);
    s.sessionAccountId = null;
    await c.unlock(MASTER);
    expect(c.unlocked).toBe(true);
    expect((await c.trustEntries())[bobId]).toBeTruthy();
  });

  it("can't get a password guess out of a Secret Key it made up", async () => {
    const { s, api } = await fresh();
    const d = new VaultClient(api, new MemoryStore());
    const join = await d.requestDevice("phone");
    const forged = randomBytes(16);
    const devicePub: Uint8Array = (join as any).pub;
    const sealed = await sealTo(devicePub, new TextEncoder().encode(JSON.stringify({ secret_key: b64u(forged), account_id: "x" })), aad(join.id, "", "device_join"));
    s.status = "approved";
    s.payload = b64u(sealed);
    s.approverPub = null;
    await join.poll().catch(() => undefined);
    s.account = { ...s.account, kdf: KDF_FLOOR };
    const before = s.authKeys.length;
    await expect(d.unlock(MASTER, forged)).rejects.toBeInstanceOf(WrongPasswordError);
    // Nothing derived from the password left the device.
    expect(s.authKeys.length).toBe(before);
    void deriveRootRaw;
  });

  it("can't switch the local check off by leaving a field out", async () => {
    const { s, api, secretKey } = await fresh();
    const d = new VaultClient(api, new MemoryStore());
    const real = api.prelogin;
    api.prelogin = async () => ({ ...(await real()), wrapped_keyset: null });
    const before = s.authKeys.length;
    await expect(d.unlock(MASTER, secretKey)).rejects.toThrow(/didn't send/);
    expect(s.authKeys.length).toBe(before);
    api.prelogin = real;
  });

  it("can't lower key settings through a session answer", async () => {
    const { s, c } = await fresh();
    await c.upgradeKdf(MASTER, { alg: "argon2id", m: 131072, t: 3, p: 1 });
    await c.lock();
    const real = c.api.createSession;
    c.api.createSession = async (a: string) => ({ ...(await real(a)), kdf: { alg: "argon2id", m: 65536, t: 3, p: 1 } });
    await expect(c.unlock(MASTER)).rejects.toThrow(/weaker/);
    c.api.createSession = real;
    void s;
  });

  it("can't get weaker key settings accepted", async () => {
    const { s, c, secretKey } = await fresh();
    await c.upgradeKdf(MASTER, { alg: "argon2id", m: 131072, t: 3, p: 1 });
    await c.lock();
    s.account = { ...s.account, kdf: { alg: "argon2id", m: 65536, t: 3, p: 1 } };
    await expect(c.unlock(MASTER)).rejects.toThrow(/weaker/);
    void secretKey;
  });

  it("a device that missed a key change moves its edits to the new key, with nobody hostile", async () => {
    const { s, api, c, secretKey } = await fresh();
    const vid = await c.createSharedVault("Team");
    const mallory = persona("mallory");
    const mid = "44444444-4444-4444-8444-444444444444";
    s.userKeys.set(mid, mallory.keys);
    await c.addMember(vid, mid, "edit");
    const K1 = await vaultKeyVia(mallory, vid, mid, s.members.get(vid).find((x: any) => x.user_id === mid).grant.wrapped_key);
    await c.sync();
    const c2 = new VaultClient(api, new MemoryStore());
    await c2.unlock(MASTER, secretKey);
    const offline = await c2.saveNew(vid, newBody("login", "Added offline", { password: "written-before-seeing-rotation" }));
    await c.removeMembers(vid, [mid]);
    await c2.sync();
    const row = s.items.get(offline.id);
    expect(row).toBeTruthy();
    await expect(decryptItem(await aesKey(K1), vid, offline.id, fromB64u(row.blob))).rejects.toBeTruthy();
    await c.sync();
    expect(c.get(offline.id)?.body.password).toBe("written-before-seeing-rotation");
  });

  it("a member's junk blob doesn't stop them being rotated out", async () => {
    const { s, c } = await fresh();
    const vid = await c.createSharedVault("Team");
    const mid = "44444444-4444-4444-8444-444444444444";
    s.userKeys.set(mid, persona("mallory").keys);
    await c.addMember(vid, mid, "edit");
    await c.saveNew(vid, newBody("login", "Real", { password: "real" }));
    await c.sync();
    const v = s.vaults.get(vid);
    v.revision += 1;
    s.items.set("poison", { id: "11111111-aaaa-4aaa-8aaa-111111111111", vaultId: vid, revision: v.revision, blob: b64u(randomBytes(200)), deleted: false, purged: false, updated_at: new Date().toISOString() });
    await c.sync();
    const list = await c.removeMembers(vid, [mid]);
    expect(list.map((i) => i.body.title)).toEqual(["Real"]);
    expect(s.rotations).toHaveLength(1);
    expect(s.rotations[0].items.map((i: any) => i.id)).not.toContain("11111111-aaaa-4aaa-8aaa-111111111111");
  });
});

describe("a member of a shared vault, with the server", () => {
  it("can't plant a trust book there, naming themselves a contact", async () => {
    const { s, c } = await fresh();
    const me = (await c.store.getAccount())!;
    const inviter = persona("dana");
    const did = "77777777-7777-4777-8777-777777777777";
    s.userKeys.set(did, inviter.keys);
    const vid = "88888888-8888-4888-8888-888888888888";
    const K = randomBytes(32);
    const wrapped = await sealTo(fromB64u(me.x25519Pub), K, aad(vid, "", `vault_key:${ALICE}`));
    s.vaults.set(vid, { id: vid, kind: "shared", revision: 1, generation: 1, name: await sealField(await aesKey(K), vid, "name", "Shared"), role: "view", wrapped_key: b64u(wrapped), signature: b64u(ed25519Sign(inviter.e, grantInput(vid, ALICE, 1, wrapped))), granted_by: did, member_generation: 1, accepted: true, member_count: 2 });
    (c.api as any).acceptVault = async () => undefined;
    await c.acceptVault(vid);

    const itemId = "99999999-aaaa-4aaa-8aaa-999999999999";
    const planted = newBody("trust", "trust-book", { trustBook: { people: {}, accepted: [], contacts: [did], generations: {} } });
    const blob = await encryptItem(await aesKey(K), vid, itemId, planted);
    s.items.set(itemId, { id: itemId, vaultId: vid, revision: 1, blob: b64u(blob), deleted: false, purged: false, updated_at: new Date().toISOString() });
    await c.sync();
    await c.lock();
    await c.unlock(MASTER);
    s.emergency = [{ id: "e2", grantor_id: ALICE, grantor: "alice", grantee_id: did, grantee: "dana", wait_days: 1, state: "accepted", opened_vaults: [] }];
    await c.refreshTrusted();
    expect(s.wrapped).toEqual([]);
  });

  it("a forged new key can't lock a vault for good", async () => {
    const { s, c } = await fresh();
    const vid = await c.createSharedVault("Mine");
    await c.saveNew(vid, newBody("login", "Kept", { password: "kept" }));
    await c.sync();
    const v = s.vaults.get(vid);
    const good = { wrapped_key: v.wrapped_key, signature: v.signature, member_generation: v.member_generation, generation: v.generation };
    Object.assign(v, { wrapped_key: b64u(randomBytes(94)), signature: b64u(randomBytes(64)), member_generation: 999, generation: 999 });
    const r = await c.sync();
    expect(r.rollback).toContain(vid);
    expect(c.allItems().map((i) => i.body.password)).toContain("kept");
    Object.assign(v, good);
    await c.sync();
    await c.lock();
    await c.unlock(MASTER);
    expect(c.allItems().map((i) => i.body.password)).toContain("kept");
  });

  it("leaving your own vault off the list doesn't delete it here", async () => {
    const { s, c } = await fresh();
    const vid = await c.personalVaultId();
    await c.saveNew(vid, newBody("login", "Mine", { password: "mine" }));
    await c.sync();
    const row = s.vaults.get(vid);
    s.vaults.delete(vid);
    const r = await c.sync();
    expect(r.rollback).toContain(vid);
    expect(c.allItems().map((i) => i.body.password)).toContain("mine");
    s.vaults.set(vid, row);
  });
});

// Found by the extension's browser tests, 2026-11-18: the page syncs on its own (a timer, a
// nudge from another device), and one of those in flight while the person pressed Accept put
// back the trust book from before, so the vault they'd just accepted read "(can't open)".
describe("a sync already running when the person decides something", () => {
  it("doesn't undo accepting a shared vault", async () => {
    const { s, c } = await fresh(new CopyingStore());
    const me = (await c.store.getAccount())!;
    const inviter = persona("dana");
    const did = "77777777-7777-4777-8777-777777777777";
    s.userKeys.set(did, inviter.keys);
    const vid = "88888888-8888-4888-8888-888888888888";
    const K = randomBytes(32);
    const wrapped = await sealTo(fromB64u(me.x25519Pub), K, aad(vid, "", `vault_key:${ALICE}`));
    s.vaults.set(vid, { id: vid, kind: "shared", revision: 0, generation: 1, name: await sealField(await aesKey(K), vid, "name", "Shared"), role: "view", wrapped_key: b64u(wrapped), signature: b64u(ed25519Sign(inviter.e, grantInput(vid, ALICE, 1, wrapped))), granted_by: did, member_generation: 1, accepted: false, member_count: 2 });
    await c.sync();
    api_accept(s, c);
    // A page opened afresh, as it is when someone comes to accept.
    await c.lock();
    await c.unlock(MASTER);

    // A background sync gets as far as reading what this device has decided, and is held there
    // until the person's choice is being written down.
    const store: any = c.store;
    const real = store.getMeta.bind(store);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let reached!: () => void;
    const there = new Promise<void>((r) => (reached = r));
    let armed = true;
    store.getMeta = async (key: string) => {
      const value = await real(key);
      if (armed && key === "trust_generations") {
        armed = false;
        reached();
        await held;
      }
      return value;
    };
    const realSet = store.setMeta.bind(store);
    let first = true;
    store.setMeta = async (key: string, value: unknown) => {
      await realSet(key, value);
      if (first && !armed && key === "trust") {
        first = false;
        release();
        await new Promise((r) => setTimeout(r, 30));
      }
    };
    const background = c.sync();
    await there;

    await c.acceptVault(vid);
    release();
    await background;
    store.getMeta = real;
    store.setMeta = realSet;

    expect((await c.vaults()).find((v) => v.id === vid)?.displayName).toBe("Shared");
    expect((await c.trustEntries())[did]?.ed25519).toBe(inviter.keys.ed25519_pub);
    // And it's still so after a lock, from what was saved.
    await c.sync();
    await c.lock();
    await c.unlock(MASTER);
    expect((await c.vaults()).find((v) => v.id === vid)?.displayName).toBe("Shared");
  });
});

function api_accept(s: any, c: VaultClient) {
  (c.api as any).acceptVault = async () => undefined;
  void s;
}

// The 2026-11-08 review (F1, F2, F6): a shared vault you made has a grant you signed, and every
// member holds its key. A server that calls it "personal" mustn't make it count as yours.
describe("a member of a shared vault you made, with the server", () => {
  const MALLORY = "55555555-5555-4555-8555-555555555555";
  const CAROL = "33333333-3333-4333-8333-333333333333";

  async function plantedTeam() {
    const f = await fresh();
    const { s, c } = f;
    const realId = await c.personalVaultId();
    await c.saveNew(realId, newBody("login", "Bank", { password: "hunter2-secret" }));
    const vid = await c.createSharedVault("Team");
    const mallory = persona("mallory");
    s.userKeys.set(MALLORY, mallory.keys);
    await c.addMember(vid, MALLORY, "edit");
    await c.sync();
    const K = await vaultKeyVia(mallory, vid, MALLORY, s.members.get(vid).find((m: any) => m.user_id === MALLORY).grant.wrapped_key);
    // Mallory writes a trust book into the vault she's in, naming herself checked and a contact,
    // with a "this is my own vault" statement she signed herself.
    const itemId = "99999999-bbbb-4bbb-8bbb-999999999999";
    const planted = newBody("trust", "trust-book", {
      trustBook: { people: { [MALLORY]: { x25519: mallory.keys.x25519_pub, ed25519: mallory.keys.ed25519_pub, firstSeen: "", verified: true, username: "mallory" } }, accepted: [], contacts: [MALLORY], generations: {} },
      trustState: { contacts: { [MALLORY]: 99 }, made: [], shared: [] },
      homeSig: b64u(ed25519Sign(mallory.e, homeInput(ALICE, vid))),
    });
    const v = s.vaults.get(vid);
    v.revision += 1;
    const plantedBlob = b64u(await encryptItem(await aesKey(K), vid, itemId, planted));
    s.items.set(itemId, { id: itemId, vaultId: vid, revision: v.revision, blob: plantedBlob, deleted: false, purged: false, updated_at: new Date().toISOString() });
    // The server calls it personal, and makes up an accepted emergency row for her.
    v.kind = "personal";
    s.emergency = [{ id: "e9", grantor_id: ALICE, grantor: "alice", grantee_id: MALLORY, grantee: "mallory", wait_days: 1, state: "accepted", opened_vaults: [] }];
    return { ...f, realId, vid, mallory, K, itemId, plantedBlob };
  }

  it("can't get your vault keys sealed to her by calling it your personal vault", async () => {
    const { s, c, realId, vid, itemId, plantedBlob } = await plantedTeam();
    const r = await c.sync();
    await c.refreshTrusted();
    expect(s.wrapped).toEqual([]);
    expect(r.rollback).toContain(vid);
    expect((await c.trustEntries())[MALLORY]?.verified).toBeFalsy();
    expect(await c.personalVaultId()).toBe(realId);
    // And after a lock and unlock, from the offline copy.
    await c.lock();
    await c.unlock(MASTER);
    await c.refreshTrusted();
    expect(s.wrapped).toEqual([]);
    expect(await c.personalVaultId()).toBe(realId);
    // Her trust book was never written over with the real one, where she could read it.
    expect(s.items.get(itemId).blob).toBe(plantedBlob);
    expect(c.isOwn(vid)).toBe(false);
  });

  it("can't do it on your other device either, even with the labels swapped", async () => {
    const { s, c, api, secretKey, realId, vid } = await plantedTeam();
    await c.sync();
    // The real one called shared, the shared one called personal.
    s.vaults.get(realId).kind = "shared";
    const c2 = new VaultClient(api, new MemoryStore());
    await c2.unlock(MASTER, secretKey);
    await c2.refreshTrusted();
    expect(s.wrapped).toEqual([]);
    expect(await c2.personalVaultId()).toBe(realId);
    expect(c2.isOwn(vid)).toBe(false);
    expect((await c2.trustEntries())[MALLORY]?.verified).toBeFalsy();
    const saved = await c2.saveNew(await c2.personalVaultId(), newBody("login", "From the phone", { password: "phone-secret" }));
    await c2.sync();
    expect(s.items.get(saved.id)?.vaultId).toBe(realId);
    void c;
  });

  it("a device from before this fix keeps its own vault, and doesn't fall for it", async () => {
    const { s, c, store, realId } = await plantedTeam();
    // As an older version left it: no pinned list, just the vault it saved to.
    await store.deleteMeta("own_vaults");
    await c.lock();
    await c.unlock(MASTER);
    await c.refreshTrusted();
    expect(s.wrapped).toEqual([]);
    expect(await c.personalVaultId()).toBe(realId);
    expect(await store.getMeta("own_vaults")).toEqual([realId]);
  });

  it("a removed trusted person stays removed, whatever your other devices remember", async () => {
    const { s, c, api, secretKey } = await fresh();
    s.userKeys.set(CAROL, persona("carol").keys);
    const real = api.request;
    api.request = async (m: string, p: string, b: any) => (m === "DELETE" ? {} : real(m, p, b));
    await c.trustedInvite(CAROL);
    await c.markVerified(CAROL);
    await c.sync();
    const c2 = new VaultClient(api, new MemoryStore());
    await c2.unlock(MASTER, secretKey);
    const dana = "77777777-7777-4777-8777-777777777777";
    const erin = "88888888-8888-4888-8888-888888888888";
    s.userKeys.set(dana, persona("dana").keys);
    s.userKeys.set(erin, persona("erin").keys);
    await c2.markVerified(dana);
    expect(await c2.store.getMeta("trust_contacts")).toContain(CAROL);
    const row = s.emergency[0];
    await c.trustedEnd(row);
    s.emergency = [];
    // The other device saves its trust book from its older list, as it would after any change.
    await c2.markVerified(erin);
    await c2.sync();
    await c.sync();
    // The server brings the row back, and both devices are asked to seal.
    s.wrapped.length = 0;
    s.emergency = [{ ...row, state: "accepted" }];
    await c.refreshTrusted();
    await c2.refreshTrusted();
    expect(s.wrapped).toEqual([]);
    // Naming her again is the person's own act, and works.
    s.emergency = [];
    await c2.trustedInvite(CAROL);
    await c2.sync();
    await c.sync();
    await c.refreshTrusted();
    expect(s.wrapped.length).toBeGreaterThan(0);
  });

  it("a bookmark deleted on one device isn't brought back by another that only moved it, but an edit still wins", async () => {
    const { api, c, secretKey } = await fresh();
    const vid = await c.personalVaultId();
    const moved = await c.saveNew(vid, newBody("bookmark", "Moved", { bookmark: { parent: "root:bar", pos: 1024, url: "https://moved.example/" } }));
    const renamed = await c.saveNew(vid, newBody("bookmark", "Renamed", { bookmark: { parent: "root:bar", pos: 2048, url: "https://renamed.example/" } }));
    const other = await c.saveNew(vid, newBody("bookmark", "Other way", { bookmark: { parent: "root:bar", pos: 3072, url: "https://other.example/" } }));
    await c.sync();
    const c2 = new VaultClient(api, new MemoryStore());
    await c2.unlock(MASTER, secretKey);
    await c2.sync();
    // One device deletes two; the other, not having heard, reorders one and renames the other.
    await c.trashItem(moved.id);
    await c.trashItem(renamed.id);
    await c.sync();
    await c2.update(moved.id, { ...c2.get(moved.id)!.body, bookmark: { parent: "root:other", pos: 512, url: "https://moved.example/" } });
    await c2.update(renamed.id, { ...c2.get(renamed.id)!.body, title: "Renamed here" });
    // And the other way round: the move reaches the server first, then the delete meets it.
    await c2.update(other.id, { ...c2.get(other.id)!.body, bookmark: { parent: "root:bar", pos: 256, url: "https://other.example/" } });
    await c2.sync();
    await c.sync();
    await c.trashItem(other.id).catch(() => undefined);
    await c2.update(other.id, { ...c2.get(other.id)!.body, bookmark: { parent: "root:bar", pos: 128, url: "https://other.example/" } });
    await c2.sync();
    await c.sync();
    await c2.sync();
    await c.sync();
    for (const d of [c, c2]) {
      expect(d.get(moved.id)?.deleted).toBe(true);
      expect(d.get(other.id)?.deleted).toBe(true);
      expect(d.get(renamed.id)?.deleted).toBe(false);
      expect(d.get(renamed.id)?.body.title).toBe("Renamed here");
    }
  });
});

describe("a new device with only the vault password", () => {
  /** The server's part, as app/passwords/join.py has it. */
  function joining(api: any, s: any) {
    s.join = null;
    s.puts = 0;
    s.sent = [];
    const prelogin = api.prelogin;
    api.prelogin = async () => ({ ...(await prelogin()), join: s.join && { kdf: s.join.kdf, salt: s.join.salt, locked: !!s.locked, wait_until: null } });
    api.joinStatus = async () => ({ available: true, saved: !!s.join, failed: 0, locked_at: null });
    api.joinPut = async (b: any) => { s.join = b; s.puts++; };
    api.joinDelete = async () => { s.join = null; };
    api.joinOpen = async (auth: string) => {
      s.sent.push(auth);
      if (s.locked) throw new ApiError(423, "vault_join_locked");
      if (!s.join || auth !== s.join.auth) throw new ApiError(401, { code: "wrong_password", left: 9 });
      return { box: s.join.box };
    };
    const rekey = api.rekey;
    api.rekey = async (b: any) => { await rekey(b); s.join = b.join ?? null; };
  }
  const strong = async (pw: string) => pw.length > 12;

  async function withCopy() {
    const { api, s } = server();
    joining(api, s);
    const store = new MemoryStore();
    const c = new VaultClient(api, store);
    c.strongEnough = strong;
    const { secretKey } = await c.setup(MASTER);
    await c.sync();
    expect(await c.keepJoin(MASTER)).toBe(true);
    return { api, s, c, store, secretKey };
  }
  function another(api: any, store = new MemoryStore()) {
    const c = new VaultClient(api, store);
    c.strongEnough = strong;
    return c;
  }

  it("opens with the password alone, and what's sent and kept gives neither away", async () => {
    const { api, s, c, secretKey } = await withCopy();
    await c.saveNew(await c.personalVaultId(), newBody("login", "Shop", { password: "pw" }));
    await c.sync();
    const d = another(api);
    expect(await d.joinOffer()).toEqual({ offered: true, locked: false });
    await d.joinWithPassword(MASTER);
    await d.sync();
    expect(d.allItems().map((i) => i.body.title)).toEqual(["Shop"]);
    expect(await d.hasDeviceKit()).toBe(true);
    // The copy is not the key, and the check is not what signs in to the vault.
    expect(s.join.box).not.toContain(b64u(secretKey));
    expect(s.authKeys).not.toContain(s.join.auth);
    // Once only.
    expect(await d.keepJoin(MASTER)).toBe(false);
    expect(s.puts).toBe(1);
  });

  it("says how many tries are left, and that it's locked", async () => {
    const { api, s } = await withCopy();
    const d = another(api);
    await expect(d.joinWithPassword("not the password at all")).rejects.toMatchObject({ left: 9, locked: false });
    s.locked = true;
    expect(await d.joinOffer()).toEqual({ offered: true, locked: true });
    await expect(d.joinWithPassword(MASTER)).rejects.toMatchObject({ locked: true });
    expect(await d.hasDeviceKit()).toBe(false);
  });

  it("won't derive anything for a server asking for weak settings", async () => {
    const { api, s } = await withCopy();
    s.join.kdf = { ...s.join.kdf, m: 1024 };
    await expect(another(api).joinWithPassword(MASTER)).rejects.toThrow(/KDF/);
    expect(s.sent).toEqual([]);
  });

  it("a copy the server made up opens nothing, and nothing more is sent", async () => {
    const { api, s } = await withCopy();
    api.joinOpen = async () => ({ box: b64u(randomBytes(45)) });
    const before = s.authKeys.length;
    await expect(another(api).joinWithPassword(MASTER)).rejects.toBeInstanceOf(JoinRefusedError);
    expect(s.authKeys.length).toBe(before);
  });

  it("no copy for a password that's easy to guess, nor for one that isn't theirs", async () => {
    const { api, s } = server();
    joining(api, s);
    const c = another(api);
    // From before a weak one was refused.
    c.strongEnough = async () => true;
    await c.setup("short pass");
    c.strongEnough = strong;
    expect(await c.keepJoin("short pass")).toBe(false);
    expect(await c.keepJoin("somebody else's password")).toBe(false);
    await expect(c.setJoin(true, "short pass")).rejects.toThrow(/easy to guess/);
    expect(s.puts).toBe(0);
  });

  it("turned off, it stays off on every device, whatever the server says", async () => {
    const { api, s, c, store, secretKey } = await withCopy();
    // Nobody syncs by hand here: the switch has to have left this device when it says so.
    await c.setJoin(false);
    expect(s.join).toBeNull();
    expect(await c.keepJoin(MASTER)).toBe(false);
    // Another device of theirs, with the kit.
    const d = another(api);
    await d.unlock(MASTER, secretKey);
    await d.sync();
    expect((await d.joinState()).on).toBe(false);
    expect(await d.keepJoin(MASTER)).toBe(false);
    // Changing the password doesn't bring it back, nor does locking and unlocking.
    await c.changePassword(MASTER, `${MASTER} two`);
    expect(s.join).toBeNull();
    await c.lock();
    const again = another(api, store);
    await again.unlock(`${MASTER} two`);
    await again.sync();
    expect(await again.keepJoin(`${MASTER} two`)).toBe(false);
    expect(s.puts).toBe(1);
    // Back on, by them, and that travels too.
    await again.setJoin(true, `${MASTER} two`);
    expect(s.join).not.toBeNull();
    await d.sync();
    expect((await d.joinState()).on).toBe(true);
  });

  it("a copy made by a device that hadn't heard it's off goes again", async () => {
    const { api, s, c, secretKey } = await withCopy();
    const copy = s.join;
    await c.setJoin(false);
    s.join = copy;
    const d = another(api);
    await d.unlock(MASTER, secretKey);
    await d.sync();
    expect(await d.keepJoin(MASTER)).toBe(false);
    expect(s.join).toBeNull();
  });

  it("an older app that saves the trust book doesn't lose the switch", async () => {
    const { api, s, c, secretKey } = await withCopy();
    await c.setJoin(false);
    await c.sync();
    const old = another(api) as any;
    await old.unlock(MASTER, secretKey);
    await old.sync();
    const item = old.trustItem();
    const { joinOff, ...state } = item.body.trustState;
    expect(joinOff).toBe(1);
    await old.update(item.id, { ...item.body, trustState: state });
    await old.sync();
    await c.sync();
    const d = another(api);
    await d.unlock(MASTER, secretKey);
    await d.sync();
    expect((await d.joinState()).on).toBe(false);
    expect(s.join).toBeNull();
  });

  it("a new password or Secret Key comes with a new copy", async () => {
    const { api, s, c } = await withCopy();
    const first = s.join;
    await c.changePassword(MASTER, `${MASTER} two`);
    expect(s.join.auth).not.toBe(first.auth);
    await expect(another(api).joinWithPassword(MASTER)).rejects.toMatchObject({ left: 9 });
    await another(api).joinWithPassword(`${MASTER} two`);
    await c.rotateSecretKey(`${MASTER} two`);
    const d = another(api);
    await d.joinWithPassword(`${MASTER} two`);
    expect(d.unlocked).toBe(true);
  });

  it("a device whose Secret Key is out of date comes back in with the vault password", async () => {
    const { api, s, c, secretKey } = await withCopy();
    const store = new MemoryStore();
    const d = another(api, store);
    await d.unlock(MASTER, secretKey);
    await d.saveNew(await d.personalVaultId(), newBody("login", "Kept here", { password: "pw" }));
    await d.lock();
    await c.rotateSecretKey(MASTER);
    const again = another(api, store);
    // Nothing's guessed at the server for a wrong password unless the vault's keys did move.
    await expect(again.unlock("not the password at all")).rejects.toMatchObject({ left: 9 });
    await again.unlock(MASTER);
    // Its own unsent things are still there.
    expect(again.allItems().map((i) => i.body.title)).toEqual(["Kept here"]);
    await again.lock();
    const sent = s.sent.length;
    await expect(again.unlock("not the password at all")).rejects.toBeInstanceOf(WrongPasswordError);
    expect(s.sent.length).toBe(sent);
  });
});

describe("choosing a vault password", () => {
  it("a short or easy one is refused by the client itself, whichever screen asks", async () => {
    const { api, s } = server();
    const c = new VaultClient(api, new MemoryStore());
    c.strongEnough = async (pw) => new Set(pw).size > 5;
    await expect(c.setup("aaaaaaaaaa")).rejects.toBeInstanceOf(WeakPasswordError);
    await expect(c.setup("Sh0rt!x")).rejects.toBeInstanceOf(WeakPasswordError);
    expect(s.account).toBeNull();
    await c.setup(MASTER);
    const before = s.account.wrapped_keyset;
    await expect(c.changePassword(MASTER, "aaaaaaaaaa")).rejects.toBeInstanceOf(WeakPasswordError);
    expect(s.account.wrapped_keyset).toBe(before);
    // Without anything to judge it with, none is taken.
    c.strongEnough = undefined;
    await expect(c.changePassword(MASTER, `${MASTER} two`)).rejects.toBeInstanceOf(WeakPasswordError);
  });
});

describe("back in with a trusted person, and a server that lies", () => {
  const HELPER = "66666666-6666-4666-8666-666666666666";
  const DAY = 24 * 3600 * 1000;

  /** An owner (alice) and a trusted person, each on a server of their own, with this passing
   *  things between them as app/passwords/backin.py does. */
  async function two() {
    const o = await fresh();
    const hs = server(HELPER);
    const h = new VaultClient(hs.api, new MemoryStore());
    h.strongEnough = async () => true;
    await h.setup("the helper's own long password");
    const keysOf = (s: any, username: string) => ({ x25519_pub: s.account.x25519_pub, ed25519_pub: s.account.ed25519_pub, username });
    o.s.userKeys.set(HELPER, keysOf(hs.s, "sam"));
    hs.s.userKeys.set(ALICE, keysOf(o.s, "alice"));
    await o.c.saveNew(await o.c.personalVaultId(), newBody("login", "Bank", { password: "kept-secret" }));
    await o.c.trustedInvite(HELPER);
    await o.c.markVerified(HELPER);
    await o.c.sync();
    expect(o.s.wrapped).toHaveLength(1);
    const inner = hs.api.request;
    hs.api.request = async (m: string, p: string, b: any) => {
      if (p.endsWith("/accept")) return {};
      if (p.endsWith("/give")) return void (hs.s.given = b.payload);
      return inner(m, p, b);
    };
    await h.trustedAccept({ id: "real", grantor_id: ALICE } as any);

    // The device that asks: a new one, which never had the vault.
    const d = new VaultClient(o.api, new MemoryStore());
    d.strongEnough = async () => true;
    const req: any = { id: "99999999-0000-4000-8000-000000000001", helper: "sam", helper_id: HELPER, device_name: "New phone", state: "waiting", asked_at: "", opens_at: "", expires_at: "" };
    const at = (askedAgo: number, wait = 3 * DAY) => {
      req.asked_at = new Date(Date.now() - askedAgo).toISOString();
      req.opens_at = new Date(Date.now() - askedAgo + wait).toISOString();
      req.expires_at = new Date(Date.now() - askedAgo + wait + 7 * DAY).toISOString();
    };
    at(3 * DAY + 1000);
    const real = o.api.request;
    o.api.request = async (m: string, p: string, b: any) => {
      if (m === "POST" && p === "/backin") { req.device_pub = b.device_pub; return { ...req, poll_secret: "ps" }; }
      if (p.endsWith("/poll")) return { ...req, account_id: o.s.account.account_id, payload: hs.s.given ?? null, keyset_box: hs.s.given ? (o.s.box ?? o.s.wrapped[0].keyset_box) : null, state: hs.s.given ? "given" : "waiting" };
      if (p.endsWith("/finish")) {
        o.s.finished = b;
        const said = signingInput("backin_finish", [o.s.account.account_id, req.id, `argon2id:${b.new_kdf.m}:${b.new_kdf.t}:${b.new_kdf.p}`, fromB64u(b.new_salt), fromB64u(b.new_auth_key), fromB64u(b.new_wrapped_keyset)]);
        if (!ed25519Verify(fromB64u(b.signature), said, fromB64u(o.s.account.ed25519_pub))) throw new ApiError(403, "not signed");
        Object.assign(o.s.account, { kdf: b.new_kdf, salt: b.new_salt, wrapped_keyset: b.new_wrapped_keyset });
        return undefined;
      }
      if (p.endsWith("/stop")) return undefined;
      return real(m, p, b);
    };
    await d.askBackin({ id: "real" }, "New phone");
    const show = (over: any = {}) => { hs.s.asked = [{ ...req, owner_id: ALICE, owner: "alice", account_id: o.s.account.account_id, share: o.s.wrapped[0].share, signature: o.s.wrapped[0].signature, ...over }]; };
    show();
    return { ...o, hs: hs.s, h, d, req, at, show };
  }

  it("the whole way: the owner is in with a new password, and the trusted person saw nothing", async () => {
    const { s, hs, h, d, api } = await two();
    const [row] = await h.helpAsked();
    const mine = (await d.pollBackin())!;
    expect(mine.words).toEqual(row.words);
    expect(mine.ready).toBe(false);
    await h.giveHelp(row.id, row.words);
    expect((await d.pollBackin())!.ready).toBe(true);
    await expect(d.finishBackin("aaaaaaa")).rejects.toBeInstanceOf(WeakPasswordError);
    const key = await d.finishBackin("a brand new vault password");
    expect(d.allItems().map((i) => i.body.password)).toEqual(["kept-secret"]);
    // What passed through the server on the way opens nothing without the new phone's own key.
    expect(JSON.stringify(s.finished) + hs.given).not.toContain(b64u(key));
    // And the old password and key are no good any more, the new ones are.
    const e = new VaultClient(api, new MemoryStore());
    await expect(e.unlock(MASTER, key)).rejects.toBeInstanceOf(WrongPasswordError);
    await e.unlock("a brand new vault password", key);
    expect(e.unlocked).toBe(true);
    expect(h.allItems()).toEqual([]);
  });

  it("a server that says the wait is over doesn't shorten it", async () => {
    const { hs, h, at, show } = await two();
    // Asked an hour ago, and it says that's enough.
    at(3600_000, 0);
    show();
    let [row] = await h.helpAsked();
    expect(row.over).toBe(false);
    await expect(h.giveHelp(row.id, row.words)).rejects.toThrow(/isn't over/);
    // Asked three days ago, it says, but this device hears of it only now. It can't be told from
    // a phone that was off, so it isn't refused. The person's told, and asked to call.
    at(3 * DAY + 1000);
    show();
    await h.store.deleteMeta("backin_seen");
    [row] = await h.helpAsked();
    expect(row.over).toBe(true);
    expect(row.heardLate).toBe(true);
    // Heard of in time, there's nothing to warn about.
    await h.store.setMeta("backin_seen", { [row.id]: new Date(Date.now() - 3 * DAY).toISOString() });
    expect((await h.helpAsked())[0].heardLate).toBe(false);
    // A date that isn't one opens nothing.
    show({ asked_at: "soon", opens_at: "now" });
    expect((await h.helpAsked())[0].over).toBe(false);
    expect(hs.given).toBeUndefined();
  });

  it("a swapped device key shows in the words", async () => {
    const { h, d, show } = await two();
    const evil = randomBytes(32);
    show({ device_pub: b64u(x25519Public(evil)) });
    const [row] = await h.helpAsked();
    expect(row.words).not.toEqual((await d.pollBackin())!.words);
    // Swapped after they were compared.
    show();
    const [good] = await h.helpAsked();
    show({ device_pub: b64u(x25519Public(evil)) });
    await expect(h.giveHelp(good.id, good.words)).rejects.toThrow(/changed/);
  });

  it("a share nobody signed isn't passed on, nor one for somebody who was never agreed to", async () => {
    const { s, hs, h, show } = await two();
    const me = (await h.store.getAccount())!;
    const own = await sealTo(fromB64u(me.x25519Pub), randomBytes(32), aad(s.account.account_id, "", `backin_share:${HELPER}`));
    const forger = persona("alice");
    show({ share: b64u(own), signature: b64u(ed25519Sign(forger.e, signingInput("backin_share", [s.account.account_id, ALICE, HELPER, own]))) });
    // The server swaps alice's keys as well: what counts is what was remembered at the yes.
    hs.userKeys.set(ALICE, forger.keys);
    let [row] = await h.helpAsked();
    await expect(h.giveHelp(row.id, row.words)).rejects.toThrow(/isn't signed/);
    show({ owner_id: "12121212-1212-4212-8212-121212121212" });
    [row] = await h.helpAsked();
    expect(row.known).toBe(false);
    await expect(h.giveHelp(row.id, row.words)).rejects.toThrow(/haven't agreed/);
    expect(hs.given).toBeUndefined();
  });

  it("a box with other keys in it isn't taken for the vault", async () => {
    const { s, hs, h, d, req } = await two();
    const [row] = await h.helpAsked();
    // The server makes a vault of its own and an answer that goes with it.
    const fake = newKeyset();
    const r = randomBytes(32);
    const kit = await makeKit({ userId: ALICE, accountId: s.account.account_id, keyset: fake }, { userId: HELPER, x25519: x25519Public(randomBytes(32)) }, r);
    s.box = b64u(kit.keyset_box);
    await h.giveHelp(row.id, row.words);
    await expect(d.finishBackin("a brand new vault password")).rejects.toThrow();
    // On a device that knew this vault, not even with the answer made to match.
    const pub = publicKeysOf(fake);
    hs.given = b64u(await sealAnswer(fromB64u(req.device_pub), req.id, r, { x25519: b64u(pub.x25519), ed25519: b64u(pub.ed25519) }));
    const own = await fresh();
    await d.store.putAccount({ ...(await own.store.getAccount())!, accountId: s.account.account_id });
    await expect(d.finishBackin("a brand new vault password")).rejects.toThrow(/aren't the keys this device knows/);
    expect(s.finished).toBeUndefined();
  });
});

describe("sharing one login", () => {
  const SAM = "22222222-2222-4222-8222-222222222222";
  const ROBIN = "33333333-3333-4333-8333-333333333333";
  const MALLORY = "55555555-5555-4555-8555-555555555555";

  async function ready() {
    const f = await fresh();
    const people: Record<string, ReturnType<typeof persona>> = { [SAM]: persona("sam"), [ROBIN]: persona("robin"), [MALLORY]: persona("mallory") };
    for (const [id, p] of Object.entries(people)) f.s.userKeys.set(id, p.keys);
    (f.api as any).deleteVault = async (id: string) => void f.s.vaults.delete(id);
    const home = await f.c.personalVaultId();
    const item = await f.c.saveNew(home, newBody("login", "Cinema", { password: "popcorn-secret", folderId: "some-folder", attachments: [{ id: "a1", name: "x", size: 1, key: "k", chunks: 1 }] }));
    await f.c.sync();
    return { ...f, people, home, item };
  }

  it("goes to exactly the people picked, and is one login afterwards", async () => {
    const { s, c, people, home, item } = await ready();
    const shared = await c.shareItem(item.id, [SAM]);
    expect(shared.id).not.toBe(item.id);
    expect(shared.vaultId).not.toBe(home);
    expect(c.directPeople(shared.vaultId)).toEqual([SAM]);
    expect(c.isDirect(shared.vaultId)).toBe(true);
    expect(c.allItems().map((i) => [i.body.title, i.vaultId])).toEqual([["Cinema", shared.vaultId]]);
    expect(shared.body.folderId).toBeUndefined();
    // The file's pieces stay as they were, and say where that was.
    expect(shared.body.attachments![0].sealedIn).toEqual({ vault: home, item: item.id });
    // Sam can open it, and nobody else got a key.
    const members = s.members.get(shared.vaultId);
    expect(members.map((m: any) => m.user_id).sort()).toEqual([ALICE, SAM].sort());
    const K = await vaultKeyVia(people[SAM], shared.vaultId, SAM, members.find((m: any) => m.user_id === SAM).grant.wrapped_key);
    const body = await decryptItem<any>(await aesKey(K), shared.vaultId, shared.id, fromB64u(s.items.get(shared.id).blob));
    expect(body.password).toBe("popcorn-secret");
    expect(s.items.get(item.id).blob).toBeNull();
  });

  it("the same people share one vault, other people another, and off is back home", async () => {
    const { s, c, home, item } = await ready();
    const one = await c.shareItem(item.id, [SAM]);
    const second = await c.saveNew(home, newBody("login", "Library", { password: "x" }));
    const two = await c.shareItem(second.id, [SAM]);
    expect(two.vaultId).toBe(one.vaultId);
    const wider = await c.shareItem(one.id, [SAM, ROBIN]);
    expect(wider.vaultId).not.toBe(one.vaultId);
    // Sam off again: a vault they never had the key of.
    const less = await c.shareItem(wider.id, [ROBIN]);
    expect([one.vaultId, wider.vaultId, home]).not.toContain(less.vaultId);
    expect(s.members.get(less.vaultId).map((m: any) => m.user_id)).not.toContain(SAM);
    const back = await c.shareItem(less.id, []);
    expect(back.vaultId).toBe(home);
    expect(back.body.password).toBe("popcorn-secret");
  });

  it("a vault with somebody added to it, or somebody hidden, isn't used again", async () => {
    const { s, c, people, home, item } = await ready();
    const one = await c.shareItem(item.id, [SAM]);
    // The server slips somebody in.
    s.members.get(one.vaultId).push({ user_id: MALLORY, ...people[MALLORY].keys, accepted: true, role: "edit" });
    const next = await c.saveNew(home, newBody("login", "Bank", { password: "x" }));
    const moved = await c.shareItem(next.id, [SAM]);
    expect(moved.vaultId).not.toBe(one.vaultId);
    // Nor when Sam's keys there aren't the ones known here.
    s.members.get(moved.vaultId).find((m: any) => m.user_id === SAM).x25519_pub = people[MALLORY].keys.x25519_pub;
    const third = await c.saveNew(home, newBody("login", "Gym", { password: "x" }));
    expect((await c.shareItem(third.id, [SAM])).vaultId).not.toBe(moved.vaultId);
    // And nobody can be added to one by hand.
    await expect(c.addMember(one.vaultId, ROBIN, "edit")).rejects.toThrow(/Share the login itself/);
  });

  it("stops before anything is made when somebody's keys changed", async () => {
    const { s, c, item } = await ready();
    await c.markVerified(SAM);
    s.userKeys.set(SAM, persona("sam").keys);
    const before = s.vaults.size;
    await expect(c.shareItem(item.id, [SAM])).rejects.toBeInstanceOf(KeyChangedError);
    expect(s.vaults.size).toBe(before);
    expect(c.get(item.id)?.body.title).toBe("Cinema");
  });

  it("who a vault is for is known on the other devices, and an older app doesn't lose it", async () => {
    const { api, c, secretKey, home, item } = await ready();
    const one = await c.shareItem(item.id, [SAM]);
    const d = new VaultClient(api, new MemoryStore()) as any;
    await d.unlock(MASTER, secretKey);
    expect(d.directPeople(one.vaultId)).toEqual([SAM]);
    const t = d.trustItem();
    const { direct: _gone, ...state } = t.body.trustState;
    await d.update(t.id, { ...t.body, trustState: state });
    await d.sync();
    await c.sync();
    const e = new VaultClient(api, new MemoryStore());
    await e.unlock(MASTER, secretKey);
    expect(e.directPeople(one.vaultId)).toEqual([SAM]);
    void home;
  });
});

describe("what a device notes for itself", () => {
  it("opens only with the vault, and says nothing to who reads the disk", async () => {
    const { c, store } = await fresh();
    await c.putNote("uses", { "shop.example": 12 });
    expect(JSON.stringify(await store.getMeta("note:uses"))).not.toContain("shop");
    expect(await c.getNote("uses")).toEqual({ "shop.example": 12 });
    // Bound to its name.
    await store.setMeta("note:checkup", await store.getMeta("note:uses"));
    expect(await c.getNote("checkup")).toBeNull();
    await c.lock();
    await expect(c.getNote("uses")).resolves.toBeNull();
  });
});

describe("a change made while the vault is syncing", () => {
  /** Runs `then` while the server is still busy with the first call of `name`. */
  function during(api: any, name: string, then: () => Promise<unknown>) {
    const real = api[name];
    api[name] = async (...a: unknown[]) => {
      api[name] = real;
      const out = await real(...a);
      await then();
      return out;
    };
  }
  const known = async (c: VaultClient, id: string) => {
    await c.sync();
    await c.sync();
    return c.get(id)!.body;
  };

  it("isn't written over by what the server says about the one before", async () => {
    const { api, s, c, secretKey } = await fresh();
    const item = await c.saveNew(await c.personalVaultId(), newBody("login", "Shop", { password: "first" }));
    await c.sync();
    await c.update(item.id, { ...c.get(item.id)!.body, password: "second" });
    during(api, "writeItems", () => c.update(item.id, { ...c.get(item.id)!.body, password: "third" }));
    await c.sync();
    expect((await known(c, item.id)).password).toBe("third");
    // And it got there: another device has it.
    const d = new VaultClient(api, new MemoryStore());
    await d.unlock(MASTER, secretKey);
    await d.sync();
    expect(d.get(item.id)!.body.password).toBe("third");
    void s;
  });

  it("isn't undone by a second sync beside the first", async () => {
    const { api, c } = await fresh();
    const item = await c.saveNew(await c.personalVaultId(), newBody("login", "Shop"));
    await c.sync();
    await c.trashItem(item.id);
    await c.sync();
    await c.restoreItem(item.id);
    // The server is slow, and it's thrown away again and synced again before the first is back.
    let again: Promise<unknown> | undefined;
    during(api, "writeItems", async () => {
      await c.trashItem(item.id);
      again = c.sync();
    });
    await c.sync();
    await again;
    await c.sync();
    expect(c.get(item.id)!.deleted).toBe(true);
  });

  it("isn't written over by a change from another device", async () => {
    const { api, c, secretKey } = await fresh();
    const item = await c.saveNew(await c.personalVaultId(), newBody("login", "Shop", { username: "ana" }));
    await c.sync();
    const d = new VaultClient(api, new MemoryStore());
    await d.unlock(MASTER, secretKey);
    await d.sync();
    await d.update(item.id, { ...d.get(item.id)!.body, notes: "from the laptop" });
    await d.sync();
    during(api, "changes", () => c.update(item.id, { ...c.get(item.id)!.body, username: "ana.b" }));
    await c.sync();
    expect(await known(c, item.id)).toMatchObject({ username: "ana.b", notes: "from the laptop" });
  });

  it("isn't lost while two versions are put together, and a deletion made then holds", async () => {
    const { api, c, secretKey } = await fresh();
    const vault = await c.personalVaultId();
    const item = await c.saveNew(vault, newBody("login", "Shop", { username: "ana" }));
    const gone = await c.saveNew(vault, newBody("login", "Old"));
    await c.sync();
    const d = new VaultClient(api, new MemoryStore());
    await d.unlock(MASTER, secretKey);
    await d.sync();
    await d.update(item.id, { ...d.get(item.id)!.body, notes: "from the laptop" });
    await d.sync();
    await c.update(item.id, { ...c.get(item.id)!.body, username: "ana.b" });
    await c.update(gone.id, { ...c.get(gone.id)!.body, notes: "one more thing" });
    during(api, "writeItems", async () => {
      await c.update(item.id, { ...c.get(item.id)!.body, password: "typed just now" });
      await c.trashItem(gone.id);
    });
    await c.sync();
    expect(await known(c, item.id)).toMatchObject({ username: "ana.b", notes: "from the laptop", password: "typed just now" });
    expect(c.get(gone.id)!.deleted).toBe(true);
  });
});
