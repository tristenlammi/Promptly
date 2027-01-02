// In the desktop app's own browser (`--app` builds): asking the app for what its web view doesn't
// give an extension. Tabs, windows of its own, Windows Hello and the computer being locked are the
// app's. A hidden page of ours (bridge.ts) passes each question on; the app hears no other page.
import type { Given, News } from "./kin";
import { APP_BUILD, ext } from "./rpc";

export type HelloReply = { ok: boolean; available?: boolean; enabled?: boolean; secret?: string; error?: string; cancelled?: boolean };

export type ToApp =
  /** The Promptly this app is connected to, such as https://home.example, and who is signed in
   *  there (`user`, missing when it can't say). */
  | { t: "app:server" }
  /** Lets this browser in at the server, where the person is signed in to Promptly in this app. */
  | { t: "app:approve"; code: string }
  /** A tab in front, or one of the vault's own screens. Says which tab it is. */
  | { t: "app:open"; url: string }
  /** `keep`: as it was left. `close`: a tab that has done what it was opened for. */
  | { t: "app:panel"; what: "site" | "vault" | null; keep?: boolean; close?: number }
  /** Asks the person about a passkey, over the page that wants it. False if that page isn't in sight. */
  | { t: "app:passkey"; id: string; origin: string }
  | { t: "app:passkey-done"; id: string }
  /** How high the panel is, or as high as it usually is. */
  | { t: "app:size"; h?: number }
  | { t: "app:hello"; do: "status" | "enable" | "unlock" | "verify" | "disable"; secret?: string; message?: string }
  | { t: "app:badge"; url: string; text: string }
  | { t: "app:locked"; on: boolean }
  /** Profiles (kin.ts): what this one offers, and the vault as another copy has it. `from`: that one. */
  | { t: "app:kin"; from?: number }
  | { t: "app:kin-here"; id: number; kin: Given | null }
  | { t: "app:kin-news"; news: News }
  /** The key for tabs between the person's devices (core/tablink.ts), which the app keeps while
   *  the vault is locked. `key: null`: this browser isn't connected any more. */
  | { t: "app:tabs-key"; key: string | null; scope?: string; device?: string }
  /** A tab that came the older way, from a browser with the extension. */
  | { t: "app:tab-came"; id: string; url: string; title: string; from: string };

/** The parts of the extension that may ask. Never a page of a site, nor what we draw inside one. */
/** In WebKit the background is a page that it makes itself. */
const MAY_ASK = ["/background.js", "/_generated_background_page.html", "/popup.html", "/vault.html", "/passkey.html"];

export function mayAsk(sender: chrome.runtime.MessageSender): boolean {
  if (sender.id !== ext.runtime.id || !sender.url?.startsWith(ext.runtime.getURL(""))) return false;
  return MAY_ASK.includes(new URL(sender.url).pathname);
}

export async function toApp<T = unknown>(m: ToApp): Promise<T> {
  if (!APP_BUILD) throw new Error("Only in the Promptly app");
  const r = (await ext.runtime.sendMessage(m)) as { ok: boolean; r?: T; error?: string } | undefined;
  if (!r?.ok) throw new Error(r?.error ?? "The app didn't answer");
  return r.r as T;
}

/** What the app tells the background, through the same page. */
export type FromApp =
  /** The computer was locked, or is going to sleep. */
  | { t: "pcLocked" }
  /** The person closed the question about a passkey without answering. */
  | { t: "pkClosed"; id: string }
  | { t: "appCommand"; command: "fill-last" | "open-menu" | "generate"; url: string }
  /** Another profile's copy asks for the vault. */
  | { t: "kinAsk"; id: number }
  | { t: "kinNews"; from: number; news: News }
  | { t: "vaultScope"; scope: unknown }
  /** The app has only now begun to listen, and wants to know how things stand. */
  | { t: "appReady" };

export const FROM_APP: readonly string[] = ["pcLocked", "pkClosed", "appCommand", "appReady", "kinAsk", "kinNews", "vaultScope"];
