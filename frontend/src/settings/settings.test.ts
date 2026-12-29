import { expect, test } from "vitest";

import { addressOf, findSettings, movedTo, SECTIONS } from "./all";
import { PAGES } from "./pages";

const sources = Object.entries(
  import.meta.glob(["./**/*.tsx", "/src/components/admin/*.tsx", "/src/components/account/*.tsx", "/src/components/calls/*.tsx", "/src/rtc/ui/VoiceSettings.tsx", "/src/maps/regions/*.tsx", "/src/mail/AdminSearchCard.tsx", "/src/notes/AdminTranscriptionCard.tsx"], {
    query: "?raw",
    import: "default",
    eager: true,
  }) as Record<string, string>,
).filter(([file]) => !file.includes(".test."));
const all = sources.map(([, text]) => text).join("\n");
const everything = SECTIONS.flatMap((s) => s.pages.flatMap((p) => p.settings.map(([at]) => ({ at, to: addressOf(s.id, p.id, at) }))));
const addresses = new Set([...SECTIONS.flatMap((s) => s.pages.map((p) => addressOf(s.id, p.id))), ...everything.map((e) => e.to)]);

test("every page in the list has something on it", () => {
  for (const s of SECTIONS) for (const p of s.pages) expect(PAGES[`${s.id}/${p.id}`], `${s.id}/${p.id}`).toBeDefined();
  expect(Object.keys(PAGES).length).toBe(SECTIONS.flatMap((s) => s.pages).length);
});

test("every setting the search knows stands on a page, once", () => {
  expect(new Set(everything.map((e) => e.at)).size).toBe(everything.length);
  for (const { at } of everything) {
    // Those made from a list: apps, pages of the dock, the rows of Rooms and of the models.
    const made = [
      at.startsWith("app-"),
      at.startsWith("show-") && all.includes("`show-$"),
      at.startsWith("rooms-") && all.includes(`"${at.slice(6).replace(/-/g, "_")}"`),
      at.startsWith("model-") && all.includes(`"${at.slice(6).replace(/-/g, "_")}"`),
    ].some(Boolean);
    expect(made || all.includes(`"${at}"`) || all.includes(`"set-${at}"`), at).toBe(true);
  }
});

