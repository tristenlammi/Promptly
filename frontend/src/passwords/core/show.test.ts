// What the quick list and the wallet show of an entry, how things are found, and what a typed name
// becomes. The cases are in show.cases.json, which the Android app is held to as well
// (ShowTest.kt), so a login looks and sorts the same on both. SHOW_CASES=1 writes the answers again.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import type { Item, ItemBody } from "./model";
import CASES from "./show.cases.json";
import { andList, hueOf, inFours, letterOf, linesOf, mainLine, nextLine, ranked, secondLine } from "./show";
import { siteFrom, suggestSites, usualName } from "./sites";
import { oftenUsed, used, worthOf } from "./uses";

const item = (body: unknown, id = "i"): Item => ({ id, vaultId: "v", revision: 1, deleted: false, updatedAt: "2026-01-01T00:00:00Z", body: body as ItemBody }) as Item;
const NOW = Date.parse("2026-06-01T00:00:00Z");

function answers() {
  return {
    names: CASES.names.map(({ name }) => ({ name, hue: hueOf(name), letter: letterOf(name) })),
    entries: CASES.entries.map(({ body }) => {
      const i = item(body);
      const short = (ls: ReturnType<typeof linesOf>) => ls.map((l) => [l.id, l.label, l.value, l.secret ? "secret" : l.as === "code" ? "code" : ""]);
      const main = mainLine(i);
      return { body, lines: short(linesOf(i)), fillOnly: short(linesOf(i, true)).map((l) => l[0]), main: main?.id ?? null, next: main ? (nextLine(i, main.id)?.id ?? null) : null, second: secondLine(i, "Kind").replace(/^Until .*/, "Until") };
    }),
    typed: CASES.typed.map(({ text }) => ({ text, ...siteFrom(text), suggests: suggestSites(text).map((s) => s.host) })),
    usual: CASES.usual.map(({ names }) => ({ names, is: usualName(names as string[]) })),
    find: CASES.find.map(({ titles, query }) => ({ titles, query, best: ranked(titles.map((title, n) => item({ kind: "login", title }, String(n))), query, {}).map((i) => i.body.title) })),
    fours: CASES.fours.map(({ n }) => ({ n, is: inFours(n) })),
    lists: CASES.lists.map(({ names }) => ({ names, is: andList(names) })),
  };
}

describe("what an entry shows, the same here and on a phone", () => {
  const got = JSON.parse(JSON.stringify(answers()));
  if (process.env.SHOW_CASES) fs.writeFileSync(path.join(__dirname, "show.cases.json"), JSON.stringify(got, null, 1) + "\n");
  for (const key of Object.keys(got) as (keyof typeof CASES)[]) it(key, () => expect(got[key]).toEqual(CASES[key]));
});

describe("often used", () => {
  const DAY = 86_400_000;
  it("a count halves in four weeks, and once isn't often", () => {
    let uses = used({}, "a", NOW);
    expect(oftenUsed([item({ title: "A" }, "a")], uses, 6, NOW)).toEqual([]);
    uses = used(uses, "a", NOW);
    expect(worthOf(uses, "a", NOW)).toBe(2);
    expect(worthOf(uses, "a", NOW + 28 * DAY)).toBeCloseTo(1);
    expect(oftenUsed([item({ title: "A" }, "a")], uses, 6, NOW).map((i) => i.id)).toEqual(["a"]);
  });
  it("what's kept there on purpose is always first", () => {
    let uses = {};
    for (let n = 0; n < 5; n++) uses = used(uses, "a", NOW);
    const list = [item({ title: "A" }, "a"), item({ title: "B", favorite: true }, "b")];
    expect(oftenUsed(list, uses, 6, NOW).map((i) => i.id)).toEqual(["b", "a"]);
    expect(oftenUsed(list, uses, 1, NOW).map((i) => i.id)).toEqual(["b"]);
  });
});
