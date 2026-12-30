import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";

import { homeApi, type Home, type HomeEntity } from "@/api/home";
import { Dialog } from "@/components/shared/Dialog";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { useDo } from "./act";
import { elsewhere } from "./board/DeviceCard";
import { AirControls } from "./controls/air";
import { BlindControls, DoorControls } from "./controls/doors";
import { FanControls, LightControls } from "./controls/light";
import { MediaControls } from "./controls/media";
import { ValveControls, VacuumControls } from "./controls/other";
import { PowerRow, Row, Toggle, type Go } from "./controls/parts";
import { iconOf, Round } from "./icons";
import { isDead, isEntrance, isScene, isZone, keyOf, matters, unitOf } from "./kinds";
import { look } from "./live";
import { pastKind } from "./past";
import { PastSection, PastSum } from "./PastGraph";
import { reading } from "./state";
import { ShowOnToday } from "./today/ShowOnToday";
import { isReading, sinceWords, stateWords } from "./words";

/**
 * One device, opened: its controls, and what it did or measured before now.
 * What is only measured is a large graph. Under them, for whoever looks after
 * the home: whether a plain switch is really a door.
 */

export function DeviceSheet({ home, entity, onClose, onOpen }: { home: Home; entity: HomeEntity | null; onClose: () => void; /** Open another device instead (a zone's unit, a unit's zone). */ onOpen: (other: HomeEntity) => void }) {
  const { send } = useDo();
  // Keep showing the last one while the sheet closes.
  const [last, setLast] = useState<HomeEntity | null>(entity);
  useEffect(() => {
    if (entity) setLast(entity);
  }, [entity]);
  // Opened again while it was still closing: a door starts at the beginning, not at "Unlock?".
  const [opened, setOpened] = useState({ is: entity !== null, times: 0 });
  if (opened.is !== (entity !== null)) setOpened({ is: entity !== null, times: opened.times + (entity ? 1 : 0) });
  const e = entity ?? last;
  if (!e) return null;
  const dead = !e.online || isDead(e);
  const go: Go = (action, value, on) => void send(on ?? e, action, value);
  const room = home.areas.find((a) => a.id === e.area)?.name;
  const heat = isZone(e) ? unitOf(home.entities, e)?.state === "heat" : undefined;

  const kind = pastKind(e);
  // Its graph is what one opens it for.
  const large = e.domain === "sensor" && kind !== null;
  let body: ReactNode;
  if (e.asleep) {
    body = <p className="text-[15px]">It's off. Switch it on with its own button or remote, then it can be used from here.</p>;
  } else if (e.online && dead) {
    const since = sinceWords(e.at, home.now);
    body = <p className="text-[15px]">{since ? `Not heard from ${since}.` : "It isn't answering."} {matters(e) ? "Check its battery or its power." : "Most often it's been switched off at the wall."} It comes back here by itself.</p>;
  } else if (e.domain === "light") body = <LightControls e={e} dead={dead} go={go} />;
  else if (e.domain === "fan") body = <FanControls e={e} dead={dead} go={go} />;
  else if (e.domain === "climate") body = <AirControls home={home} e={e} dead={dead} go={go} onOpen={onOpen} />;
  else if (e.domain === "media_player") body = <MediaControls home={home} e={e} dead={dead} go={go} />;
  else if (e.domain === "lock" || isEntrance(e)) body = <DoorControls key={`${e.box_id}/${e.id}/${opened.times}`} home={home} e={e} dead={dead} go={go} />;
  else if (e.domain === "cover") body = <BlindControls e={e} dead={dead} go={go} />;
  else if (e.domain === "vacuum") body = <VacuumControls e={e} dead={dead} go={go} />;
  else if (e.domain === "valve") body = <ValveControls e={e} dead={dead} go={go} />;
  else if (e.can_switch) body = <PowerRow e={e} on={e.state === "on"} dead={dead} go={go} />;
  else if (large) {
    body = (
      <p className="hm-now">
        {kind === "bars" ? <PastSum e={e} /> : reading(e)}
        {kind === "bars" && <small>in the last 24 hours</small>}
      </p>
    );
  } else {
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
    <Dialog
      open={entity !== null}
      onClose={onClose}
      size={large ? "lg" : "sm"}
      title={
        <span className="hm flex items-center gap-3">
          <Round e={e} heat={heat} />
          <span className="min-w-0 leading-tight">
            <span className="block truncate">{e.name}</span>
            <span role="status" className="block truncate text-[13.5px] font-normal text-[var(--text-muted)]">{[large && !dead ? "" : says, elsewhere(e, room)].filter(Boolean).join(", ")}</span>
          </span>
        </span>
      }
    >
      <div className="hm hm-stack pb-2">
        {body}
        {kind !== null && !isScene(e) && <PastSection key={keyOf(e)} e={e} large={large} />}
        <div className="flex flex-col gap-2.5">
          <ShowOnToday w={{ type: "device", size: large ? "m" : "s", key: keyOf(e), title: e.name }} />
          <About home={home} e={e} />
        </div>
      </div>
    </Dialog>
  );
}

/** What Promptly keeps about it, for whoever looks after the home; its name and room are Home Assistant's. */
function About({ home, e }: { home: Home; e: HomeEntity }) {
  const qc = useQueryClient();
  const { careful } = useDo();
  const [busy, setBusy] = useState(false);
  if (!home.can_manage) return null;
  const mark = async (on: boolean, pin?: string) => {
    await homeApi.markDoor(home.id, e.box_id, { entity_id: e.id, on, pin });
    await look(qc, home.id);
  };
  const flip = async () => {
    if (e.door && home.pin) {
      // Less careful than before: that takes the PIN, like opening it does.
      return careful({ title: `Stop treating ${e.name} as a door`, say: "It can then be switched with a tap.", verb: "Not a door", hold: "", sure: true, run: (pin) => mark(false, pin) });
    }
    setBusy(true);
    await mark(!e.door).catch((x) => toast.error(apiErrorMessage(x, "Couldn't change that.")));
    setBusy(false);
  };
  return (
    <>
      {e.markable && (
        <div className="hm-list">
          <Row name="This is a door" note="A garage door, a gate or a lock. Then it's asked about before it opens, and Promptly won't open it by itself."><Toggle on={e.door === true} label="This is a door" disabled={busy} onFlip={() => void flip()} /></Row>
        </div>
      )}
      <p className="hm-muted text-[13px]">Its name and room come from Home Assistant.</p>
    </>
  );
}
