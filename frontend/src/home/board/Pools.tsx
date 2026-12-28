import type { CSSProperties } from "react";

import type { HomeEntity } from "@/api/home";
import { cn } from "@/utils/cn";

import { colourOf, isTint } from "../colour";
import { lampPlace } from "../icons";
import { isLightOn, keyOf } from "../kinds";

/**
 * A room's lamps as pools of light: each where it stands (as far as its name
 * says), in its own colour, as bright as it is. Still pictures that only
 * fade and grow when a lamp changes, so a page full of them costs nothing.
 */

const SPOT: Record<string, number> = { floor: 58, table: 50, desk: 48, ceiling: 4, "": 24 };
const MOST = 8; // more than this is one glow anyway

export function Pools({ lights, held }: { lights: HomeEntity[]; /** The room is being dimmed to this right now. */ held?: number | null }) {
  const anyOn = lights.some(isLightOn);
  // With more lamps than pools, the ones that are on come first.
  const list = lights.length > MOST ? [...lights].sort((a, b) => Number(isLightOn(b)) - Number(isLightOn(a))).slice(0, MOST) : lights;
  return (
    <span className="hm-pools" aria-hidden>
      {list.map((e, i) => {
        const on = held != null ? held > 0 && (isLightOn(e) || !anyOn) : isLightOn(e);
        const b = (held ?? e.bri ?? 100) / 100;
        return (
          <i
            key={keyOf(e)}
            className={cn("hm-pool", isTint(e) && "tint")}
            style={{ "--x": `${Math.round(((i + 0.5) / list.length) * 92 + 4)}%`, "--y": `${SPOT[lampPlace(e.name)]}%`, "--w": list.length > 3 ? "82%" : "98%", "--s": (0.62 + b * 0.5).toFixed(2), "--c0": colourOf(e), "--o": on ? `calc(var(--hm-pool) * ${(0.42 + b * 0.75).toFixed(2)})` : 0 } as CSSProperties}
          />
        );
      })}
    </span>
  );
}
