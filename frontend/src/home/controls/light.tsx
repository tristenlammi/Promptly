import { Fan as FanIcon, Power, Sun } from "lucide-react";
import type { CSSProperties } from "react";

import type { HomeEntity } from "@/api/home";

import { colourOf, COLOURS, kelvin, swatch, WARMTHS } from "../colour";
import { can, canDim } from "../kinds";
import { Slider } from "../Slider";
import { PowerRow, Toggle, Row, type Go } from "./parts";

/** A light: how bright, how warm, which colour. And a fan, which is a light that blows. */

/** The warmest and the coolest it can do; two that come to nearly the same are one. */
function warmthsOf(e: HomeEntity) {
  const x = e.x ?? {};
  if (!(x.modes ?? []).includes("color_temp") || typeof x.kmin !== "number" || typeof x.kmax !== "number") return [];
  return WARMTHS.map(([n, k]) => [n, Math.min(x.kmax!, Math.max(x.kmin!, k))] as const).filter(([, k], i, all) => i === 0 || k - all[i - 1][1] > 150);
}
const hasColours = (e: HomeEntity) => (e.x?.modes ?? []).some((m) => ["hs", "rgb", "xy", "rgbw", "rgbww"].includes(m));

/** How warm it is, a tap each. */
export function WarmthDots({ e, dead, go }: { e: HomeEntity; dead: boolean; go: Go }) {
  const warmths = warmthsOf(e);
  const k0 = e.x?.k;
  const near = typeof k0 === "number" && warmths.length ? warmths.reduce((a, b) => (Math.abs(b[1] - k0) < Math.abs(a[1] - k0) ? b : a))[1] : null;
  return (
    <div className="hm-dots" role="radiogroup" aria-label="Warmth">
      {warmths.map(([n, k]) => <Dot key={n} name={n} colour={kelvin(k)} on={e.state === "on" && k === near} dead={dead} onPick={() => go("set", { k })} />)}
    </div>
  );
}
WarmthDots.has = (e: HomeEntity) => warmthsOf(e).length > 1;

export function LightControls({ e, dead, go }: { e: HomeEntity; dead: boolean; go: Go }) {
  const x = e.x ?? {};
  const on = e.state === "on";
  if (!canDim(e)) return <PowerRow e={e} on={on} dead={dead} label="Light" go={go} />;
  const c = colourOf(e);
  return (
    <>
      <Slider look="tall" label="Brightness" value={on ? (e.bri ?? 100) : 0} colour={c} lit={on} icon={<Sun className="h-[18px] w-[18px]" aria-hidden />} disabled={dead} onSet={(v) => (v <= 0 ? go("turn_off") : go("set", { bri: v }))} />
      <div className="text-center">
        <button type="button" className="hm-btn min-w-[124px]" disabled={dead} onClick={() => go(on ? "turn_off" : "turn_on")}><Power className="h-[18px] w-[18px]" aria-hidden />Turn {on ? "off" : "on"}</button>
      </div>
      {(WarmthDots.has(e) || hasColours(e)) && (
        <div>
          {WarmthDots.has(e) && <WarmthDots e={e} dead={dead} go={go} />}
          {hasColours(e) && (
            <div className="hm-dots mt-1.5" role="radiogroup" aria-label="Colour">
              {COLOURS.map(([n, rgb]) => <Dot key={n} name={n} colour={swatch(rgb)} on={on && typeof x.k !== "number" && !!x.rgb && rgb.every((v, i) => Math.abs(v - x.rgb![i]) < 24)} dead={dead} onPick={() => go("set", { rgb })} />)}
            </div>
          )}
        </div>
      )}
    </>
  );
}

function Dot({ name, colour, on, dead, onPick }: { name: string; colour: string; on: boolean; dead: boolean; onPick: () => void }) {
  return <button type="button" className="hm-dot" role="radio" aria-checked={on} aria-label={name} title={name} disabled={dead} onClick={onPick} style={{ "--c": colour } as CSSProperties}><i /></button>;
}

export function FanControls({ e, dead, go }: { e: HomeEntity; dead: boolean; go: Go }) {
  const x = e.x ?? {};
  const on = e.state === "on";
  const speed = typeof x.pct === "number" && can(e, "speed");
  return (
    <>
      {speed && <Slider label="Speed" text="Speed" value={on ? Math.round(x.pct!) : 0} icon={<FanIcon className="h-[18px] w-[18px]" aria-hidden />} disabled={dead} onSet={(v) => go("speed", v)} />}
      <div className="hm-list">
        <Row name="Power"><Toggle on={on} label={e.name} disabled={dead} onFlip={() => go(on ? "turn_off" : "turn_on")} /></Row>
        {typeof x.osc === "boolean" && Array.isArray(x.can) && x.can.includes("osc") && <Row name="Turn side to side"><Toggle on={x.osc} label="Turn side to side" disabled={dead} onFlip={() => go("oscillate", !x.osc)} /></Row>}
      </div>
    </>
  );
}
