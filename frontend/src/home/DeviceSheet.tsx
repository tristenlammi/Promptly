import { ChevronDown } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import type { Home, HomeEntity } from "@/api/home";
import { Sheet } from "@/components/shared/Sheet";
import { cn } from "@/utils/cn";

import { useDo } from "./act";
import { AirControls } from "./controls/air";
import { BlindControls, DoorControls } from "./controls/doors";
import { FanControls, LightControls } from "./controls/light";
import { MediaControls } from "./controls/media";
import { ValveControls, VacuumControls } from "./controls/other";
import { PowerRow, type Go } from "./controls/parts";
import { iconOf, Round } from "./icons";
import { isDead, isEntrance, isScene, isZone, unitOf } from "./kinds";
import { NameAndRoom } from "./NameAndRoom";
import { ASK_OWNER } from "./roles";
import { reading } from "./state";
import { isReading, sinceWords, stateWords } from "./words";

/**
 * One device, opened: its controls, and (one tap further down) its name and
 * room. A kind of device we have no controls for shows what it says, and can
 * still be named and put in a room.
 */

export function DeviceSheet({ home, entity, onClose, onOpen }: { home: Home; entity: HomeEntity | null; onClose: () => void; /** Open another device instead (a zone's unit, a unit's zone). */ onOpen: (other: HomeEntity) => void }) {
  const { send } = useDo();
  // Keep showing the last one while the sheet closes.
  const [last, setLast] = useState<HomeEntity | null>(entity);
  useEffect(() => {
    if (entity) setLast(entity);
  }, [entity]);
  const e = entity ?? last;
  if (!e) return null;
  const dead = !e.online || isDead(e);
  const go: Go = (action, value, on) => void send(on ?? e, action, value);
  const room = home.areas.find((a) => a.id === e.area)?.name;
  const heat = isZone(e) ? unitOf(home.entities, e)?.state === "heat" : undefined;

  let body: ReactNode;
  if (e.online && dead) {
    const since = sinceWords(e.at, home.now);
    body = <p className="text-[15px]">{since ? `Not heard from ${since}.` : "It isn't answering."} Most often it's been switched off at the wall. It comes back here by itself.</p>;
  } else if (e.domain === "light") body = <LightControls e={e} dead={dead} go={go} />;
  else if (e.domain === "fan") body = <FanControls e={e} dead={dead} go={go} />;
  else if (e.domain === "climate") body = <AirControls home={home} e={e} dead={dead} go={go} onOpen={onOpen} />;
  else if (e.domain === "media_player") body = <MediaControls home={home} e={e} dead={dead} go={go} />;
  else if (e.domain === "lock" || isEntrance(e)) body = <DoorControls key={`${e.box_id}/${e.id}`} home={home} e={e} dead={dead} go={go} />;
  else if (e.domain === "cover") body = <BlindControls e={e} dead={dead} go={go} />;
  else if (e.domain === "vacuum") body = <VacuumControls e={e} dead={dead} go={go} />;
  else if (e.domain === "valve") body = <ValveControls e={e} dead={dead} go={go} />;
  else if (e.can_switch) body = <PowerRow e={e} on={e.state === "on"} dead={dead} go={go} />;
  else {
    const Icon = iconOf(e);
    body = (
      <div className="text-center">
        <div className="hm-door"><span className="hm-bolt"><Icon width={54} height={54} aria-hidden /></span></div>
        {isReading(e) && <p className="text-[28px] font-medium tracking-tight">{reading(e)}</p>}
        {!isReading(e) && !isScene(e) && <p className="hm-muted">This one can only be looked at from here.</p>}
      </div>
    );
  }
  const says = e.online ? stateWords(e) : `${stateWords(e)}, can't be reached now`;
  return (
    <Sheet
      open={entity !== null}
      onClose={onClose}
      size="sm"
      title={
        <span className="hm flex items-center gap-3">
          <Round e={e} heat={heat} />
          <span className="min-w-0 leading-tight">
            <span className="block truncate">{e.name}</span>
            <span role="status" className="block truncate text-[13.5px] font-normal text-[var(--text-muted)]">{[says, room].filter(Boolean).join(", ")}</span>
          </span>
        </span>
      }
    >
      <div className="hm hm-stack pb-2">
        {body}
        <Settle home={home} e={e} onClose={onClose} />
      </div>
    </Sheet>
  );
}

/** Its name and room: there, and out of the way. */
function Settle({ home, e, onClose }: { home: Home; e: HomeEntity; onClose: () => void }) {
  const [open, setOpen] = useState(false);
  if (!home.can_manage) return <p className="hm-muted text-[13px]">Its name and room: {ASK_OWNER.charAt(0).toLowerCase() + ASK_OWNER.slice(1)}</p>;
  return (
    <div>
      <button type="button" className="hm-link !-ml-2.5" aria-expanded={open} onClick={() => setOpen(!open)}>
        Name and room<ChevronDown className={cn("h-4 w-4 transition-transform", open && "rotate-180")} aria-hidden />
      </button>
      {open && <NameAndRoom key={`${e.box_id}/${e.id}`} home={home} e={e} onSaved={onClose} />}
    </div>
  );
}
