import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { expect, it } from "vitest";

import { PICTURES, pictureOf, type Pictured } from "./pictures";

const cases = JSON.parse(readFileSync(resolve(__dirname, "../../../../../backend/tests/habits_pictures_fixtures.json"), "utf-8")) as (Pictured & { picture: string })[];

it("the pictures are the ones the server tells the phone", () => {
  expect(cases.length).toBeGreaterThan(100);
  expect(cases.filter((c) => pictureOf(c) !== c.picture).map((c) => `${c.name} ${c.emoji}`)).toEqual([]);
  // Every one a habit can choose is drawn there as well.
  const phone = readFileSync(resolve(__dirname, "../../../../../android/app/src/main/java/org/promptly/sync/widgets/HabitPictures.kt"), "utf-8");
  expect(Object.keys(PICTURES).filter((k) => !phone.includes(`"${k}" to`))).toEqual([]);
});
