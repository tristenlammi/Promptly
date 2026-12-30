// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";

import { BUILT_IN_APPS, CORE_APPS } from "./builtInApps";
import { APP_COLOURS, ownColours, PICKS, USUAL, wearAppColours } from "./appColours";

const light = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const onWhite = (hex: string) => 1.05 / (light(hex) + 0.05);

afterEach(() => wearAppColours(null));

test("a white icon reads on every colour", () => {
  for (const [name, hex] of [...Object.entries(USUAL), ...PICKS]) expect(onWhite(hex), name).toBeGreaterThan(3);
});

test("every app has a colour, and no two the same", () => {
  const kinds = Object.keys(import.meta.glob("./kinds/*/index.ts*")).map((p) => p.split("/")[2]);
  for (const id of [...[...BUILT_IN_APPS, ...CORE_APPS].map((a) => a.id), ...kinds.filter((k) => k !== "example")]) expect(USUAL[id], id).toBeDefined();
  expect(new Set(Object.values(USUAL)).size).toBe(Object.keys(USUAL).length);
});

test("one's own colours are put on the page, and taken off again", () => {
  const on = (id: string) => document.documentElement.style.getPropertyValue(`--app-${id}`);
  wearAppColours({ mail: "#112233", rooms: "#445566" });
  expect([on("mail"), on("rooms"), on("files")]).toEqual(["#112233", "#445566", ""]);
  wearAppColours({ rooms: "#445566" });
  expect([on("mail"), on("rooms")]).toEqual(["", "#445566"]);
  expect(APP_COLOURS.mail).toBe(`var(--app-mail, ${USUAL.mail})`);
});

test("only colours of apps are taken", () => {
  expect(ownColours({ mail: "red", rooms: "#12345", files: "#AbCdEf", nothere: "#112233", notes: null })).toEqual({ files: "#AbCdEf" });
  expect(ownColours("x")).toEqual({});
  expect(ownColours(null)).toEqual({});
});
