import { describe, expect, it } from "vitest";

import { whereIs } from "./routes";

const short = (r: string) => {
  const w = whereIs(r);
  return [w.place, w.page, w.item ?? w.arg].filter(Boolean).join(":");
};

describe("addresses", () => {
  it("still lead somewhere, every one there ever was", () => {
    expect(["all", "", "favorites", "logins"].map((r) => whereIs(r).filter)).toEqual(Array(4).fill({ chip: "all" }));
    expect(whereIs("codes").filter).toEqual({ chip: "codes" });
    expect(whereIs("cards").filter).toEqual({ chip: "cards" });
    expect(whereIs("identities").filter).toEqual({ chip: "cards" });
    expect(whereIs("notes").filter).toEqual({ chip: "other" });
    expect(whereIs("archive").filter).toEqual({ chip: "all", archived: true });
    expect(whereIs("tag/50%").filter).toEqual({ chip: "all", tag: "50%" });
    expect(whereIs("tag/a%20b").filter).toEqual({ chip: "all", tag: "a b" });
    expect(["security", "duplicates", "stray", "shared", "devices", "settings", "generator", "browser-sync", "trash", "transfer"].map(short)).toEqual([
      "check", "check:duplicates", "check:stray", "family", "settings:devices", "settings", "settings:generator", "settings:browser-sync", "settings:trash", "settings:transfer",
    ]);
  });

  it("lead to the new ones the server's messages use", () => {
    expect(short("family")).toBe("family");
    expect(short("settings/backin")).toBe("settings:backin");
    expect(short("item/abc")).toBe("vault:abc");
    expect(short("family/vault/v1")).toBe("family:vault:v1");
    expect(short("nonsense")).toBe("vault");
  });
});
