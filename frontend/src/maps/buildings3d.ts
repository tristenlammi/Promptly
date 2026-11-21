import type { LayerSpecification, StyleSpecification } from "maplibre-gl";

// The "3D buildings" look (off unless someone turns it on): the buildings in our
// own tiles drawn as solid blocks from the heights the map already carries. The
// phone does the same to the same style (android maps/Buildings3d.kt): keep the
// two in step.

/** Nothing is raised further out than this, so a slow phone only pays up close. */
export const BUILDINGS_3D_FROM_ZOOM = 14;
/** Fully risen by here. */
export const BUILDINGS_3D_FULL_ZOOM = 15;
/** The height of a building the map has no height for (about two storeys). */
export const BUILDINGS_3D_DEFAULT_HEIGHT = 6;

/** See-through enough that the road you're on, and the one you're about to turn
 *  into, still show behind a tall building while the map leans. One value for the
 *  whole layer, so the blocks stay clean (no walls showing through walls). */
export const BUILDINGS_3D_OPACITY = 0.6;

export const BUILDINGS_3D_LAYER = "buildings-3d";
const FLAT_LAYER = "buildings";

interface Look {
  /** Wall colour by building height in metres: [height, colour] pairs, lowest first. */
  walls: [number, string][];
  light: string;
  intensity: number;
  sky: string;
  horizon: string;
  fog: string;
}

// Warm greys that sit in the styles we already have: not a new map. On the dark
// map the ground is near black (#1f1f1f), so even a low house is a clear step
// lighter than it, and taller buildings lighter again: most buildings are under
// 15 m, so the shading has to start low or the whole city is one colour.
export const BUILDINGS_3D_LOOKS: Record<"light" | "dark", Look> = {
  light: { walls: [[0, "#d6d1c8"], [120, "#f1ede6"]], light: "#ffffff", intensity: 0.4, sky: "#a9cdea", horizon: "#e4edf2", fog: "#eef1ee" },
  dark: {
    walls: [[0, "#5d5953"], [12, "#716c65"], [40, "#89847b"], [120, "#a49e94"]],
    light: "#e6ebf5", intensity: 0.45, sky: "#0d1220", horizon: "#272a31", fog: "#1c1d20",
  },
};
const LOOKS = BUILDINGS_3D_LOOKS;

/**
 * The style with buildings as blocks. `sky` adds a horizon for a tilted map (the
 * web's engine has one; the phone's is left alone). A style with no flat
 * buildings layer, or one already done, comes back as it was.
 */
export function withBuildings3d(style: StyleSpecification, theme: "light" | "dark", sky = true): StyleSpecification {
  const at = style.layers.findIndex((l) => l.id === FLAT_LAYER);
  if (at < 0 || style.layers.some((l) => l.id === BUILDINGS_3D_LAYER)) return style;
  const flat = style.layers[at] as LayerSpecification & { source: string; "source-layer"?: string; filter?: unknown; paint?: Record<string, unknown> };
  const look = LOOKS[theme];
  const height = ["coalesce", ["get", "height"], BUILDINGS_3D_DEFAULT_HEIGHT];
  const base = ["coalesce", ["get", "min_height"], 0];
  const rise = (to: unknown) => ["interpolate", ["linear"], ["zoom"], BUILDINGS_3D_FROM_ZOOM, 0, BUILDINGS_3D_FULL_ZOOM, to];

  const layers = style.layers.slice();
  // The flat outlines stay further out and fade as the blocks rise from them.
  const opacity = typeof flat.paint?.["fill-opacity"] === "number" ? (flat.paint["fill-opacity"] as number) : 1;
  layers[at] = {
    ...flat,
    paint: { ...flat.paint, "fill-opacity": ["interpolate", ["linear"], ["zoom"], BUILDINGS_3D_FROM_ZOOM, opacity, BUILDINGS_3D_FULL_ZOOM, 0] },
  } as LayerSpecification;

  const blocks = {
    id: BUILDINGS_3D_LAYER,
    type: "fill-extrusion",
    source: flat.source,
    "source-layer": flat["source-layer"],
    minzoom: BUILDINGS_3D_FROM_ZOOM,
    ...(flat.filter ? { filter: flat.filter } : {}),
    paint: {
      "fill-extrusion-color": ["interpolate", ["linear"], height, ...look.walls.flat()],
      "fill-extrusion-height": rise(height),
      "fill-extrusion-base": rise(base),
      "fill-extrusion-opacity": BUILDINGS_3D_OPACITY,
      "fill-extrusion-vertical-gradient": true,
    },
  } as unknown as LayerSpecification;
  // Above every road, below every name: labels stay readable, and the lines the
  // app adds later (your route, where you are) are drawn over the blocks.
  const firstName = layers.findIndex((l) => l.type === "symbol");
  layers.splice(firstName < 0 ? layers.length : firstName, 0, blocks);

  return {
    ...style,
    layers,
    light: { anchor: "viewport", color: look.light, intensity: look.intensity, position: [1.3, 210, 35] },
    ...(sky
      ? { sky: { "sky-color": look.sky, "horizon-color": look.horizon, "fog-color": look.fog, "sky-horizon-blend": 0.6, "horizon-fog-blend": 0.7, "fog-ground-blend": 0.5, "atmosphere-blend": 0 } }
      : {}),
  } as StyleSpecification;
}

/** How far the web map leans over while a route is showing with 3D buildings on. */
export const ROUTE_TILT = 45;
