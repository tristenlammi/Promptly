import { describe, expect, it } from "vitest";

import { columnsFor, moved, place, under } from "@/components/today/masonry";
import { lookOf, outside } from "./StartPage";
import { merged } from "./TodayPage";

describe("the page of cards", () => {
  it("puts each card where there is room first, and a wide one over two columns", () => {
    const { spots, height } = place([{ key: "a", height: 100 }, { key: "b", height: 40 }, { key: "c", height: 50, wide: true }, { key: "d", height: 10 }], 640, 10);
    expect(columnsFor(640)).toBe(2);
    expect(spots.a).toEqual({ x: 0, y: 0, w: 315, h: 100 });
    expect(spots.b).toMatchObject({ x: 325, y: 0 });
    expect(spots.c).toMatchObject({ x: 0, y: 110, w: 640 });
    expect(spots.d).toMatchObject({ x: 0, y: 170 });
    expect(height).toBe(180);
  });

  it("is one column on a phone, and gives an empty card no room", () => {
    const { spots } = place([{ key: "a", height: 30, wide: true }, { key: "b", height: 0 }, { key: "c", height: 20 }], 360, 10);
    expect(spots.a!.w).toBe(360);
    expect(spots.c!.y).toBe(40);
  });

  it("knows the card under the pointer, and the end of the page", () => {
    const order = ["a", "b"];
    const { spots } = place([{ key: "a", height: 100 }, { key: "b", height: 40 }], 640, 10);
    expect(under(spots, order, 400, 20)).toBe("b");
    expect(under(spots, order, 320, 20)).toBeNull();
    expect(under(spots, order, 400, 90)).toBe("b");
  });

  it("moves a card, and the ones that are not showing keep their places", () => {
    expect(moved(["a", "b", "c"], "a", "c")).toEqual(["b", "c", "a"]);
    expect(moved(["a", "b", "c"], "c", "a")).toEqual(["c", "a", "b"]);
    expect(merged(["a", "x", "b", "y", "c"], ["c", "a", "b"])).toEqual(["c", "x", "a", "y", "b"]);
  });
});

describe("the start page of the desktop app's browser", () => {
  it("takes only a colour as a colour", () => {
    expect(lookOf("?dark=1&bg=1a1b1c")).toEqual({ dark: true, bg: "#1a1b1c" });
    expect(lookOf("?bg=red;x")).toEqual({ dark: undefined, bg: undefined });
  });

  it("opens an app as its own page, and leaves the rest alone", () => {
    const id = "0b0e7a52-1111-4222-8333-444455556666";
    expect(outside(`/apps/tasks/${id}?tab=settings`)).toBe(`/app/${id}/?tab=settings`);
    expect(outside(`/apps/tasks/${id}`)).toBe(`/app/${id}/`);
    expect(outside("/apps/store")).toBe("/apps/store");
    expect(outside("/calendar?event=5")).toBe("/calendar?event=5");
  });
});
