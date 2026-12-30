import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { createContext, useContext, useMemo, useRef, useState, type ReactNode } from "react";

import { homeApi, type Home, type HomeAction, type HomeEntity } from "@/api/home";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import type { Widget } from "./board/layout";
import { CarefulSheet, type CarefulAsk } from "./Careful";
import type { SheetName } from "./HomeSheets";
import { canDim, isBlindDoor, isLightOn, isZone, lit } from "./kinds";
import { HOMES_KEY, want, type Patch } from "./live";
import { counts } from "./shows";
import { countedLights } from "./state";

/**
 * Everything the page can do to the home, in one object that never changes,
 * so a tile that holds it isn't drawn again for it. Each thing shows at once
 * and is put right if the home says no (``live.want``).
 */

export interface HomeDo {
  homeId: string;
  /** The home as it is now. */
  home: () => Home | undefined;
  /** Ask one device for one thing. False: it didn't work (and that has been said). */
  send: (e: HomeEntity, action: HomeAction, value?: unknown) => Promise<boolean>;
  /** On or off, whichever it isn't. */
  flip: (e: HomeEntity) => void;
  /** 0 is off. */
  dim: (e: HomeEntity, bri: number) => void;
  roomLights: (area: string, on: boolean) => void;
  dimRoom: (area: string, bri: number) => void;
  allOff: () => void;
  /** Run a scene. Resolves when it has been asked for. */
  scene: (e: HomeEntity) => Promise<boolean>;
  open: (key: string) => void;
  room: (area: string) => void;
  /** One of the short lists: which lights are on, the doors, the scenes. */
  sheet: (name: SheetName) => void;
  group: (w: Widget) => void;
  /** Unlock or open it, once someone is sure (``Careful``). Throws if it's refused: a wrong PIN, say. */
  letIn: (e: HomeEntity, pin?: string) => Promise<void>;
  /** Hold (and a PIN, in a home with one) before something is unlocked or opened. */
  careful: (ask: CarefulAsk) => void;
}

const Ctx = createContext<HomeDo | null>(null);
export const useDo = () => {
  const it = useContext(Ctx);
  if (!it) throw new Error("useDo outside a home");
  return it;
};

/** How a device will be once it has done this: shown until it says so itself. */
export function soon(e: HomeEntity, action: HomeAction, value: unknown): Patch | null {
  const n = typeof value === "number" ? value : 0;
  switch (action) {
    case "turn_on":
      if (e.domain === "climate") return isZone(e) ? { state: "fan_only" } : e.x?.last ? { state: e.x.last } : null;
      return { state: "on" };
    case "turn_off":
      return { state: "off" };
    case "set": {
      const v = (value ?? {}) as { bri?: number; k?: number; rgb?: [number, number, number] };
      return { state: "on", ...(v.bri !== undefined ? { bri: v.bri } : {}), x: v.k !== undefined ? { k: v.k } : v.rgb ? { rgb: v.rgb, k: undefined } : {} };
    }
    case "speed":
      return { state: n > 0 ? "on" : "off", x: { pct: n } };
    case "position":
      return { state: n > 0 ? "open" : "closed", x: { pos: n } };
    case "temperature":
      return { x: { target: n } };
    case "mode":
      return { state: String(value) };
    case "fan":
      return { x: { fan: String(value) } };
    case "volume":
      return { x: { vol: n } };
    case "mute":
      return { x: { muted: value === true } };
    case "play":
      return { state: "playing" };
    case "pause":
      return { state: "paused" };
    case "lock":
      return { state: "locking" };
    case "unlock":
      return { state: "unlocking" };
    case "open":
      return { state: "opening" };
    case "close":
      return { state: "closing" };
    case "start":
      return { state: "cleaning" };
    case "dock":
      return { state: "returning" };
    default:
      return null;
  }
}

