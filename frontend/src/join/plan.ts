import type { OfferKey, SetupStep, StepKey } from "@/api/invites";
import { isAndroidDevice, isIosDevice } from "@/lib/installPrompt";

export type Device = "android" | "iphone" | "computer";

/** A page of the setup, or of what's offered later. */
export type Screen = StepKey | OfferKey;

export function thisDevice(): Device {
  return isIosDevice() ? "iphone" : isAndroidDevice() ? "android" : "computer";
}

/** Where they are: which device, in the app or a page of its browser, and
 *  whether the address is one that browsers trust (https). */
export interface Here {
  device: Device;
  inApp: boolean;
  secure: boolean;
}

/** An iPhone only sends notifications to what's on its Home Screen, and a
 *  plain http page gets none on Android: there the app is worth a page of its
 *  own. Everywhere else the browser will do, and the app can come later. */
export const needsApp = ({ device, inApp, secure }: Here) => !inApp && (device === "iphone" || (device === "android" && !secure));

/** Could they be turned on here at all? Where not, nobody is asked. */
const canNotify = ({ device, inApp, secure }: Here) => (device === "iphone" ? inApp && secure : secure || device === "android");

const fits = (k: StepKey, here: Here) => (k === "app" ? needsApp(here) : k === "notifications" ? canNotify(here) : true);

/**
 * The pages to show here, in order: what hasn't been answered yet. A phone
 * that takes over from a computer (``handedOver``) is asked about itself,
 * whatever was answered on the computer.
 */
export function planFor(steps: SetupStep[], here: Here, handedOver = false): StepKey[] {
  const state = (k: StepKey) => steps.find((s) => s.key === k)?.state;
  const open = (k: StepKey) => state(k) === "todo" || (handedOver && k !== "hi");
  return (["app", "notifications", "hi"] as const).filter((k) => open(k) && fits(k, here));
}

/** How many of these pages were answered before this one opened. */
export function answeredHere(steps: SetupStep[], here: Here): number {
  return steps.filter((s) => s.state !== "todo" && fits(s.key, here)).length;
}

/** What's offered on Today now, if it can be done on this device. */
export function offerFor(offers: OfferKey[], here: Here): OfferKey | undefined {
  return offers.find((k) => (k === "photos" ? here.device !== "computer" : k === "notifications" ? canNotify(here) : here.secure));
}

/** Where a link starting with this address can be opened from. */
export function reachOf(url: string): "anywhere" | "home" | "here" {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  } catch {
    return "anywhere";
  }
  if (host === "localhost" || host === "::1" || host.startsWith("127.") || host.endsWith(".localhost")) return "here";
  const v4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b < 32) || (a === 169 && b === 254)
      ? "home"
      : "anywhere";
  }
  if (/^f[cd][0-9a-f]{2}:|^fe80:/.test(host)) return "home";
  return !host.includes(".") || /\.(local|lan|internal|home|home\.arpa|test)$/.test(host) ? "home" : "anywhere";
}
