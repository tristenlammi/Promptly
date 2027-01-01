// Makes a made-up vault on the pretend server, with the app's own code.
import { VaultApi } from "../../frontend/src/passwords/core/api";
import { b64u } from "../../frontend/src/passwords/core/bytes";
import { newBody } from "../../frontend/src/passwords/core/model";
import { MemoryStore } from "../../frontend/src/passwords/core/store";
import { VaultClient } from "../../frontend/src/passwords/core/vault";

export async function seed(url: string, token: string, master: string, site: string) {
  const c = new VaultClient(new VaultApi(url, () => token), new MemoryStore());
  c.strongEnough = async () => true;
  const { secretKey } = await c.setup(master);
  await c.saveNew(await c.personalVaultId(), newBody("login", "Acme", { username: "ana@example.com", password: "made-up-Pass-77", urls: [{ url: site }] }));
  await c.sync();
  return b64u(secretKey);
}
