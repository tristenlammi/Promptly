import { describe, expect, it } from "vitest";

import { BUILT_IN_APPS, CORE_APPS } from "@/items/builtInApps";

import { asks, placesFor, says } from "./places";

const apps = [...CORE_APPS, ...BUILT_IN_APPS.filter((a) => a.id !== "home")];
const names = (q: string, admin = false) => placesFor(q, apps, admin).map((p) => p.name);

describe("where the box can take you", () => {
  it("puts an app you name first", () => {
    expect(names("cal")[0]).toBe("Calendar");
    expect(names("photos")[0]).toBe("Photos");
    expect(names("todo")).toEqual([]); // Tasks isn't one of these apps
  });
  it("finds settings by what people call them", () => {
    expect(names("dark")).toContain("Appearance");
    expect(names("notif")[0]).toBe("Notifications");
  });
  it("leaves out what you can't open", () => {
    expect(names("home")).not.toContain("Home");
    expect(names("admin")).not.toContain("Admin");
    expect(names("admin", true)).toContain("Admin");
  });
  it("never lists more than four", () => {
    expect(names("s").length).toBeLessThanOrEqual(4);
  });
  it("knows a question from a name", () => {
    expect(asks("what is on tomorrow")).toBe(true);
    expect(asks("dentist?")).toBe(true);
    expect(asks("dentist")).toBe(false);
    expect(says("Bay Dental invoice", "dental in")).toBe(true);
    expect(says("Accident report", "dent")).toBe(false);
  });
});
