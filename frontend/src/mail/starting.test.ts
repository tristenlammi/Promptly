import { describe, expect, it } from "vitest";

import type { ServerDraft } from "./api";
import { pastHello, subjectOf } from "./api";
import { boxName } from "./places";
import { addresses, answersOf, asParagraphs, fromServer, nudge } from "./starting";

const draft = { id: "d", account_id: "a", reply_to: "m", forward_of: null, to: "kate@example.org", cc: "", bcc: "", subject: "Re: Hi", html: "<p>Hi</p>", thread_key: "t", from_alias: "" } as unknown as ServerDraft;

describe("beginning an email", () => {
  it("never takes words for markup", () => {
    expect(asParagraphs("Yes & <b>no</b>\nmaybe\n\nMe")).toBe("<p>Yes &amp; &lt;b&gt;no&lt;/b&gt;<br>maybe</p><p>Me</p>");
  });
  it("goes on with the answer there already is", () => {
    expect(answersOf({ account_id: "a", to: "", subject: "", reply_to: "m" })).toBe("m");
    expect(answersOf(fromServer(draft))).toBe("m");
    expect(answersOf({ account_id: "a", to: "", subject: "" })).toBeNull();
    expect(fromServer(draft)).toMatchObject({ to: "kate@example.org", reply_to: "m", forward_of: undefined });
  });
  it("asks again by first name, and without one for an address", () => {
    expect(nudge("Leo Marsh")).toContain("Hi Leo,");
    expect(nudge("leo@example.org")).toContain("<p>Hi,</p>");
  });
  it("reads addresses however they're written after each other", () => {
    expect(addresses("a@x.org, b@x.org;c@x.org  d@x.org,")).toEqual(["a@x.org", "b@x.org", "c@x.org", "d@x.org"]);
  });
});

describe("in the list", () => {
  it("says what it's about, not that it's an answer", () => {
    expect(["Re: Solar quotes", "RE: Fwd: Lunch", "Repairs", "Re:", ""].map(subjectOf)).toEqual(["Solar quotes", "Lunch", "Repairs", "Re:", "No subject"]);
  });
  it("starts past the greeting", () => {
    expect(pastHello("Hi Claire, good news, Max has a place")).toBe("Good news, Max has a place");
    expect(pastHello("Hello, We have just moved")).toBe("We have just moved");
    expect(pastHello("Hi there")).toBe("Hi there");
    expect(pastHello("History is fun, they say")).toBe("History is fun, they say");
  });
});

describe("a mailbox's short name", () => {
  const box = (id: string, email: string) => ({ id, email });
  it("is where it lives, and who when two live in one place", () => {
    const [home, work, two] = [box("1", "kate@gmail.com"), box("2", "hello@leegardens.example"), box("3", "kate.lee@gmail.com")];
    expect(boxName(home, [home, work])).toBe("Gmail");
    expect(boxName(work, [home, work])).toBe("Leegardens");
    expect([boxName(home, [home, two]), boxName(two, [home, two])]).toEqual(["kate", "kate.lee"]);
  });
});
