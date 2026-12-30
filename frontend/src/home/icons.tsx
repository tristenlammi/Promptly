import {
  Activity,
  AirVent,
  BatteryMedium,
  Blinds,
  Bot,
  DoorClosed,
  DoorOpen,
  Clapperboard,
  Droplet,
  Droplets,
  Fan,
  LogOut,
  Moon,
  PartyPopper,
  Sparkles,
  Sunrise,
  Utensils,
  BookOpen,
  Lamp,
  LampCeiling,
  LampDesk,
  LampFloor,
  Lightbulb,
  Lock,
  LockOpen,
  Plug,
  Power,
  Radio,
  Shield,
  Speaker,
  Thermometer,
  Tv,
  Warehouse,
  WifiOff,
  type LucideIcon,
} from "lucide-react";
import type { CSSProperties } from "react";

import type { HomeEntity } from "@/api/home";
import { cn } from "@/utils/cn";

import { colourOf } from "./colour";
import { isDead, isEntrance, isZone, lit, matters, shut } from "./kinds";

/** Each device's icon, and the round it sits in. */

const ICONS: Record<string, LucideIcon> = {
  switch: Plug, input_boolean: Power, fan: Fan, cover: Blinds, climate: Thermometer, vacuum: Bot, humidifier: Droplets, valve: Droplet,
  remote: Power, alarm_control_panel: Shield, water_heater: Thermometer, lawn_mower: Bot, siren: Radio,
};

/** Where a lamp stands, by what it's called: a floor lamp glows from low down, a downlight from the top. */
export function lampPlace(name: string): "floor" | "desk" | "table" | "ceiling" | "" {
  if (/floor|uplight/i.test(name)) return "floor";
  if (/desk|study lamp/i.test(name)) return "desk";
  if (/ceiling|downlight|pendant|overhead|main light/i.test(name)) return "ceiling";
  if (/lamp|table|bedside|night ?light/i.test(name)) return "table";
  return "";
}
const LAMPS: Record<string, LucideIcon> = { floor: LampFloor, desk: LampDesk, table: Lamp, ceiling: LampCeiling };

export function iconOf(e: HomeEntity): LucideIcon {
  if (e.domain === "scene" || e.domain === "script") return sceneIcon(e.name);
  if (e.domain === "light") return LAMPS[lampPlace(e.name)] ?? Lightbulb;
  if (e.domain === "media_player") return e.cls === "tv" || e.cls === "receiver" ? Tv : Speaker;
  if (e.domain === "climate") return isZone(e) ? AirVent : Thermometer;
  if (e.domain === "lock") return shut(e) === false ? LockOpen : Lock;
  if (isEntrance(e)) return e.cls === "garage" || (e.cls !== "gate" && /garage/i.test(e.name)) ? Warehouse : shut(e) === false ? DoorOpen : DoorClosed;
  if (e.cls === "temperature") return Thermometer;
  if (e.cls === "humidity" || e.cls === "moisture") return Droplets;
  if (e.cls === "battery") return BatteryMedium;
  if (["door", "window", "opening", "garage_door"].includes(e.cls ?? "")) return e.state === "on" ? DoorOpen : DoorClosed;
  if (e.cls === "motion" || e.cls === "occupancy" || e.cls === "presence") return Activity;
  return ICONS[e.domain] ?? Radio;
}

/** A scene's icon, by what it's called; sparkles for any other. */
export function sceneIcon(name: string): LucideIcon {
  if (/night|sleep|bed ?time/i.test(name) && !/movie|date/i.test(name)) return Moon;
  if (/movie|film|cinema|\btv\b/i.test(name)) return Clapperboard;
  if (/morning|wake|sunrise/i.test(name)) return Sunrise;
  if (/dinner|dining|meal|breakfast|lunch|cook/i.test(name)) return Utensils;
  if (/\bout\b|away|leav/i.test(name)) return LogOut;
  if (/party|disco/i.test(name)) return PartyPopper;
  if (/read|study|focus/i.test(name)) return BookOpen;
  return Sparkles;
}

export function Round({ e, heat, size = 18 }: { e: HomeEntity; /** An air con's zone is the colour of its unit. */ heat?: boolean; size?: number }) {
  const dead = isDead(e);
  const on = lit(e) && !dead;
  const Icon = dead ? WifiOff : iconOf(e);
  let style: CSSProperties | undefined;
  if (on && e.domain === "light") style = { "--ib": colourOf(e), "--ink": "#3E2A0C" } as CSSProperties;
  if (on && e.domain === "climate") {
    const kind = heat ?? e.state === "heat" ? "heat" : "cool";
    style = { "--ib": `var(--hm-${kind}-bg)`, "--ink": `var(--hm-${kind})` } as CSSProperties;
  }
  const warn = (dead && matters(e)) || (on && (e.domain === "lock" || isEntrance(e) || ["moisture", "smoke", "gas", "carbon_monoxide"].includes(e.cls ?? "")));
  return <span className={cn("hm-ic", on && "on", warn && "warn")} style={style}><Icon width={size} height={size} aria-hidden /></span>;
}

export const Eq = () => <span className="hm-eq" aria-hidden><i /><i /><i /></span>;
