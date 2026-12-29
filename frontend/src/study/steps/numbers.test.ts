import { describe, expect, it } from "vitest";

import { add, decimal, exact, fits, frac, isDecimalStep, mixed, put, said, same, sub, typed } from "./frac";
import { follower, midiOf, pitchOf } from "./listen";

describe("exact fractions", () => {
  it("adds, takes away and compares without rounding", () => {
    expect(put(add(frac(1, 2), frac(1, 4)))).toBe("3/4");
    expect(put(sub(frac(1, 2), frac(3, 4)))).toBe("-1/4");
    expect(same(frac(2, 4), frac(1, 2))).toBe(true);
    let tenths = frac(0);
    for (let i = 0; i < 10; i++) tenths = add(tenths, frac(1, 10));
    expect(put(tenths)).toBe("1");
    expect(put(frac(3, -6))).toBe("-1/2");
  });

  it("reads what a learner types, and leaves the rest alone", () => {
    expect(put(typed("1 3/4")!)).toBe("7/4");
    expect(put(typed("0,5")!)).toBe("1/2");
    expect(put(typed("-0.25")!)).toBe("-1/4");
    for (const bad of ["", "3/0", "three", "1/2/3", "1e9"]) expect(typed(bad)).toBeNull();
  });

  it("says and writes marks on a line", () => {
    expect(said(exact("7/4"))).toBe("1 and 3 over 4");
    expect(said(exact("-1/2"))).toBe("minus 1 over 2");
    expect(said(exact("3"))).toBe("3");
    expect(mixed(exact("7/4"))).toEqual({ neg: false, whole: 1, top: 3, bottom: 4 });
    expect(isDecimalStep(exact("1/10"))).toBe(true);
    expect(isDecimalStep(exact("1/8"))).toBe(false);
    expect(decimal(exact("3/10"))).toBe("0.3");
    expect(fits(exact("3/4"), 8)).toBe(true);
    expect(fits(exact("3/4"), 6)).toBe(false);
  });
});

const RATE = 48_000;
/** A string: a ground note with louder overtones above it. */
const string = (hz: number, amount = 0.2) => Float32Array.from({ length: 2048 }, (_, i) => amount * (0.5 * Math.sin((2 * Math.PI * hz * i) / RATE) + 0.8 * Math.sin((4 * Math.PI * hz * i) / RATE) + 0.3 * Math.sin((6 * Math.PI * hz * i) / RATE)));

describe("hearing a note", () => {
  it("knows the open strings of a guitar, overtones and all", () => {
    for (const midi of [40, 45, 50, 55, 59, 64]) {
      const hz = pitchOf(string(440 * 2 ** ((midi - 69) / 12)), RATE);
      expect(hz && midiOf(hz)).toBe(midi);
    }
  });

  it("hears nothing in silence or noise", () => {
    expect(pitchOf(new Float32Array(2048), RATE)).toBeNull();
    let seed = 7;
    const noise = Float32Array.from({ length: 2048 }, () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.4);
    expect(pitchOf(noise, RATE)).toBeNull();
  });

  it("follows the notes in any octave, once held, and not twice for one long note", () => {
    const f = follower([60, 60, 67]);
    f.hear(60);
    f.hear(null);
    expect(f.heard).toBe(0); // only brushed
    for (let i = 0; i < 20; i++) f.hear(48);
    expect(f.heard).toBe(1);
    f.hear(null);
    for (let i = 0; i < 3; i++) f.hear(72);
    expect(f.heard).toBe(2);
    for (let i = 0; i < 5; i++) f.hear(65);
    expect(f.heard).toBe(2);
    for (let i = 0; i < 5; i++) f.hear(67);
    expect(f.heard).toBe(3);
  });
});
