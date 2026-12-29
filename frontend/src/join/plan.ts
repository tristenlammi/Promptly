import type { SetupStep, StepKey } from "@/api/invites";
import { isAndroidDevice, isIosDevice } from "@/lib/installPrompt";

export type Device = "android" | "iphone" | "computer";

/** A page of the setup: one of the steps, or going on with the phone. */
export type Screen = StepKey | "phone";

export function thisDevice(): Device {
  return isIosDevice() ? "iphone" : isAndroidDevice() ? "android" : "computer";
}

/** Only a phone can do these. */
const ON_A_PHONE: StepKey[] = ["app", "photos"];

/**
 * The pages to show on this device, in order. The first time round, what
 * hasn't been answered; when they come back to it later, what they put off
 * too. A computer offers the phone first, and leaves the phone's own steps
 * for it.
 */
export function planFor(steps: SetupStep[], device: Device, again: boolean): Screen[] {
  const left = steps.filter((s) => s.state === "todo" || (again && s.state === "skipped")).map((s) => s.key);
  if (device !== "computer") return left;
  const phone = left.some((k) => ON_A_PHONE.includes(k));
  return [...(phone ? (["phone"] as const) : []), ...left.filter((k) => !ON_A_PHONE.includes(k))];
}

const WORDS: Record<StepKey, string> = {
  app: "the app",
  photos: "your photos",
  notifications: "notifications",
  passwords: "your passwords",
  calendar: "your calendar",
  hi: "saying hi",
};

/** "the app, your photos and saying hi" */
export function whatIsLeft(steps: SetupStep[]): string {
  const words = steps.filter((s) => s.state !== "done").map((s) => WORDS[s.key]);
  return words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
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
