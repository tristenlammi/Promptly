import type { ComponentType, LazyExoticComponent } from "react";

import { lazyWithRetry } from "@/utils/lazyWithRetry";

type Pages = Record<string, ComponentType | LazyExoticComponent<ComponentType>>;

/** One page of a file, loaded when it is first opened. */
const from =
  <M extends Record<string, unknown>>(file: () => Promise<M>, id: string) =>
  (name: { [K in keyof M]: M[K] extends ComponentType<never> ? K : never }[keyof M] & string) =>
    lazyWithRetry(async () => ({ default: (await file())[name] as ComponentType }), `settings-${id}-${name}`);

const you = from(() => import("./You"), "you");
const safe = from(() => import("./Safe"), "safe");
const voice = from(() => import("./Voice"), "voice");
const apps = from(() => import("./Apps"), "apps");
const desktop = from(() => import("./Desktop"), "desktop");
const server = from(() => import("./server/pages"), "server");

/** ``<section>/<page>`` of ``all.ts``: what stands there. */
export const PAGES: Pages = {
  "you/": you("You"),
  "you/about": you("About"),
  "you/memory": from(() => import("./Memory"), "memory")("Memory"),
  "you/units": you("Language"),
  "you/body": you("Body"),
  "you/data": you("YourData"),
  "you/usage": from(() => import("@/components/account/UsagePanel"), "usage")("UsagePanel"),
  "you/blocked": you("Blocked"),
  "look/": from(() => import("./Look"), "look")("Look"),
  "notifications/": from(() => import("./Notifications"), "notifications")("Notifications"),
  "apps/": apps("Apps"),
  "apps/chats": apps("Chats"),
  "apps/talk": voice("Talk"),
  "apps/calls": voice("Calls"),
  "browser/": desktop("Browser"),
  "projects/": desktop("Projects"),
  "safe/": safe("Safe"),
  "safe/devices": safe("Devices"),
  "safe/activity": safe("Activity"),
  "server/": server("Setup"),
  "server/people": server("People"),
  "server/groups": server("Groups"),
  "server/signing-in": server("SigningIn"),
  "server/limits": server("Limits"),
  "server/models": server("Models"),
  "server/search": server("Search"),
  "server/connectors": server("Connectors"),
  "server/costs": server("Costs"),
  "server/calls": server("Calls"),
  "server/talk": server("Talk"),
  "server/rooms": server("Rooms"),
  "server/porch": server("Porch"),
  "server/forms": server("Forms"),
  "server/passwords": server("Passwords"),
  "server/home": server("Home"),
  "server/maps": server("Maps"),
  "server/address": server("Address"),
  "server/storage": server("Storage"),
  "server/backups": server("Backups"),
  "server/log": server("Log"),
  "server/changes": server("Changes"),
  "server/feedback": server("Feedback"),
};
