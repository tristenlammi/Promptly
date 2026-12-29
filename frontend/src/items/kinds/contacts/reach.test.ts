import { describe, expect, it } from "vitest";

import { waySentence, waysToWrite } from "./reach";

const c = {
  phones: [
    { label: "home", value: "08 5550 1907" },
    { label: "mobile", value: "0412 555 018" },
    { label: "work fax", value: "08 5550 0000" },
  ],
  emails: [{ label: "", value: "helen.marsh@example.com" }],
};

describe("one Message", () => {
  it("goes to the chat when they're on Promptly", () => {
    expect(waysToWrite(c, "u1", true)[0]).toEqual({ how: "promptly", to: "u1" });
  });

  it("else a text on a phone, an email on a computer; never a fax", () => {
    expect(waysToWrite(c, null, true).map((w) => w.to)).toEqual(["0412 555 018", "08 5550 1907", "helen.marsh@example.com"]);
    expect(waysToWrite(c, null, false)[0]).toEqual({ how: "email", to: "helen.marsh@example.com" });
  });

  it("says where it goes, and has nothing for someone without details", () => {
    expect(waySentence(waysToWrite(c, null, true)[0])).toBe("Not on Promptly, so this opens as a text to 0412\u00a0555\u00a0018.");
    expect(waysToWrite({ phones: [], emails: [] }, null, true)).toEqual([]);
  });
});
