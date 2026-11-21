import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { StyleSpecification } from "maplibre-gl";
import { describe, expect, it } from "vitest";

import { BUILDINGS_3D_DEFAULT_HEIGHT, BUILDINGS_3D_FROM_ZOOM, BUILDINGS_3D_LAYER, withBuildings3d } from "./buildings3d";

const load = (theme: "light" | "dark") =>
  JSON.parse(readFileSync(resolve(__dirname, `../../public/map-assets/style-${theme}.json`), "utf8")) as StyleSpecification;

describe.each(["light", "dark"] as const)("3D buildings on the %s map", (theme) => {
  const before = load(theme);
  const after = withBuildings3d(before, theme);
  const ids = after.layers.map((l) => l.id);

  it("leaves the style it was given untouched (off is exactly the map as it was)", () => {
    expect(before).toEqual(load(theme));
    expect(before.layers.some((l) => l.id === BUILDINGS_3D_LAYER)).toBe(false);
    expect((before as { sky?: unknown }).sky).toBeUndefined();
  });

  it("adds one layer of blocks, above every road and below every name", () => {
    expect(after.layers.length).toBe(before.layers.length + 1);
    const at = ids.indexOf(BUILDINGS_3D_LAYER);
    const firstName = after.layers.findIndex((l) => l.type === "symbol");
    expect(at).toBe(firstName - 1);
    expect(after.layers.slice(0, at).every((l) => l.type !== "symbol")).toBe(true);
    expect(after.layers.slice(at + 1).every((l) => l.type === "symbol")).toBe(true);
    // Everything else is where it was.
    expect(ids.filter((id) => id !== BUILDINGS_3D_LAYER)).toEqual(before.layers.map((l) => l.id));
  });

  it("raises them from the map's own heights, only up close", () => {
    const blocks = after.layers.find((l) => l.id === BUILDINGS_3D_LAYER) as unknown as {
      type: string; source: string; "source-layer": string; minzoom: number; filter: unknown; paint: Record<string, unknown>;
    };
    const flat = before.layers.find((l) => l.id === "buildings") as unknown as { source: string; "source-layer": string; filter: unknown };
    expect(blocks.type).toBe("fill-extrusion");
    expect(blocks.source).toBe(flat.source);
    expect(blocks["source-layer"]).toBe(flat["source-layer"]);
    expect(blocks.filter).toEqual(flat.filter);
    expect(blocks.minzoom).toBe(BUILDINGS_3D_FROM_ZOOM);
    expect(JSON.stringify(blocks.paint["fill-extrusion-height"])).toContain(JSON.stringify(["coalesce", ["get", "height"], BUILDINGS_3D_DEFAULT_HEIGHT]));
    expect(JSON.stringify(blocks.paint["fill-extrusion-base"])).toContain(JSON.stringify(["coalesce", ["get", "min_height"], 0]));
  });

  it("fades the flat outlines out as the blocks rise, and changes no other layer", () => {
    for (const layer of before.layers) {
      const now = after.layers.find((l) => l.id === layer.id)!;
      if (layer.id !== "buildings") expect(now).toEqual(layer);
    }
    const flat = after.layers.find((l) => l.id === "buildings") as unknown as { paint: Record<string, unknown> };
    expect(flat.paint["fill-opacity"]).toEqual(["interpolate", ["linear"], ["zoom"], 14, 0.5, 15, 0]);
  });

  it("has a sky for the web and none for the phone's engine", () => {
    expect((after as { sky?: unknown }).sky).toBeDefined();
    expect((after as { light?: unknown }).light).toBeDefined();
    const phone = withBuildings3d(before, theme, false);
    expect((phone as { sky?: unknown }).sky).toBeUndefined();
    expect(phone.layers.map((l) => l.id)).toEqual(ids);
  });

  it("does nothing a second time, or to a style with no buildings", () => {
    expect(withBuildings3d(after, theme)).toBe(after);
    const bare = { ...before, layers: before.layers.filter((l) => l.id !== "buildings") };
    expect(withBuildings3d(bare, theme)).toBe(bare);
  });
});

// The same colours are pinned in the phone's test (android Buildings3dTest.kt):
// change one and the other fails until it matches.
describe("the colour of the blocks", () => {
  const colour = (theme: "light" | "dark") =>
    (withBuildings3d(load(theme), theme).layers.find((l) => l.id === BUILDINGS_3D_LAYER) as unknown as { paint: Record<string, unknown> }).paint["fill-extrusion-color"];
  const height = ["coalesce", ["get", "height"], BUILDINGS_3D_DEFAULT_HEIGHT];

  it("is see-through enough for the road behind a building to show (the phone's test pins the same)", () => {
    for (const theme of ["light", "dark"] as const) {
      const blocks = withBuildings3d(load(theme), theme).layers.find((l) => l.id === BUILDINGS_3D_LAYER) as unknown as { paint: Record<string, unknown> };
      expect(blocks.paint["fill-extrusion-opacity"]).toBe(0.6);
    }
  });

  it("is the agreed shading by height on each map", () => {
    expect(colour("light")).toEqual(["interpolate", ["linear"], height, 0, "#d6d1c8", 120, "#f1ede6"]);
    expect(colour("dark")).toEqual(["interpolate", ["linear"], height, 0, "#5d5953", 12, "#716c65", 40, "#89847b", 120, "#a49e94"]);
  });

  it("on the dark map even the lowest building stands clear of the ground", () => {
    const lum = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const earth = (load("dark").layers.find((l) => l.id === "earth") as unknown as { paint: { "fill-color": string } }).paint["fill-color"];
    const lowest = (colour("dark") as unknown[])[4] as string;
    expect((lum(lowest) + 0.05) / (lum(earth) + 0.05)).toBeGreaterThan(2);
  });
});
