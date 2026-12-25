// @vitest-environment node
// Which vaults a profile of the desktop app's browser offers, and where it saves (D162, D163).
import { afterEach, describe, expect, it, vi } from "vitest";

vi.stubGlobal("chrome", { runtime: { getURL: (p: string) => p } });
// Loaded by a path the main app's type check doesn't follow (see extclipboard.test.ts).
const KIN = "../../../passwords/extension/src/kin";
const { marksIn, offered, saveTo, setScope, validScope } = (await import(/* @vite-ignore */ KIN)) as {
  marksIn: (client: never) => Promise<string>;
  offered: (items: never[]) => unknown[];
  saveTo: (client: never) => Promise<string>;
  setScope: (store: never, to: unknown) => Promise<void>;
  validScope: (s: unknown) => unknown;
};

const store = { setMeta: async () => undefined } as never;
const item = (vaultId: string) => ({ id: vaultId + "1", vaultId }) as never;
const client = (role = "manage", hidden = false, mine = true) =>
  ({ personalVaultId: () => "own", onlyMine: async () => mine, vaults: async () => [{ id: "own", role: "manage", hidden: false }, { id: "work", role, hidden }] }) as never;

afterEach(() => setScope(store, null));

describe("a profile's vaults", () => {
  it("are all of them, and the person's own, until something is chosen", async () => {
    for (const nothing of [null, undefined, {}, "x", { offers: "all", saves: 3 }]) {
      expect(validScope(nothing)).toEqual({ offers: null, saves: null, many: false, first: true });
    }
    expect(offered([item("own"), item("work")])).toHaveLength(2);
    expect(await saveTo(client())).toBe("own");
  });

  it("offers only the chosen ones, and none when none is chosen", async () => {
    await setScope(store, { offers: ["work", 7], many: true });
    expect(offered([item("own"), item("work")])).toEqual([item("work")]);
    await setScope(store, { offers: [], many: true });
    expect(offered([item("own")])).toEqual([]);
  });

  it("saves in the chosen one only while it can be written to and is there", async () => {
    await setScope(store, { saves: "work", many: true });
    expect(await saveTo(client())).toBe("work");
    expect(await saveTo(client("view"))).toBe("own");
    expect(await saveTo(client("manage", true))).toBe("own");
    await setScope(store, { saves: "gone", many: true });
    expect(await saveTo(client())).toBe("own");
  });

  it("keeps bookmarks out of a vault that others have too", async () => {
    await setScope(store, { saves: "work", many: true });
    expect(await marksIn(client())).toBe("work");
    expect(await marksIn(client("edit", false, false))).toBe("own");
  });
});
