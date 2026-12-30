import { describe, expect, it, vi } from "vitest";

import type { Reach } from "@/api/roomApps";

import { callItems } from "./CallThem";

const r = (more: Partial<Reach> = {}): Reach => ({ name: "Sam", phones: [], country: "AU", account: null, maybe: null, ...more });
const does = { voice: true, touch: true, thatsThem: vi.fn(), copy: vi.fn(), dial: vi.fn(), promptly: vi.fn() };
const words = (x: Reach | undefined, o = {}) => callItems(x, { ...does, ...o }).map((i) => (i && "label" in i ? i.label : "-"));

describe("calling somebody from another app", () => {
  it("says which way each call goes", () => {
    const both = r({ phones: [{ label: "Mobile", value: "0491 570 156" }], account: "u1" });
    expect(words(both)).toEqual(["Call mobile", "Call on Promptly", "Video call on Promptly"]);
    expect(words(both, { voice: false })).toEqual(["Call mobile"]);
    expect(words(both, { touch: false })).toEqual(["Call mobile", "Call on Promptly", "Video call on Promptly", "-", "Copy the number"]);
  });
  it("only asks when all it has is the name", () => {
    expect(words(r({ maybe: { id: "c1", name: "Sam Hill" } }))).toEqual(["Sam Hill is in your contacts", "Yes, it's the same person"]);
  });
  it("isn't there without a way", () => {
    expect(words(undefined)).toEqual([]);
    expect(words(r())).toEqual([]);
  });
});
