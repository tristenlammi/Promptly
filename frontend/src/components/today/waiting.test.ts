import { readFileSync } from "node:fs";

import { expect, test, vi } from "vitest";

import type { TodayData } from "@/api/today";

vi.mock("@/calendar/dates", () => ({ timeLabel: (d: Date) => `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}` }));

import { namedIn, since, waitingIn, withoutNamed } from "./Waiting";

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

test("a person under Waiting for you isn't counted again under Rooms", () => {
  const room = (id: string, unread: number) => ({ id, name: id, where: "Direct message", dm: true, unread, url: `/rooms/r/${id}` });
  const data = { sections: { waiting: { people: [{ key: "room:a" }], total: 1 }, rooms: { total: 7, url: "/rooms", rooms: [room("a", 3), room("b", 4)] } } } as unknown as TodayData;
  const rooms = withoutNamed(data, namedIn(data)).sections.rooms;
  expect(rooms).toMatchObject({ total: 4, rooms: [{ id: "b" }] });
  expect(withoutNamed(data, new Set(["room:a", "room:b"])).sections.rooms).toBeUndefined();
  expect(withoutNamed(data, new Set())).toBe(data);
});

/** The server drops the name of a tile it doesn't know, and with it the place somebody gave it. */
test("the server knows every tile of the board", () => {
  const page = readFileSync("src/pages/TodayPage.tsx", "utf8");
  const tiles = [...page.slice(page.indexOf("const SECTIONS"), page.indexOf("const KEYS")).matchAll(/key: "([a-z]+)"/g)].map((m) => m[1]);
  const known = readFileSync("../backend/app/auth/schemas.py", "utf8").match(/TODAY_SECTIONS = \(([^)]*)\)/)![1];
  expect(tiles.length).toBeGreaterThan(20);
  expect(tiles.filter((k) => !known.includes(`"${k}"`))).toEqual([]);
});
