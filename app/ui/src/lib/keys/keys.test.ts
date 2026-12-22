import { afterEach, describe, expect, it, vi } from "vitest";
import { registerCommand } from "@/lib/commands";
import { dispatchKey, eventKey, formatChord, matchesChord, parseChord, registerActions, reservedNote, setKeybindingOverrides, chordFor } from ".";

function key(k: string, mods: Partial<Pick<KeyboardEvent, "ctrlKey" | "shiftKey" | "altKey" | "metaKey">> = {}, target?: EventTarget) {
  const e = new KeyboardEvent("keydown", { key: k, code: /^[a-z]$/.test(k) ? `Key${k.toUpperCase()}` : "", ...mods, cancelable: true });
  if (target) Object.defineProperty(e, "target", { value: target });
  return e;
}

describe("chords", () => {
  it("parses and matches", () => {
    expect(parseChord("mod+shift+k")).toMatchObject({ ctrl: true, shift: true, key: "k" });
    expect(matchesChord(key("k", { ctrlKey: true }), "mod+k")).toBe(true);
    expect(matchesChord(key("k", { ctrlKey: true, shiftKey: true }), "mod+k")).toBe(false);
    expect(matchesChord(key("Escape"), "esc")).toBe(true);
  });
  it("formats for this system", () => {
    expect(formatChord("mod+shift+k")).toEqual(["Ctrl", "Shift", "K"]);
    expect(formatChord("escape")).toEqual(["Esc"]);
  });
});

describe("registry", () => {
  afterEach(() => setKeybindingOverrides({}));

  it("runs a command bound to an action, honours overrides, and skips bare keys while typing", () => {
    registerActions([
      { id: "test.go", title: "Go", defaultChord: "mod+g" },
      { id: "test.bare", title: "Bare", defaultChord: "x" },
    ]);
    const go = vi.fn();
    const bare = vi.fn();
    const off1 = registerCommand({ id: "c.go", title: "Go", shortcut: "test.go", run: go });
    const off2 = registerCommand({ id: "c.bare", title: "Bare", shortcut: "test.bare", run: bare });

    expect(dispatchKey(key("g", { ctrlKey: true }))).toBe(true);
    expect(go).toHaveBeenCalledTimes(1);

    setKeybindingOverrides({ "test.go": "mod+h" });
    expect(chordFor("test.go")).toBe("mod+h");
    expect(dispatchKey(key("g", { ctrlKey: true }))).toBe(false);
    expect(dispatchKey(key("h", { ctrlKey: true }))).toBe(true);
    expect(go).toHaveBeenCalledTimes(2);

    const input = document.createElement("input");
    expect(dispatchKey(key("x", {}, input))).toBe(false);
    expect(dispatchKey(key("x"))).toBe(true);
    expect(bare).toHaveBeenCalledTimes(1);
    off1();
    off2();
  });
});

describe("conflicts", () => {
  afterEach(() => setKeybindingOverrides({}));

  it("in the terminal, Ctrl+letter is the shell's; marked actions and Ctrl+Shift chords reach the app", () => {
    registerActions([
      { id: "t.plain", title: "Plain", defaultChord: "mod+u" },
      { id: "t.marked", title: "Marked", defaultChord: "mod+i", inTerminal: true },
      { id: "t.shifted", title: "Shifted", defaultChord: "mod+shift+o" },
    ]);
    const ran: string[] = [];
    const offs = ["plain", "marked", "shifted"].map((n) => registerCommand({ id: `c.${n}`, title: n, shortcut: `t.${n}`, run: () => void ran.push(n) }));
    const term = document.createElement("div");
    term.className = "xterm";
    const inner = document.createElement("textarea");
    term.append(inner);
    expect(dispatchKey(key("u", { ctrlKey: true }, inner))).toBe(false);
    expect(dispatchKey(key("i", { ctrlKey: true }, inner))).toBe(true);
    expect(dispatchKey(key("o", { ctrlKey: true, shiftKey: true }, inner))).toBe(true);
    expect(ran).toEqual(["marked", "shifted"]);
    offs.forEach((off) => off());
  });

  it("AltGr typing a character in a field is never a chord", () => {
    registerActions([{ id: "t.altgr", title: "AltGr", defaultChord: "mod+alt+q" }]);
    const run = vi.fn();
    const off = registerCommand({ id: "c.altgr", title: "AltGr", shortcut: "t.altgr", run });
    const input = document.createElement("input");
    const e = key("q", { ctrlKey: true, altKey: true }, input);
    Object.defineProperty(e, "getModifierState", { value: (m: string) => m === "AltGraph" });
    expect(dispatchKey(e)).toBe(false);
    expect(dispatchKey(key("q", { ctrlKey: true, altKey: true }, input))).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
    off();
  });

  it("reads punctuation by its place, so Shift does not change it", () => {
    expect(eventKey({ key: "}", code: "BracketRight" })).toBe("]");
    expect(matchesChord(new KeyboardEvent("keydown", { key: "}", code: "BracketRight", ctrlKey: true, shiftKey: true }), "mod+shift+]")).toBe(true);
  });

  it("says which chords the system or a browser tab keeps", () => {
    expect(reservedNote("ctrl+alt+arrowleft")?.level).toBe("system");
    expect(reservedNote("mod+n")?.level).toBe("browser");
    expect(reservedNote("mod+k")).toBeNull();
  });

  it("no two of the app's default chords are the same, and none is the system's", async () => {
    await import("@/app/AppCommands");
    await import("@/features/approvals");
    await import("@/features/composer/actions");
    await import("@/features/files/shortcuts");
    await import("@/features/sidebar/shortcuts");
    await import("@/features/terminal/commands");
    await import("@/features/timeline/TimelineList");
    const { getActions } = await import(".");
    const seen = new Map<string, string>();
    for (const a of getActions()) {
      if (!a.defaultChord || a.id.startsWith("t.") || a.id.startsWith("test.")) continue;
      const c = parseChord(a.defaultChord)!;
      const n = [c.ctrl, c.alt, c.shift, c.meta, c.key].join("+");
      expect(seen.get(n), `${a.id} and ${seen.get(n)} share ${a.defaultChord}`).toBeUndefined();
      seen.set(n, a.id);
      expect(reservedNote(a.defaultChord)?.level, a.id).not.toBe("system");
    }
    // Imports half the app the first time: not a 5-second job on a busy machine.
  }, 30_000);
});