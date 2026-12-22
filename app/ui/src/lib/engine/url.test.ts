import { describe, expect, it } from "vitest";
import { resolveEngineUrl } from "./url";

const loc = (search: string) => ({ search }) as Location;

describe("resolveEngineUrl", () => {
  it("prefers the shell's injected address, then ?engine=", () => {
    expect(resolveEngineUrl({ __PP_ENGINE__: { url: "ws://shell" }, location: loc("?engine=ws://q") })).toBe("ws://shell");
    expect(resolveEngineUrl({ location: loc("?engine=ws://q") })).toBe("ws://q");
  });
});
