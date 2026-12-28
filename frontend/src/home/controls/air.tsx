import { ChevronRight, Minus, Plus, Power, Wind } from "lucide-react";

import type { Home, HomeEntity } from "@/api/home";

import { Round } from "../icons";
import { can, isDead, stepTemp, unitOf, ventOf, zonesOf } from "../kinds";
import { Slider } from "../Slider";
import { degrees, Ruler, useTarget } from "../Target";
import { fanWord, modeWord, stateWords } from "../words";
import { Row, Seg, Toggle, type Go } from "./parts";

/** Air con and heaters: the unit, and the zones of a ducted one. Each draws only what the device says it can do. */

export function AirControls({ home, e, dead, go, onOpen }: { home: Home; e: HomeEntity; dead: boolean; go: Go; onOpen: (other: HomeEntity) => void }) {
  return e.x?.zone ? <Zone home={home} e={e} dead={dead} go={go} onOpen={onOpen} /> : <Unit home={home} e={e} dead={dead} go={go} onOpen={onOpen} />;
}

function Zone({ home, e, dead, go, onOpen }: { home: Home; e: HomeEntity; dead: boolean; go: Go; onOpen: (other: HomeEntity) => void }) {
  const unit = unitOf(home.entities, e);
  const vent = ventOf(home.entities, e);
  const on = e.state !== "off";
  const temp = typeof e.x?.target === "number";
  return (
    <>
      {on && can(e, "temp") && <Ruler e={e} disabled={dead} onSet={(v) => go("temperature", v)} />}
      <div className="hm-list">
        <Row name="Air to this room"><Toggle on={on} label={e.name} disabled={dead} onFlip={() => go(on ? "turn_off" : "turn_on")} /></Row>
        {unit && (
          <button type="button" className="hm-li" onClick={() => onOpen(unit)}>
            <Round e={unit} />
            <span className="hm-grow"><span className="nm">Part of {unit.name}</span><span className="st">{unit.state === "off" ? (on ? "The air con is off, so nothing is blowing here yet" : "The air con is off") : stateWords(unit)}</span></span>
            <ChevronRight className="h-[18px] w-[18px] text-[var(--text-muted)]" aria-hidden />
          </button>
        )}
      </div>
      {vent && typeof vent.x?.pos === "number" &&
        (temp ? (
          <p className="hm-muted text-[13px]">Its vent is {Math.round(vent.x.pos)}% open. It opens and closes by itself to reach the temperature.</p>
        ) : (
          <Slider label="How far its vent is open" text="Vent" step={5} value={Math.round(vent.x.pos)} icon={<Wind className="h-[18px] w-[18px]" aria-hidden />} disabled={dead || !can(vent, "pos")} onSet={(v) => go("position", v, vent)} />
        ))}
    </>
  );
}

function Unit({ home, e, dead, go, onOpen }: { home: Home; e: HomeEntity; dead: boolean; go: Go; onOpen: (other: HomeEntity) => void }) {
  const x = e.x ?? {};
  const on = e.state !== "off";
  const modes = x.modes ?? [];
  const zones = zonesOf(home.entities, e);
  const fans = x.fans ?? [];
  // Off comes last: it is the way out, not the first thing offered.
  const options = [...modes.filter((m) => m !== "off"), ...(modes.includes("off") || modes.length > 0 ? ["off"] : [])].map((m) => ({ value: m, label: modeWord(m) }));
  return (
    <>
      {on && can(e, "temp") && typeof x.target === "number" && e.state !== "fan_only" ? (
        <Ruler e={e} disabled={dead} onSet={(v) => go("temperature", v)} />
      ) : (
        <div className="hm-therm">
          <div className="hm-muted py-5 text-[44px] font-medium leading-none tracking-tight">{on ? modeWord(e.state) : "Off"}</div>
          {typeof x.cur === "number" && <p className="hm-muted">{degrees(x.cur)}° inside now</p>}
        </div>
      )}
      {!on && x.last && modes.includes(x.last) && <button type="button" className="hm-btn go wide" disabled={dead} onClick={() => go("turn_on")}><Power className="h-[18px] w-[18px]" aria-hidden />Turn on ({modeWord(x.last)}, as it was)</button>}
      {options.length > 0 ? (
        <Seg label="Mode" options={options} value={e.state} disabled={dead} onPick={(m) => (m === "off" ? go("turn_off") : go("mode", m))} />
      ) : (
        <div className="flex gap-2">
          <button type="button" className="hm-btn hm-grow" disabled={dead} onClick={() => go("turn_on")}>On</button>
          <button type="button" className="hm-btn hm-grow" disabled={dead} onClick={() => go("turn_off")}>Off</button>
        </div>
      )}
      {on && can(e, "fan") && fans.length > 0 && (
        <div>
          <h3>Fan speed</h3>
          <Seg label="Fan speed" options={fans.map((f) => ({ value: f, label: fanWord(f) }))} value={x.fan ?? ""} disabled={dead} onPick={(f) => go("fan", f)} />
        </div>
      )}
      {zones.length > 0 && (
        <div>
          <h3>Where it's blowing</h3>
          <ul className="hm-list" aria-label="Zones">
            {zones.map((z) => <li key={z.id}><ZoneRow home={home} z={z} dead={dead} go={go} onOpen={() => onOpen(z)} /></li>)}
          </ul>
        </div>
      )}
    </>
  );
}

function ZoneRow({ home, z, dead, go, onOpen }: { home: Home; z: HomeEntity; dead: boolean; go: Go; onOpen: () => void }) {
  const x = z.x ?? {};
  const on = z.state !== "off" && !isDead(z);
  const { shown, nudge } = useTarget(z, (v) => go("temperature", v, z));
  const off = dead || isDead(z);
  const room = home.areas.find((a) => a.id === z.area)?.name;
  const note = [room && room !== z.name ? room : "", isDead(z) ? "Not answering" : typeof x.cur === "number" ? `${degrees(x.cur)}° now` : ""].filter(Boolean).join(", ");
  return (
    <Row name={z.name} note={note || undefined} onOpen={onOpen}>
      {on && typeof shown === "number" && can(z, "temp") && (
        <span className="flex items-center">
          <button type="button" className="hm-rb plain" aria-label={`${z.name}, cooler`} disabled={off || stepTemp(x, shown, -1) === shown} onClick={() => nudge(-1)}><Minus className="h-[18px] w-[18px]" aria-hidden /></button>
          <span className="hm-num min-w-9 text-center font-medium">{degrees(shown)}°</span>
          <button type="button" className="hm-rb plain" aria-label={`${z.name}, warmer`} disabled={off || stepTemp(x, shown, 1) === shown} onClick={() => nudge(1)}><Plus className="h-[18px] w-[18px]" aria-hidden /></button>
        </span>
      )}
      <Toggle on={on} label={`${z.name} zone`} disabled={off} onFlip={() => go(on ? "turn_off" : "turn_on", undefined, z)} />
    </Row>
  );
}