function make(qc: QueryClient, homeId: string, to: { current: Pick<HomeDo, "open" | "room" | "sheet" | "group" | "careful"> }): HomeDo {
  const home = () => qc.getQueryData<Home[]>(HOMES_KEY)?.find((h) => h.id === homeId);
  const buzz = () => void navigator.vibrate?.(8);

  /** Show it, ask for it, and take it back if that failed. */
  const doing = async <T,>(asked: [HomeEntity, Patch][], call: () => Promise<T>): Promise<T | null> => {
    const back = want(qc, homeId, asked);
    try {
      return await call();
    } catch (err) {
      back();
      toast.error(apiErrorMessage(err, "That didn't work. Try again."));
      return null;
    }
  };
  const undoable = (words: string, token: string | null | undefined) =>
    toast.success(words, token ? { action: { label: "Undo", onClick: () => void homeApi.undo(homeId, token).catch((e) => toast.error(apiErrorMessage(e, "Couldn't undo that."))) } } : undefined);

  const send = async (e: HomeEntity, action: HomeAction, value?: unknown) => {
    const patch = soon(e, action, value);
    return (await doing(patch ? [[e, patch]] : [], async () => (await homeApi.act(homeId, { box_id: e.box_id, entity_id: e.id, action, value }), true))) === true;
  };
  // A room's lamp, or the whole home's: never a light that was left out of it (the server does the same).
  const lightsIn = (area?: string) => {
    const now = home();
    if (!now) return [];
    return (area === undefined ? countedLights(now) : now.entities.filter((e) => counts(e) && e.area === area)).filter((e) => e.online && e.state !== "unavailable");
  };

  return {
    homeId,
    home,
    send,
    flip: (e) => {
      buzz();
      void send(e, lit(e) ? "turn_off" : "turn_on");
    },
    dim: (e, bri) => void (bri <= 0 ? send(e, "turn_off") : send(e, "set", { bri })),
    roomLights: (area, on) => {
      const lights = lightsIn(area);
      if (lights.length === 0) return;
      buzz();
      void doing(lights.map((e) => [e, { state: on ? "on" : "off" }]), () => homeApi.roomLights(homeId, lights[0].box_id, area, { on }));
    },
    dimRoom: (area, bri) => {
      const lights = lightsIn(area);
      if (lights.length === 0) return;
      if (bri <= 0) return void doing(lights.map((e) => [e, { state: "off" }]), () => homeApi.roomLights(homeId, lights[0].box_id, area, { on: false }));
      // The ones that are on; with none on, all of them (the server does the same).
      const on = lights.filter(isLightOn);
      void doing((on.length ? on : lights).map((e) => [e, { state: "on", ...(canDim(e) ? { bri } : {}) }]), () => homeApi.roomLights(homeId, lights[0].box_id, area, { bri }));
    },
    allOff: () => {
      const on = lightsIn().filter(isLightOn);
      if (on.length === 0) return;
      buzz();
      void doing(on.map((e) => [e, { state: "off" }]), () => homeApi.lightsOff(homeId)).then((r) => {
        if (!r) return;
        if (r.failed > 0) toast.error(r.failed === 1 ? "One light didn't answer." : `${r.failed} lights didn't answer.`);
        if (r.failed < on.length) undoable(on.length - r.failed === 1 ? "1 light turned off" : `${on.length - r.failed} lights turned off`, r.undo);
      });
    },
    scene: async (e) => {
      buzz();
      const run = async (sure?: { confirm: true; pin?: string }) => {
        const r = await homeApi.act(homeId, { box_id: e.box_id, entity_id: e.id, action: "run", ...sure });
        undoable(`${e.name} is on`, r.undo);
      };
      if (e.careful) {
        to.current.careful({ title: e.name, say: "This scene can unlock or open something.", verb: "Turn on", hold: "Hold to turn on", run: (pin) => run({ confirm: true, pin }) });
        return false;
      }
      return (await doing([], async () => (await run(), true))) === true;
    },
    letIn: async (e, pin) => {
      // One that's wired as a switch: whichever way it is, the other sets it going.
      const action = e.domain === "lock" ? "unlock" : isBlindDoor(e) ? (e.state === "on" ? "turn_off" : "turn_on") : "open";
      await homeApi.act(homeId, { box_id: e.box_id, entity_id: e.id, action, confirm: true, pin });
      if (!isBlindDoor(e)) want(qc, homeId, [[e, soon(e, action, undefined)!]]);
    },
    open: (key) => to.current.open(key),
    room: (area) => to.current.room(area),
    sheet: (name) => to.current.sheet(name),
    group: (w) => to.current.group(w),
    careful: (ask) => to.current.careful(ask),
  };
}

/** Around anything that shows a home's devices: what they can be asked, and the sheet that makes sure. */
const nothing = () => undefined;

export function DoProvider({ home, open, room, sheet = nothing, group = nothing, children }: { home: Home; children: ReactNode } & Pick<HomeDo, "open" | "room"> & Partial<Pick<HomeDo, "sheet" | "group">>) {
  const qc = useQueryClient();
  const [ask, setAsk] = useState<CarefulAsk | null>(null);
  const to = useRef({ open, room, sheet, group, careful: setAsk });
  to.current = { open, room, sheet, group, careful: setAsk };
  const it = useMemo(() => make(qc, home.id, to), [qc, home.id]);
  return (
    <Ctx.Provider value={it}>
      {children}
      <CarefulSheet ask={ask} pin={home.pin === true} onClose={() => setAsk(null)} />
    </Ctx.Provider>
  );
}

/** Whether anything can be asked of it; if not, says so and shakes it. */
export function reachable(e: { online: boolean } | undefined, el?: Element | null): boolean {
  if (e?.online) return true;
  toast.info("Nothing was changed. Your home can't be reached right now.");
  if (el) {
    el.classList.remove("hm-shake");
    void (el as HTMLElement).offsetWidth;
    el.classList.add("hm-shake");
    window.setTimeout(() => el.classList.remove("hm-shake"), 400);
  }
  return false;
}
