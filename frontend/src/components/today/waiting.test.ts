import { expect, test, vi } from "vitest";

vi.mock("@/calendar/dates", () => ({ timeLabel: (d: Date) => `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}` }));

import { since, waitingIn } from "./Waiting";

const now = new Date(2027, 0, 8, 9, 0); // a Friday
const at = (d: number, h: number, m = 5) => new Date(2027, 0, d, h, m).toISOString();

test("how long somebody waits, in words", () => {
  expect(since(at(8, 7), now)).toBe("since 7:05");
  expect(since(at(7, 23), now)).toBe("since yesterday");
  expect(since(at(4, 1), now)).toMatch(/^since \p{L}+$/u);
  expect(since(new Date(2026, 11, 20).toISOString(), now)).toMatch(/20/);
});

test("three people at most, fewer in a small tile, and room for how many more", () => {
  expect(waitingIn({ h: 3, set: false }, 8)).toBe(3);
  expect(waitingIn({ h: 3, set: false }, 1)).toBe(1);
  expect(waitingIn({ h: 1, set: true }, 8)).toBe(1);
  expect(waitingIn({ h: 2, set: true }, 1)).toBe(1);
  expect(waitingIn({ h: 6, set: true }, 8)).toBe(3);
});
