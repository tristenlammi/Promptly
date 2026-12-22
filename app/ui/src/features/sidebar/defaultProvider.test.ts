import { describe, expect, it } from "vitest";
import type { ProviderInfo } from "@/protocol";
import { defaultProviderId } from "./defaultProvider";

const provider = (id: string, over: Partial<ProviderInfo> = {}): ProviderInfo =>
  ({
    id,
    name: id,
    installed: true,
    problem: null,
    auth: { status: "signed_in", account: null, plan: null },
    ...over,
  }) as ProviderInfo;

const claude = provider("claude");
const codex = provider("codex");
const demo = provider("fake");
const signedOut = provider("opencode", { auth: { status: "signed_out", account: null, plan: null } });
const missing = provider("copilot", { installed: false });
const thread = (provider_id: string, created_at: number) => ({ provider_id, created_at });

describe("defaultProviderId", () => {
  it("is the project's own choice first, then the app's, when they can be used", () => {
    const providers = [claude, codex, demo];
    expect(defaultProviderId({ providers, projectDefault: "codex", settingsDefault: "claude", threads: [] })).toBe("codex");
    expect(defaultProviderId({ providers, projectDefault: null, settingsDefault: "claude", threads: [] })).toBe("claude");
  });

  it("lets the person's own choice be the demo agent", () => {
    expect(defaultProviderId({ providers: [claude, demo], settingsDefault: "fake", threads: [] })).toBe("fake");
  });

  it("skips a choice that cannot be used (not installed, signed out) and falls to the latest thread's agent", () => {
    const providers = [claude, codex, signedOut, missing];
    const threads = [thread("claude", 10), thread("codex", 30), thread("claude", 20)];
    expect(defaultProviderId({ providers, projectDefault: "copilot", settingsDefault: "opencode", threads })).toBe("codex");
  });

  it("is none when nothing is chosen and no earlier thread tells: the person picks, even with one real agent", () => {
    expect(defaultProviderId({ providers: [claude], threads: [] })).toBeNull();
    expect(defaultProviderId({ providers: [claude, codex, demo], threads: [] })).toBeNull();
  });

  it("is none when the latest thread's agent can no longer be used", () => {
    expect(defaultProviderId({ providers: [claude, signedOut], threads: [thread("opencode", 5)] })).toBeNull();
  });

  it("never lets the demo agent be found by the latest thread while a real agent is ready", () => {
    expect(defaultProviderId({ providers: [claude, demo], threads: [thread("fake", 5)] })).toBeNull();
  });

  it("takes the demo agent when it is the only one ready", () => {
    expect(defaultProviderId({ providers: [demo, signedOut, missing], threads: [] })).toBe("fake");
    expect(defaultProviderId({ providers: [demo], threads: [thread("fake", 1)] })).toBe("fake");
  });

  it("is none with no agents at all", () => {
    expect(defaultProviderId({ providers: [], threads: [] })).toBeNull();
  });
});
