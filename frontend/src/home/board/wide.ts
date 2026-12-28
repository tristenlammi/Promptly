import type { HomeEntity } from "@/api/home";

import { can, canDim, isEntrance, isTv, isZone } from "../kinds";

/** What a device can be bigger than its tile for. */
export function wideKind(e: HomeEntity): "air" | "sound" | "door" | "slide" | null {
  if (e.domain === "climate" && !isZone(e)) return "air";
  if (e.domain === "media_player" && !isTv(e)) return "sound";
  if (e.domain === "lock" || isEntrance(e)) return "door";
  if (canDim(e) || (e.domain === "cover" && typeof e.x?.pos === "number" && can(e, "pos")) || (e.domain === "fan" && typeof e.x?.pct === "number" && can(e, "speed"))) return "slide";
  return null;
}
