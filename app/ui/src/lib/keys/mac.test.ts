import { afterEach, describe, expect, it, vi } from "vitest";

/** As on a Mac: what the keys are is settled as the modules load. */
async function onAMac() {
  vi.stubGlobal("navigator", { ...navigator, platform: "MacIntel", userAgent: "Mac" });
  vi.resetModules();
  const keys = await import(".");
  for (const load of [
    () => import("./actions"),
    () => import("@/features/composer/actions"),
    () => import("@/features/files/shortcuts"),
    () => import("@/features/sidebar/shortcuts"),
    () => import("@/features/terminal/commands"),
    () => import("@/features/approvals/actions"),
  ])
    await load();
  return keys;
}

describe("keys on a Mac", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("none of the app's own is one that the system or the menus keep", async () => {
    const { getActions, reservedNote } = await onAMac();
    const all = getActions().filter((a) => a.defaultChord);
    expect(all.length).toBeGreaterThan(25);
    expect(all.filter((a) => reservedNote(a.defaultChord)).map((a) => a.id)).toEqual([]);
    expect(new Set(all.map((a) => a.defaultChord)).size).toBe(all.length);
  });

  it("says so for one that is", async () => {
    const { reservedNote, formatChord } = await onAMac();
    expect(reservedNote("mod+shift+4")?.text).toContain("picture");
    expect(reservedNote("mod+w")?.level).toBe("system");
    expect(reservedNote("mod+k")).toBeNull();
    expect(formatChord("mod+ctrl+3")).toEqual(["⌃", "⌘", "3"]);
  });
});
