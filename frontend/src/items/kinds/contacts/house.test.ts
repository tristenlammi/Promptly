import { describe, expect, it } from "vitest";

import { cardAfter, fromCard, houseContactId, joinHouse, overlay, sharedOf, type HouseCard } from "./house";
import { blankContact } from "./model";
import type { Contact } from "./types";

const phone = (value: string) => ({ label: "", value });
const card = (over: Partial<Contact>, more: Partial<HouseCard> = {}): HouseCard => ({
  id: "11111111-2222-3333-4444-555555555555",
  rev: 1,
  card: sharedOf(blankContact(over)),
  former: [],
  gone_at: null,
  ...more,
});

describe("House over your own contacts", () => {
  it("shows the shared number, keeps your own name for them and your own extra number", () => {
    const mine = blankContact({ id: "tom", first: "Tommy", house_id: "x", phones: [phone("0400 111 222")], remember: [{ id: "r1", text: "Fixed the hot water", done: false, added: null }] });
    const out = overlay(mine, card({ first: "Tom", last: "Okafor", company: "Okafor Plumbing", phones: [phone("0422 555 310")] }));
    expect(out).toMatchObject({ first: "Tommy", last: "", company: "Okafor Plumbing" });
    expect(out.phones.map((p) => p.value)).toEqual(["0422 555 310", "0400 111 222"]);
    expect(out.remember).toEqual(mine.remember);
  });

  it("does not bring back a number someone at home took away", () => {
    const mine = blankContact({ first: "Tom", phones: [phone("0400 111 222")] });
    const h = card({ first: "Tom", phones: [phone("0422 555 310")] }, { former: ["400111222", "0400 111 222", "+61400111222"] });
    expect(overlay(mine, h).phones.map((p) => p.value)).toEqual(["0422 555 310"]);
  });

  it("never links an account you said is somebody else", () => {
    const mine = blankContact({ first: "Tom", not_user_ids: ["u1"] });
    expect(overlay(mine, card({ first: "Tom", promptly_user_id: "u1", promptly_username: "tom" })).promptly_user_id).toBe("");
  });

  it("adds people you have no contact for, once", () => {
    const h = card({ first: "Tom" });
    const all = joinHouse([], [h]);
    expect(all.map((c) => c.id)).toEqual([houseContactId(h.id)]);
    expect(fromCard(h).house_id).toBe(h.id);
    expect(joinHouse([blankContact({ id: "tom", first: "Tom", house_id: h.id })], [h]).map((c) => c.id)).toEqual(["tom"]);
  });

  it("puts a change on the card, but not a number that is only yours", () => {
    const h = card({ first: "Tom", phones: [phone("0422 555 310")] });
    const mine = blankContact({ first: "Tom", house_id: h.id, phones: [phone("0400 111 222")] });
    const next = { ...overlay(mine, h), phones: [phone("0422 555 999"), phone("0400 111 222")] };
    expect(cardAfter(h, mine, next, ["phones"]).phones.map((p) => p.value)).toEqual(["0422 555 999"]);
    // What wasn't changed stays as the card has it, notes never get there.
    expect(cardAfter(h, mine, { ...next, first: "Tommy", notes: "secret" }, ["phones"]).first).toBe("Tom");
    expect(JSON.stringify(cardAfter(h, mine, { ...next, notes: "secret" }, ["notes"]))).not.toContain("secret");
  });
});
