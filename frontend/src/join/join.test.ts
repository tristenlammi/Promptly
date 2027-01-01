// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { SetupStep, StepKey, StepState } from "@/api/invites";

import { backToJoining, rememberJoining } from "./comeBack";
import { answeredHere, offerFor, planFor, reachOf, type Here } from "./plan";
import { forgetTicket, parseTicket, takeTicket } from "./ticket";

const TOKEN = "abcdefghijklmnopqrstuvwxy2";
const steps = (states: Partial<Record<StepKey, StepState>>): SetupStep[] =>
  (["app", "notifications", "hi"] as StepKey[]).map((key) => ({
    key,
    state: states[key] ?? "todo",
  }));

describe("the secret in an invite link", () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => window.history.replaceState(null, "", "/"));

  it("comes out of the address and is kept for this tab until it's used", () => {
    window.history.replaceState(null, "", `/join#${TOKEN}`);
    expect(takeTicket()).toEqual({ kind: "invite", secret: TOKEN });
    expect(window.location.href).not.toContain(TOKEN);
    expect(window.location.pathname).toBe("/join");
    // The phone dropped the page and loaded it again.
    expect(takeTicket()).toEqual({ kind: "invite", secret: TOKEN });
    forgetTicket();
    expect(takeTicket()).toBeNull();
  });

  it("knows an invite from a computer's code, and either from anything else", () => {
    expect(parseTicket(`#${TOKEN.toUpperCase()}`)).toEqual({ kind: "invite", secret: TOKEN });
    expect(parseTicket(`#back.${TOKEN.toUpperCase()}`)).toEqual({ kind: "back", secret: TOKEN });
    expect(parseTicket(`#phone.${"0f".repeat(16)}`)).toEqual({ kind: "phone", secret: "0f".repeat(16) });
    for (const bad of ["", "#", "#short", "#<script>alert(1)</script>", `#${"a".repeat(200)}`, "#phone.zz", "#back.zz", `#back.${TOKEN}<b>`]) {
      expect(parseTicket(bad)).toBeNull();
    }
  });
});

const on = (device: Here["device"], more: Partial<Here> = {}): Here => ({ device, inApp: false, secure: true, ...more });

describe("which pages", () => {
  it("the app only where nothing else can tell them about messages", () => {
    expect(planFor(steps({}), on("iphone"))).toEqual(["app", "hi"]);
    expect(planFor(steps({}), on("iphone", { inApp: true }))).toEqual(["notifications", "hi"]);
    expect(planFor(steps({}), on("android"))).toEqual(["notifications", "hi"]);
    expect(planFor(steps({}), on("android", { secure: false }))).toEqual(["app", "notifications", "hi"]);
    expect(planFor(steps({}), on("computer"))).toEqual(["notifications", "hi"]);
  });
  it("nothing that can't be had at this address", () => {
    expect(planFor(steps({}), on("computer", { secure: false }))).toEqual(["hi"]);
  });
  it("what was answered isn't asked again, except about a phone that takes over", () => {
    const some = steps({ notifications: "done", hi: "skipped" });
    expect(planFor(some, on("computer"))).toEqual([]);
    expect(planFor(some, on("iphone"), true)).toEqual(["app"]);
    expect(planFor(some, on("android"), true)).toEqual(["notifications"]);
  });
  it("counts what was answered before, for the bar", () => {
    const some = steps({ app: "done", notifications: "done" });
    expect([answeredHere(some, on("android", { secure: false })), answeredHere(some, on("computer"))]).toEqual([2, 1]);
  });
});

describe("what Today offers later", () => {
  it("the first one that can be done here", () => {
    expect(offerFor(["photos", "passwords"], on("android"))).toBe("photos");
    expect(offerFor(["photos", "passwords"], on("computer"))).toBe("passwords");
    expect(offerFor(["passwords", "photos"], on("android", { secure: false }))).toBe("photos");
    expect(offerFor(["notifications"], on("iphone"))).toBeUndefined();
    expect(offerFor(["photos"], on("computer"))).toBeUndefined();
  });
});

it("knows where an address can be opened from", () => {
  const at = (u: string) => reachOf(`${u}/join#x`);
  expect([at("https://home.example.org"), at("http://203.0.113.4:8080")]).toEqual(["anywhere", "anywhere"]);
  expect([at("http://nas"), at("http://nas.lan"), at("http://192.168.1.20:8087"), at("http://172.20.0.4")]).toEqual(
    Array(4).fill("home")
  );
  expect([at("http://localhost:8087"), at("http://127.0.0.1")]).toEqual(["here", "here"]);
});

it("comes back from the Passwords page once", () => {
  expect(backToJoining()).toBeNull();
  rememberJoining();
  expect(backToJoining()).toBe("/welcome?for=passwords");
  expect(backToJoining()).toBeNull();
});