/** What could be set before there was one Settings, and where it is now. Nothing may fall off this list. */
const BEFORE: Record<string, string> = {
  // Account
  "profile: picture": "you#picture", "profile: colour": "you#colour",
  "appearance: light, dark, system": "look#light-dark", "appearance: theme": "look#theme", "appearance: own accent, background, panels": "look#own-colours",
  "about: location": "you/about#location", "about: time zone": "you/units#timezone", "about: currency": "you/about#currency",
  "about: units": "you/units#units", "about: time format": "you/units#clock",
  "body: sex": "you/body#body-sex", "body: date of birth": "you/body#body-birth", "body: height": "you/body#body-height", "body: weight unit": "you/body#body-weight-unit", "body: length unit": "you/body#body-length-unit",
  "chat: default model": "apps/chats#default-model", "chat: tools": "apps/chats#tools", "chat: web search": "apps/chats#web-search", "chat: custom instructions": "apps/chats#instructions", "chat: saved prompts": "apps/chats#saved-prompts",
  "memory: mode": "you/memory#memory-mode", "memory: ask about sensitive": "you/memory#memory-ask", "memory: add": "you/memory#memory-add", "memory: list": "you/memory#memory-facts", "memory: tidy": "you/memory#memory-tidy", "memory: instruct": "you/memory#memory-instruct",
  "memory: import": "you/memory#memory-import", "memory: export": "you/memory#memory-export", "memory: clear": "you/memory#memory-clear", "memory: profile": "you/memory#memory-profile", "memory: sources": "you/memory#memory-sources", "memory: older chats": "you/memory#memory-old-chats", "memory: past": "you/memory#memory-old",
  "data: import chats": "you/data#import-chats", "data: export": "you/data#export-chats", "data: files": "you/data#import-files",
  "dock: apps": "look#dock-apps", "dock: names": "look#dock-names", "dock: icons": "look#dock-icons", "dock: workspaces": "apps#show-workspaces", "dock: places": "apps#show-places", "dock: AI tasks": "apps#show-tasks",
  "usage": "you/usage", "blocked people": "you/blocked",
  "voice: test call": "apps/calls#test-call", "voice: echo": "apps/calls#test-call-echo", "voice: microphone": "apps/calls#microphone", "voice: speaker": "apps/calls#speaker", "voice: level": "apps/calls#check-microphone", "voice: camera": "apps/calls#camera", "voice: mode": "apps/calls#input-mode", "voice: key": "apps/calls#talk-key",
  "voice: sounds": "apps/calls#call-sounds", "voice: data saver": "apps/calls#data-saver", "voice: input volume": "apps/calls#input-volume", "voice: output volume": "apps/calls#output-volume", "voice: noise": "apps/calls#noise", "voice: echo cancelling": "apps/calls#echo", "voice: gain": "apps/calls#even-volume", "voice: sensitivity": "apps/calls#sensitivity",
  "voice: release delay": "apps/calls#release-delay", "voice: stream quality": "apps/calls#stream-quality", "voice: stream hint": "apps/calls#stream-hint", "voice: shortcuts": "apps/calls#call-keys",
  "talk: voice": "apps/talk#tts-voice", "talk: speed": "apps/talk#tts-speed", "talk: turns": "apps/talk#talk-turns", "talk: interrupt": "apps/talk#talk-interrupt", "talk: captions": "apps/talk#talk-captions", "talk: save": "apps/talk#talk-save", "talk: locked": "apps/talk#talk-locked", "talk: read me my day": "apps/talk#briefing",
  "devices: computers": "projects#computers", "devices: app passwords": "safe/devices#app-passwords", "devices: vault": "safe/devices#vault-devices",
  "security: password": "safe#password", "security: two-step": "safe#two-step", "security: backup codes": "safe#backup-codes", "security: trusted devices": "safe#trusted-devices", "security: sign out everywhere": "safe#sign-out-everywhere", "privacy: activity": "safe/activity",
  "notifications: this device": "notifications#this-device", "notifications: other devices": "notifications#devices", "notifications: test": "notifications#test", "notifications: what": "notifications#tell-me", "notifications: quiet hours": "notifications#quiet", "notifications: calls in quiet hours": "notifications#quiet-calls", "notifications: weekend": "notifications#quiet-weekend",
  "notifications: daily summary": "notifications#summary", "notifications: all off": "notifications#all",
  // Admin
  setup: "server", users: "server/people", groups: "server/groups", "connections, own and local models": "server/models", "web search providers": "server/search", mcp: "server/connectors", "analytics and prices": "server/costs", console: "server/log", audit: "server/changes", feedback: "server/feedback", storage: "server/storage",
  "model: chat": "server/models#model-default-chat", "model: voice": "server/models#model-voice", "model: images": "server/models#model-image-gen", "model: vision": "server/models#model-vision-relay", "model: research": "server/models#model-research", "model: study": "server/models#model-study", "model: study marking": "server/models#model-study-mark", "model: memory": "server/models#model-memory", "model: photos": "server/models#model-photos-vision", "model: embedding": "server/models#model-embedding",
  "mail by meaning": "server/models#meaning-mail", "notes by meaning": "server/models#meaning-notes", "notes transcription": "server/models#notes-words",
  "address": "server/address#public-address", "smtp: find": "server/address#email-find", "smtp: host": "server/address#email-host", "smtp: port": "server/address#email-port", "smtp: user": "server/address#email-username", "smtp: password": "server/address#email-password", "smtp: from": "server/address#email-from", "smtp: name": "server/address#email-name", "smtp: tls": "server/address#email-tls",
  "mfa for all": "server/signing-in#require-two-step", "sso": "server/signing-in#sso", "sso: issuer": "server/signing-in#sso-issuer", "sso: client": "server/signing-in#sso-client", "sso: secret": "server/signing-in#sso-secret", "sso: back": "server/signing-in#sso-back", "sso: label": "server/signing-in#sso-label", "sso: scopes": "server/signing-in#sso-scopes", "sso: trust": "server/signing-in#sso-trust", "sso: mfa": "server/signing-in#sso-mfa",
  "quota: storage": "server/limits#limit-storage", "quota: upload": "server/limits#limit-upload", "quota: day": "server/limits#limit-day", "quota: month": "server/limits#limit-month", "quota: searches": "server/limits#limit-searches",
  "maps: traffic": "server/maps#maps-traffic", "maps: offline": "server/maps#maps-offline",
  "backups: now": "server/backups#backup-now", "backups: offsite": "server/backups#offsite", "backups: where": "server/backups#offsite-where", "backups: hour": "server/backups#offsite-hour", "backups: trial": "server/backups#offsite-trial",
  "calls: on": "server/calls#calls-on", "calls: who": "server/calls#calls-who", "calls: quality": "server/calls#calls-quality", "calls: people": "server/calls#calls-people",
  "talk: on": "server/talk#talk-on", "talk: who": "server/talk#talk-who", "talk: weather": "server/talk#talk-weather", "talk: slots": "server/talk#talk-slots",
  "rooms: previews": "server/rooms#rooms-link-previews", "rooms: emoji": "server/rooms#rooms-emoji-max-per-space", "rooms: emoji size": "server/rooms#rooms-emoji-max-kb", "rooms: receipts": "server/rooms#rooms-read-receipts", "rooms: notify": "server/rooms#rooms-default-notify", "rooms: voice": "server/rooms#rooms-voice-messages", "rooms: voice length": "server/rooms#rooms-voice-max-seconds",
  "rooms: transcripts": "server/rooms#rooms-voice-transcripts", "rooms: polls": "server/rooms#rooms-polls", "rooms: gifs": "server/rooms#rooms-gif-search", "rooms: gif library": "server/rooms#rooms-gif-library", "rooms: gif rating": "server/rooms#rooms-gif-rating", "rooms: gif key": "server/rooms#rooms-gif-key",
  "porch: on": "server/porch#porch-on", "porch: who": "server/porch#porch-who", "porch: group": "server/porch#porch-everyone", "porch: emoji": "server/porch#porch-emoji", "porch: length": "server/porch#porch-video-length", "porch: size": "server/porch#porch-video-size",
  "forms: link": "server/forms#forms-link", "forms: files": "server/forms#forms-files", "forms: link files": "server/forms#forms-link-files",
  "vault: on": "server/passwords#vault-on", "vault: leaks": "server/passwords#vault-leaks", "vault: preview": "server/passwords#vault-preview", "vault: attachment": "server/passwords#vault-attachment", "vault: memory": "server/passwords#vault-memory", "vault: breach key": "server/passwords#vault-breach-key", "vault: breach rate": "server/passwords#vault-breach-rate",
  "home: on": "server/home#home-on",
};

