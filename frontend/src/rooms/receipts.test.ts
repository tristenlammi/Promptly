import { describe, expect, it } from "vitest";

import { isMuted, muteChoices, receiptMarks, seenWords } from "./receipts";

const me = "me";
const msg = (seq: number, author: string, kind = "user") => ({ id: `m${seq}`, seq, author_id: author, kind });

describe("receiptMarks", () => {
  it("says Sent, then Delivered, then Seen under your latest message", () => {
    const ms = [msg(1, "bob"), msg(2, me), msg(3, me)];
    expect(receiptMarks(ms, { bob: { read: 1, delivered: 1 } }, me)).toEqual({ m3: { seenBy: [], state: "sent" } });
    expect(receiptMarks(ms, { bob: { read: 1, delivered: 3 } }, me)).toEqual({ m3: { seenBy: [], state: "delivered" } });
    expect(receiptMarks(ms, { bob: { read: 3, delivered: 3 } }, me)).toEqual({ m3: { seenBy: ["bob"], all: true } });
  });

  it("puts each person's picture under the last of your messages they've read", () => {
    const ms = [msg(1, me), msg(2, me), msg(3, me)];
    const got = receiptMarks(ms, { bob: { read: 2, delivered: 3 }, cat: { read: 3, delivered: 3 } }, me);
    expect(got).toEqual({ m2: { seenBy: ["bob"] }, m3: { seenBy: ["cat"] } });
  });

  it("shows the word on the latest while someone is still behind", () => {
    const ms = [msg(1, me), msg(2, me)];
    const got = receiptMarks(ms, { bob: { read: 1, delivered: 2 } }, me);
    expect(got).toEqual({ m1: { seenBy: ["bob"] }, m2: { seenBy: [], state: "delivered" } });
  });

  it("still says it when something was said after it, by them or anybody else", () => {
    const seen = (after: ReturnType<typeof msg>[], read: number) => receiptMarks([msg(1, me), ...after], { bob: { read, delivered: read } }, me);
    expect(seen([msg(2, "bob")], 2)).toEqual({ m1: { seenBy: ["bob"], all: true } });
    expect(seen([msg(2, "", "promptly"), msg(3, "", "system")], 3)).toEqual({ m1: { seenBy: ["bob"], all: true } });
    // In a group: Cat answered and Bob has read it all.
    const ms = [msg(1, me), msg(2, "cat")];
    expect(receiptMarks(ms, { bob: { read: 2, delivered: 2 }, cat: { read: 2, delivered: 2 } }, me)).toEqual({ m1: { seenBy: ["bob", "cat"], all: true } });
    // Bob hasn't: only Cat is there.
    expect(receiptMarks(ms, { bob: { read: 0, delivered: 2 }, cat: { read: 2, delivered: 2 } }, me)).toEqual({ m1: { seenBy: ["cat"] } });
    // Their own message isn't one of yours: nothing under it.
    expect(receiptMarks([msg(1, "bob")], { bob: { read: 1, delivered: 1 } }, me)).toEqual({});
  });

  it("leaves out what you deleted", () => {
    const ms = [msg(1, me), { ...msg(2, me), deleted: true }];
    expect(receiptMarks(ms, { bob: { read: 2, delivered: 2 } }, me)).toEqual({ m1: { seenBy: ["bob"], all: true } });
  });

  it("says when that's everybody, and how many when there are more than fit", () => {
    const nine = Array.from({ length: 9 }, (_, i) => `u${i}`);
    expect(seenWords({ seenBy: ["bob"], all: true }, false)).toBe("Seen");
    expect(seenWords({ seenBy: ["bob"], all: true }, true)).toBe("Seen");
    expect(seenWords({ seenBy: ["bob", "cat"] }, true)).toBe("Seen");
    expect(seenWords({ seenBy: ["bob", "cat"], all: true }, true)).toBe("Seen by everyone");
    expect(seenWords({ seenBy: nine }, true)).toBe("Seen by 9");
  });

  it("ignores system lines and rooms without receipts", () => {
    const ms = [msg(1, me), msg(2, me, "system")];
    expect(receiptMarks(ms, { bob: { read: 0, delivered: 0 } }, me)).toEqual({ m1: { seenBy: [], state: "sent" } });
    expect(receiptMarks(ms, undefined, me)).toEqual({});
    expect(receiptMarks([], { bob: { read: 0, delivered: 0 } }, me)).toEqual({});
  });
});

describe("muting for a while", () => {
  it("is over once the time has passed", () => {
    const now = Date.parse("2026-11-15T10:00:00Z");
    expect(isMuted("2026-11-15T11:00:00Z", now)).toBe(true);
    expect(isMuted("2026-11-15T09:59:00Z", now)).toBe(false);
    expect(isMuted(null, now)).toBe(false);
    expect(isMuted("nonsense", now)).toBe(false);
  });

  it("offers an hour, eight hours and tomorrow morning", () => {
    const now = new Date(2026, 10, 15, 22, 30);
    const [h1, h8, tom] = muteChoices(now);
    expect(new Date(h1.until).getTime() - now.getTime()).toBe(3600_000);
    expect(new Date(h8.until).getTime() - now.getTime()).toBe(8 * 3600_000);
    const t = new Date(tom.until);
    expect([t.getDate(), t.getHours(), t.getMinutes()]).toEqual([16, 8, 0]);
  });
});
