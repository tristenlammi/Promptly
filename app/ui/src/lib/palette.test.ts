import { describe, expect, it } from "vitest";
import { coloursOf, contrast, ownFrom, roles, THEMES, threeOf, type Colours, type Mode } from "./palette";
import ours from "./palette.ts?raw";
import theirs from "../../../../frontend/src/theme/palette.ts?raw";

const MODES: Mode[] = ["light", "dark"];
const own = (accent: string, back: string, panel: string): Colours => ({ name: "own", own: { accent, light: { back, panel }, dark: { back, panel } } });

/** Whatever was chosen, this holds. */
function canBeRead(c: Colours) {
  for (const mode of MODES) {
    const r = roles(c, mode);
    if (!r) continue;
    for (const on of [r.back, r.panel, r.inset]) {
      expect(contrast(r.fg, on)).toBeGreaterThanOrEqual(7);
      expect(contrast(r.fgMuted, on)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(r.accentText, on)).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast("#ffffff", r.accent)).toBeGreaterThan(2.9);
    for (const v of Object.values(r) as string[]) expect(v).toMatch(/^(#[0-9a-f]{6}|\d+ \d+ \d+)$/);
  }
}

describe("the themes", () => {
  it("can be read, each of them", () => THEMES.forEach((t) => canBeRead({ name: t.id })));

  it("can be read whatever a person picks", () => {
    for (const a of ["#ffff00", "#000000", "#ffffff", "#ff00ff", "#00ff88"]) for (const b of ["#ffffff", "#000000", "#ff0000", "#0000ff", "#7f7f7f"]) for (const p of ["#ffffff", "#000000", "#ffee00"]) canBeRead(own(a, b, p));
  });

  it("leave the style sheets alone where nothing was chosen", () => {
    for (const mode of MODES) expect(roles({ name: "promptly" }, mode)).toBeNull();
    expect(roles({ name: "midnight" }, "light")?.back).toBe("#ffffff");
    expect(roles({ name: "midnight" }, "dark")?.back).toBe("#000000");
  });

  it("begin one's own with what there is, and keep what was picked", () => {
    const from = ownFrom({ name: "ocean" });
    expect(from.dark.back).toBe(threeOf({ name: "ocean" }, "dark").back);
    const mine = own("#3366aa", "#102030", "#182838");
    expect(roles(mine, "dark")).toMatchObject({ back: "#102030", panel: "#182838" });
  });

  it("take nothing that is not a colour", () => {
    expect(coloursOf(undefined)).toEqual({ name: "promptly" });
    expect(coloursOf({ name: "own" })).toEqual({ name: "promptly" });
    expect(coloursOf({ name: "nope" })).toEqual({ name: "promptly" });
    expect(coloursOf({ name: "own", own: { accent: "red;}body{display:none", light: { back: "#ABCDEF" } } }).own).toMatchObject({ accent: "#d97757", light: { back: "#abcdef", panel: "#ffffff" } });
  });

  it("are the same in Promptly itself", () => {
    const plain = (s: string) => s.replace(/\r\n/g, "\n");
    expect(plain(theirs)).toBe(plain(ours));
  });
});
