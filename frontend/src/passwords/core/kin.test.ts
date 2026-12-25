import { describe, expect, it } from "vitest";

import { VaultApi } from "./api";
import { packKin, takeKin } from "./kin";
import { MemoryStore } from "./store";
import { VaultClient } from "./vault";

const copy = () => {
  const store = new MemoryStore();
  return { store, client: new VaultClient(new VaultApi("", () => null), store) };
};
const connected = async (user = "u1", token = "t1") => {
  const c = copy();
  for (const [k, v] of Object.entries({ server_url: "https://home.example", device_token: token, device_id: "d1", user_id: user, own_vaults: ["v1"], trust_accepted: ["v2"], passkey_pin_tries: 3, bookmark_base: { a: 1 }, kept_unlock: "secret" })) await c.store.setMeta(k, v);
  await c.client.saveSecretKey(new Uint8Array(16).fill(7));
  return c;
};

describe("the vault in another profile", () => {
  it("has nothing to give before it is connected", async () => {
    const { client, store } = copy();
    expect(await packKin(client, store)).toBeNull();
  });

  it("becomes the same device, with what this device knows for itself", async () => {
    const a = await connected();
    const b = copy();
    const kin = (await packKin(a.client, a.store))!;
    expect(JSON.parse(JSON.stringify(kin))).toEqual(kin);
    expect(await takeKin(b.client, b.store, kin)).toBe(true);
    expect(await b.client.loadSecretKey()).toEqual(new Uint8Array(16).fill(7));
    expect(await b.store.getMeta("device_token")).toBe("t1");
    expect(await b.store.getMeta("own_vaults")).toEqual(["v1"]);
    expect(await b.store.getMeta("passkey_pin_tries")).toBe(3);
    // Its bookmarks are its own, and the kept unlock stays in the first one alone.
    expect(await b.store.getMeta("bookmark_base")).toBeUndefined();
    expect(await b.store.getMeta("kept_unlock")).toBeUndefined();
    expect(await takeKin(b.client, b.store, kin)).toBe(false);
  });

  it("keeps the same person's unsynced things, and drops another's", async () => {
    const kin = (await packKin(...(Object.values(await connected("u1", "t2")).reverse() as [VaultClient, MemoryStore])))!;
    const item = { id: "i", vaultId: "v1", revision: 0, blob: "x", deleted: false, purged: false, updatedAt: "", dirty: true, baseBlob: null };
    const same = await connected("u1", "t1");
    await same.store.putItems([item]);
    await takeKin(same.client, same.store, kin);
    expect(await same.store.getItem("i")).toBeDefined();
    expect(await same.store.getMeta("device_token")).toBe("t2");
    const other = await connected("u2", "t9");
    await other.store.putItems([item]);
    await takeKin(other.client, other.store, kin);
    expect(await other.store.getItem("i")).toBeUndefined();
    expect(await other.store.getMeta("user_id")).toBe("u1");
    expect(await other.store.getMeta("bookmark_base")).toBeUndefined();
  });
});
