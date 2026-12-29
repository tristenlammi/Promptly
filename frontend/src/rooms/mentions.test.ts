import { describe, expect, it } from "vitest";

import type { RoomUser } from "@/api/rooms";

import { tagsFor, toSent, toShown } from "./mentions";

const person = (username: string, name?: string, short?: string): RoomUser => ({ id: username, username, name, short, avatar_url: null, color: null });

describe("names in a message", () => {
  const tags = tagsFor([person("bob.h", "Robert Hughes", "Dad"), person("judy", "Nan Judy", "Nan Judy"), person("sam")]);

  it("goes out as the sign-in name and comes back as yours", () => {
    const typed = "@Dad and @nan judy, ask @sam (or @Dad). Not dad@Dad.com";
    const sent = toSent(typed, tags);
    expect(sent).toBe("@bob.h and @judy, ask @sam (or @bob.h). Not dad@Dad.com");
    expect(toShown(sent, tags)).toBe("@Dad and @Nan Judy, ask @sam (or @Dad). Not dad@Dad.com");
  });

  it("uses the longer name when two people share the short one", () => {
    const two = tagsFor([person("a", "Ann Hughes", "Ann"), person("b", "Ann Price", "Ann"), person("c", "Ann", "Ann")]);
    expect(two.map((t) => t.shown)).toEqual(["Ann Hughes", "Ann Price", "c"]);
  });

  it("never lets a name of yours stand for somebody else's sign-in name", () => {
    const t = tagsFor([person("x1", "Milo", "Milo"), person("milo", "Uncle", "Uncle")]);
    expect(t.map((x) => x.shown)).toEqual(["x1", "Uncle"]);
    expect(toSent("@milo hi", t)).toBe("@milo hi");
    expect(tagsFor([person("p", "Everyone", "Everyone")])[0].shown).toBe("p");
  });

  it("leaves a longer word alone", () => {
    expect(toSent("@Daddy @Dad's @Dad.", tags)).toBe("@Daddy @bob.h's @bob.h.");
  });
});
