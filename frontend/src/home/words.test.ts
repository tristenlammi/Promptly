import { describe, expect, it } from "vitest";

import type { HomeEntity } from "@/api/home";

import { stateWords } from "./words";

const entity = (over: Partial<HomeEntity>): HomeEntity => ({ id: "light.a", box_id: "b1", domain: "light", name: "A", state: "on", online: true, can_switch: true, careful: false, ...over });

describe("what Home says", () => {
  it("keeps the last word of a home that can't be reached, and promises nothing about a door", () => {
    const at = (over: object) => stateWords({ id: "x", box_id: "b", domain: "light", name: "x", state: "on", online: false, ...over } as HomeEntity);
    expect(at({ bri: 60 })).toBe("60%");
    expect(at({ domain: "lock", state: "locked" })).toBe("Was locked");
    expect(at({ domain: "lock", state: "unavailable" })).toBe("Not answering");
  });

  it("never says whether a door that's wired as a switch is open", () => {
    const relay = entity({ id: "switch.garage", domain: "switch", name: "Garage", careful: true, door: true });
    expect(stateWords({ ...relay, state: "on" })).toBe(stateWords({ ...relay, state: "off" }));
    expect(stateWords(relay)).not.toMatch(/^(On|Off|Open|Closed)$/);
    expect(stateWords({ ...relay, online: false })).not.toMatch(/^Was/);
  });

  it("calls an idle speaker not playing, not off", () => {
    const speaker = entity({ id: "media_player.kitchen", domain: "media_player", name: "Kitchen Speaker", can_switch: false });
    expect(stateWords({ ...speaker, state: "off" })).toBe("Not playing");
    expect(stateWords({ ...speaker, state: "idle" })).toBe("Not playing");
    expect(stateWords({ ...speaker, state: "playing", x: { title: "Morning Mix" } })).toBe("Morning Mix");
    expect(stateWords({ ...speaker, state: "paused" })).toBe("Paused");
    expect(stateWords({ ...speaker, state: "unavailable" })).toBe("Not answering");
  });
});

