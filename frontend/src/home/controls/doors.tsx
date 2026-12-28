import { Lock } from "lucide-react";

import type { Home, HomeEntity } from "@/api/home";
import { cn } from "@/utils/cn";

import { useDo } from "../act";
import { Careful, carefulWords } from "../Careful";
import { iconOf } from "../icons";
import { batteryOf, can, isBlindDoor, isMoving, shut } from "../kinds";
import { Slider } from "../Slider";
import { sinceWords, stateWords } from "../words";
import type { Go } from "./parts";

/** Locks, garage doors and gates: shut in a tap, opened by holding. And blinds, which hang. */

export function DoorControls({ home, e, dead, go }: { home: Home; e: HomeEntity; dead: boolean; go: Go }) {
  const { letIn } = useDo();
  const isShut = shut(e);
  const Icon = iconOf(e);
  const lock = e.domain === "lock";
  const words = carefulWords(e);
  const moving = isMoving(e);
  const since = sinceWords(e.at, home.now);
  const battery = batteryOf(home.entities, e);
  const said = [battery !== null && `Battery ${battery}%`, since && !moving && isShut !== null && `${stateWords(e)} ${since}`].filter(Boolean);
  const close = (main: boolean) => (
    <button type="button" className={cn("hm-btn wide !min-h-[60px] !rounded-[20px]", main && "go")} disabled={dead} onClick={() => go(lock ? "lock" : "close")}>
      {lock && <Lock className="h-[18px] w-[18px]" aria-hidden />}{lock ? "Lock" : "Close"}
    </button>
  );
  const open = <Careful ask={{ ...words, run: (pin) => letIn(e, pin) }} pin={home.pin === true} disabled={dead} />;
  return (
    <>
      <div className="hm-door"><span className={cn("hm-bolt", isShut === false && "open")}><Icon width={54} height={54} aria-hidden /></span></div>
      {moving ? (
        <div className="flex gap-2">
          <button type="button" className="hm-hold" disabled>{stateWords(e)}…</button>
          {!lock && can(e, "stop") && <button type="button" className="hm-btn !min-h-[60px] !rounded-[20px]" disabled={dead} onClick={() => go("stop")}>Stop</button>}
        </div>
      ) : isShut === true ? (
        // Closed as far as anyone knows, but shutting it again never hurts.
        lock || can(e, "open") ? open : null
      ) : isShut === false ? (
        close(true)
      ) : isBlindDoor(e) ? (
        open
      ) : (
        // It hasn't said which way it is: both ways are there.
        <>{close(false)}{open}</>
      )}
      {isBlindDoor(e) && <p className="hm-muted text-center">It's wired as a switch, so it can't say whether it's open.</p>}
      {said.length > 0 && <p className="hm-muted text-center">{said.join(". ")}</p>}
    </>
  );
}

export function BlindControls({ e, dead, go }: { e: HomeEntity; dead: boolean; go: Go }) {
  const pos = typeof e.x?.pos === "number" ? Math.round(e.x.pos) : null;
  const slides = pos !== null && can(e, "pos");
  return (
    <>
      {slides && <Slider look="blind" label="How far down it is" value={100 - pos} disabled={dead} onSet={(v) => go("position", 100 - v)} />}
      <div className="flex gap-2">
        {can(e, "open") && <button type="button" className="hm-btn hm-grow" disabled={dead} onClick={() => go("open")}>Open</button>}
        {slides && !isMoving(e) ? <button type="button" className="hm-btn hm-grow" disabled={dead} onClick={() => go("position", 50)}>Halfway</button> : can(e, "stop") && <button type="button" className="hm-btn hm-grow" disabled={dead} onClick={() => go("stop")}>Stop</button>}
        {can(e, "close") && <button type="button" className="hm-btn hm-grow" disabled={dead} onClick={() => go("close")}>Close</button>}
      </div>
    </>
  );
}
