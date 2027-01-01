// Runs in one of the extension's own pages: what its set-up screen does, without the clicks.
import { VaultApi } from "../../frontend/src/passwords/core/api";
import { b64u, fromB64u } from "../../frontend/src/passwords/core/bytes";
import { IdbStore } from "../../frontend/src/passwords/core/store";
import { VaultClient } from "../../frontend/src/passwords/core/vault";

const ext = (globalThis as any).browser ?? (globalThis as any).chrome;
const ask = async (m: object) => {
  const r = await ext.runtime.sendMessage(m);
  if (!r?.ok) throw new Error("background: " + (r?.error ?? "no answer"));
  return r.r;
};
(globalThis as any).ask = ask;
(globalThis as any).connect = async (c: { serverUrl: string; token: string; userId: string; secretKey: string; master: string }) => {
  const t0 = performance.now();
  const store = new IdbStore("promptly-vault");
  const client = new VaultClient(new VaultApi(c.serverUrl, () => c.token), store, "chromium");
  const r = await client.unlock(c.master, fromB64u(c.secretKey), { keepSecret: true });
  const opened = Math.round(performance.now() - t0);
  await ask({ t: "connected", serverUrl: c.serverUrl, token: c.token, deviceId: "trial", userId: c.userId });
  const s = await ask({ t: "unlockWithSecret", secret: b64u(r.secret!) });
  return { opened, offline: r.offline, background: s, state: await ask({ t: "state" }) };
};
