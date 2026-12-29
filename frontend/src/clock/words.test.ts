import { describe, expect, it } from "vitest";

import { find, hourIn, suits } from "./cities";
import { arc, spread, Winding } from "./dial";
import cases from "./words.cases.json";
import { ahead, counted, daysWords, length, read, short, tenths } from "./words";

describe("what's typed into the box (the same cases as the phone)", () => {
  for (const c of cases as { typed: string; h24?: boolean; timer?: object; alarm?: object }[])
    it(c.typed + (c.h24 ? " (24 hours)" : ""), () => {
      const want = c.timer ? { kind: "timer", ...c.timer } : c.alarm ? { kind: "alarm", ...c.alarm } : null;
      expect(read(c.typed, c.h24)).toEqual(want);
    });
});

describe("saying it", () => {
  it("lengths", () => {
    expect(length(4_800_000)).toBe("1 hour 20 minutes");
    expect(short(4_800_000)).toBe("1 h 20 min");
    expect(short(90_000)).toBe("1 min 30 s");
    expect(counted(59_001)).toBe("1:00");
    expect(counted(3_600_000)).toBe("1:00:00");
    expect(counted(-5)).toBe("0:00");
    expect(tenths(65_340)).toBe("1:05.3");
    expect(tenths(3_725_900)).toBe("1:02:05.9");
  });
  it("days and what's ahead", () => {
    expect(daysWords([])).toBe("Once");
    expect(daysWords([5, 1, 2, 4, 3])).toBe("Weekdays");
    const now = new Date(2026, 11, 29, 16, 45).getTime();
    expect(ahead(new Date(2026, 11, 30, 6, 30).getTime(), now)).toBe("in 13 h 45 min");
    expect(ahead(new Date(2026, 11, 30, 23, 0).getTime(), now)).toBe("tomorrow");
  });
});

describe("the dial", () => {
  it("an arc ends where the minute hand will be", () => {
    expect(arc(15 * 60_000)).toEqual({ sweep: 90, hours: 0 });
    expect(arc(95 * 60_000)).toEqual({ sweep: 210, hours: 1 });
  });
  it("winds past the hour and back to nothing", () => {
    const w = new Winding(300, 330);
    expect(w.minutes).toBe(5);
    for (let a = 330; a <= 330 + 360; a += 20) w.to(a % 360);
    expect(w.minutes).toBe(65);
    for (let i = 0; i < 40; i++) w.to((((330 - i * 20) % 360) + 360) % 360);
    expect(w.minutes).toBe(0);
    expect(new Winding(300, 295).minutes).toBe(0);
  });
  it("a timer keeps its colour while others come and go", () => {
    expect(spread(["a", "b", "c"], 4)).toEqual({ a: 0, b: 1, c: 2 });
    expect(spread(["c", "d"], 4)).toEqual({ c: 2, d: 0 });
  });
});

describe("the world clock", () => {
  it("knows the hour somewhere else, with its odd minutes", () => {
    const at = Date.UTC(2026, 11, 29, 6, 45);
    expect(hourIn("Asia/Kolkata", at)).toBe(12.25);
    expect(hourIn("Europe/London", at)).toBe(6.75);
  });
  it("finds an hour for everyone, or the least bad one", () => {
    const now = Date.UTC(2026, 11, 29, 0, 7);
    const easy = suits(["Europe/London", "Europe/Paris"], now)!;
    expect(easy.everyone).toBe(true);
    expect(hourIn("Europe/London", easy.at)).toBe(9);
    const hard = suits(["Europe/London", "Asia/Kolkata", "America/Los_Angeles"], now)!;
    expect(hard.everyone).toBe(false);
  });
  it("finds a city by the start of any word", () => {
    expect(find("york")[0]).toEqual({ name: "New York", zone: "America/New_York" });
    expect(find("mumb")[0].zone).toBe("Asia/Kolkata");
    expect(find("zzzz")).toEqual([]);
  });
});