test("what could be set before can be set now", () => {
  for (const [was, now] of Object.entries(BEFORE)) expect(addresses, was).toContain(`/settings/${now}`);
});

test("the addresses from before lead there", () => {
  const to = (address: string) => {
    const u = new URL(address, "http://x.test");
    return movedTo(u.pathname, u.search, u.hash);
  };
  expect(to("/account")).toBe("/settings");
  expect(to("/account/profile")).toBe("/settings/you");
  expect(to("/account/interface")).toBe("/settings/look#dock-names");
  expect(to("/account/devices")).toBe("/settings/safe/devices");
  expect(to("/account/devices?computer=ABCD-EFGH")).toBe("/settings/projects?computer=ABCD-EFGH");
  expect(to("/account/privacy")).toBe("/settings/safe/activity");
  expect(to("/account/privacy#privacy-statement")).toBe("/settings/safe#privacy-statement");
  expect(to("/account/nonsense")).toBe("/settings");
  expect(to("/admin")).toBe("/settings/server/people");
  expect(to("/admin?tab=setup")).toBe("/settings/server");
  expect(to("/admin?tab=models&part=local")).toBe("/settings/server/models?part=local");
  expect(to("/admin?tab=console&view=errors&source=android")).toBe("/settings/server/log?view=errors&source=android");
  for (const old of ["profile", "appearance", "about", "chat", "memory", "data", "interface", "voice", "usage", "prompts", "notifications", "blocked", "devices", "security", "privacy"]) expect(addresses).toContain(to(`/account/${old}`));
  for (const tab of ["setup", "users", "groups", "models", "connectors", "analytics", "console", "audit", "feedback", "backups", "passwords", "forms", "porch", "storage", "rooms", "calls", "home", "talk", "settings"]) expect(addresses).toContain(to(`/admin?tab=${tab}`));
});

test("one setting is found by its name and by what people call it, the server's only by an admin", () => {
  const names = (q: string, admin = false) => findSettings(q, { admin }).map((f) => f.name);
  expect(names("time zone")[0]).toBe("Time zone");
  expect(names("dark")).toContain("Light or dark");
  expect(names("mfa")).toContain("Two-step verification");
  expect(names("push to talk")).toContain("When you are heard");
  expect(names("tomtom")).toEqual([]);
  expect(names("tomtom", true)).toEqual(["Traffic"]);
  expect(names("backups")).toEqual([]);
  expect(findSettings("home on", { admin: true })[0].to).toBe("/settings/server/home#home-on");
  expect(names("  ")).toEqual([]);
});
