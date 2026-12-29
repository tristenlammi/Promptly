// The rule for a new vault password, as the apps set it. A client without it takes none.
import { strengthOf } from "../strength";
import type { VaultClient } from "../vault";

export function withRule(c: VaultClient): VaultClient {
  c.strongEnough = async (pw) => (await strengthOf(pw)).score >= 3;
  return c;
}
