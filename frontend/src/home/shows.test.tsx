import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { Home, HomeEntity } from "@/api/home";
import type { HomeAutomation } from "@/api/homeAutomations";

import { askWords, missingWords } from "./automations/AutomationRow";
import { goneFrom, opensSomething } from "./automations/steps";
import { chosenIn } from "./CardShows";
import { ConnectForm } from "./ConnectForm";
import { openable } from "./homeAssistant";
import { fits, shownIn, warnsAbout } from "./shows";

const e = (over: Partial<HomeEntity>): HomeEntity => ({ id: "light.a", box_id: "b1", domain: "light", name: "Lamp", state: "off", online: true, can_switch: true, careful: false, ...over });
const SHOWS: Home["shows"] = {
  rooms: { k: { temp: null, hum: null, speaker: null, air: null, lights_out: [], chosen: [], several: ["temp"] } },
  home: { temp: null, lights_out: [], doors_out: [], quiet: [], chosen: [], several: [] },
};

describe("choosing what a card shows", () => {
  it("shows the choice at once, and only that one", () => {
    const picked = chosenIn(SHOWS, "k", "temp", "sensor.room");
    expect(picked.rooms.k).toMatchObject({ temp: "sensor.room", chosen: ["temp"], several: [] });
    expect(picked.home).toBe(SHOWS.home);
    expect(chosenIn(SHOWS, "k", "temp", "").rooms.k).toMatchObject({ temp: null, chosen: ["temp"], several: [] }); // "Nothing" is a choice
    expect(chosenIn(SHOWS, "", "quiet", ["lock.a"]).home.quiet).toEqual(["lock.a"]);
    expect(chosenIn(SHOWS, "k", "temp", null)).toBe(SHOWS); // as it comes: the server knows
  });
  it("reads a thermostat's own temperature, and offers it", () => {
    const air = e({ id: "climate.a", domain: "climate", state: "off", x: { cur: 22.04 } });
    expect(fits("temp", air)).toBe(true);
    expect(fits("hum", air)).toBe(false);
    const home = { entities: [air], shows: chosenIn(SHOWS, "k", "temp", air.id) };
    expect(shownIn(home, "k", "temp")).toMatchObject({ says: "22°", silent: false });
    expect(shownIn({ ...home, entities: [] }, "k", "temp")).toMatchObject({ e: null, says: "", silent: true });
  });
  it("warns about locks, doors, alarms and batteries, however a door is wired", () => {
    const kinds = [e({ domain: "lock" }), e({ domain: "switch", door: true, careful: true }), e({ domain: "binary_sensor", cls: "smoke" }), e({ domain: "sensor", cls: "battery" }), e({}), e({ domain: "binary_sensor", cls: "motion" })];
    expect(kinds.map(warnsAbout)).toEqual(["door", "door", "danger", "battery", null, null]);
  });
});

describe("the way to Home Assistant", () => {
  const at = (protocol: string, hostname: string) => ({ protocol, hostname });
  it("opens the address, and the server's own word for itself as the computer this page is from", () => {
    expect(openable("http://192.168.1.20:8123/", at("http:", "nas.test"))).toBe("http://192.168.1.20:8123");
    expect(openable("https://home.example.com/ha/", at("https:", "x"))).toBe("https://home.example.com/ha");
    expect(openable("http://host.docker.internal:8123", at("http:", "nas.test"))).toBe("http://nas.test:8123");
    expect(openable("http://host.docker.internal:8123", at("https:", "promptly.example.com"))).toBeNull();
    expect(openable("javascript:alert(1)", at("http:", "x"))).toBeNull();
    expect(openable("nonsense", at("http:", "x"))).toBeNull();
  });
  it("asks for an address and a token, and says how to make one and which user is safest", () => {
    const html = renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><ConnectForm verb="Connect" onSend={async () => undefined} /></QueryClientProvider>);
    expect(html).toContain("Long-lived access tokens");
    expect(html).toContain("isn&#x27;t an administrator");
    expect(html).toMatch(/<button type="submit"[^>]*disabled=""/);
    expect(html).not.toMatch(/type="password"/); // nothing should offer to save it
    expect(html).toContain("hm-secret");
  });
});

describe("automations and what they need", () => {
  const a = (over: Partial<HomeAutomation>) => ({ id: "a", name: "Let me in", phrases: ["let me in"], enabled: true, steps: 1, opens: false, opening: [], voice: false, missing: [], trigger: { kind: "asked", words: "" }, last: null, can_edit: true, ...over }) as unknown as HomeAutomation;
  it("never says “say this” for one that opens something until that was allowed", () => {
    expect(askWords(a({}))).toBe("Say “let me in”");
    expect(askWords(a({ opens: true }))).toBe("Tap to run it");
    expect(askWords(a({ opens: true, voice: true }))).toBe("Say “let me in”");
  });
  it("names what isn't there any more", () => {
    expect(missingWords(a({}))).toBe("");
    expect(missingWords(a({ missing: ["Hall lamp"] }))).toBe("Hall lamp isn't in this home any more");
    expect(missingWords(a({ missing: ["Hall lamp", "Heater"] }))).toBe("Hall lamp and Heater aren't in this home any more");
    expect(missingWords(a({ missing: ["a", "b", "c"] }))).toBe("3 things it uses aren't in this home any more");
  });
  it("marks a step from another Home Assistant, whatever its device is called here", () => {
    const home = { entities: [e({})], areas: [{ id: "k", name: "Kitchen" }], boxes: [{ id: "b1" }] } as unknown as Home;
    const step = (type: string, data: Record<string, unknown>) => ({ id: "s", type, position: { x: 0, y: 0 }, data });
    expect(goneFrom(step("home.device", { box: "b0", entity: "light.a", name: "Old lamp" }), home)).toBe("Old lamp");
    expect(goneFrom(step("home.device", { box: "b1", entity: "light.a", name: "Lamp" }), home)).toBeNull();
    expect(goneFrom(step("home.lights", { box: "b0", area: "k", name: "Kitchen" }), home)).toBe("Kitchen");
    expect(goneFrom(step("home.lights", { box: "b1", area: "k" }), home)).toBeNull();
    expect(goneFrom(step("flow.delay", { seconds: 5 }), home)).toBeNull();
  });
  it("knows that switching a marked door either way may open it", () => {
    const relay = e({ id: "switch.g", domain: "switch", door: true, careful: true });
    expect(["turn_on", "turn_off", "toggle"].map((x) => opensSomething(relay, x))).toEqual([true, true, true]);
  });
});
