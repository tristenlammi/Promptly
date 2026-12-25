// Profiles of the desktop app's browser each run a copy of the extension, with a store of its own.
// They are one device with one vault: a copy that has nothing yet is given what the others have,
// rather than asked to connect and unlock again (DECISIONS D160).
import { b64u, fromB64u } from "./bytes";
import type { CachedAccount, LocalStore } from "./store";
import type { VaultClient } from "./vault";

/** What makes a store this device's. It goes from one copy to the other in memory, never by disk. */
export type Kin = {
  serverUrl: string;
  token: string;
  deviceId: string;
  userId: string;
  secretKey: string;
  account: CachedAccount | null;
  /** What this device knows for itself, and takes no server's word for. */
  own: Record<string, unknown>;
};

/** Which vaults are the person's own, whose keys they have checked, and how many wrong passkey
 *  PINs there were. Without these the other copy would trust the server as a new device has to. */
const OWN = ["own_vaults", "personal_vault", "trust", "trust_accepted", "trust_contacts", "trust_generations", "trust_state", "passkey_pin_tries"];

/** Null while this copy isn't connected itself. */
export async function packKin(client: VaultClient, store: LocalStore): Promise<Kin | null> {
  const [serverUrl, token, deviceId, userId] = await Promise.all(["server_url", "device_token", "device_id", "user_id"].map((k) => store.getMeta<string>(k)));
  const secret = await client.loadSecretKey();
  if (!serverUrl || !token || !deviceId || !userId || !secret) return null;
  const own: Record<string, unknown> = {};
  for (const k of OWN) {
    const v = await store.getMeta(k);
    if (v !== undefined) own[k] = v;
  }
  const secretKey = b64u(secret);
  secret.fill(0);
  return { serverUrl, token, deviceId, userId, secretKey, account: (await store.getAccount()) ?? null, own };
}

/** Makes this store the same device's. What it has of somebody else's vault goes first; of the
 *  same person's it stays, with whatever hasn't been synced. False if there was nothing to do. */
export async function takeKin(client: VaultClient, store: LocalStore, kin: Kin): Promise<boolean> {
  const [token, userId, server] = await Promise.all(["device_token", "user_id", "server_url"].map((k) => store.getMeta<string>(k)));
  if (token === kin.token && userId === kin.userId && server === kin.serverUrl) return false;
  const same = userId === kin.userId && server === kin.serverUrl;
  if (!same) {
    await store.clear();
    for (const k of OWN) if (kin.own[k] !== undefined) await store.setMeta(k, kin.own[k]);
    if (kin.account) await store.putAccount(kin.account);
  }
  const secret = fromB64u(kin.secretKey);
  await client.saveSecretKey(secret);
  secret.fill(0);
  await store.setMeta("server_url", kin.serverUrl);
  await store.setMeta("device_id", kin.deviceId);
  await store.setMeta("user_id", kin.userId);
  // Last: with it this copy counts as connected.
  await store.setMeta("device_token", kin.token);
  return true;
}
