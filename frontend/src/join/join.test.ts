// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { SetupStep, StepKey, StepState } from "@/api/invites";

import { backToJoining, rememberJoining } from "./comeBack";
import { answeredHere, planFor, reachOf, whatIsLeft } from "./plan";
import { forgetTicket, parseTicket, takeTicket } from "./ticket";

const TOKEN = "abcdefghijklmnopqrstuvwxy2";
const steps = (states: Partial<Record<StepKey, StepState>>): SetupStep[] =>
  (["app", "photos", "notifications", "passwords", "calendar", "hi"] as StepKey[]).map((key) => ({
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
    expect(parseTicket(`#phone.${"0f".repeat(16)}`)).toEqual({ kind: "phone", secret: "0f".repeat(16) });
    for (const bad of ["", "#", "#short", "#<script>alert(1)</script>", `#${"a".repeat(200)}`, "#phone.zz"]) {
      expect(parseTicket(bad)).toBeNull();
    }
  });
});

describe("which pages", () => {
  it("on a phone: what hasn't been answered, in order", () => {
    expect(planFor(steps({ app: "skipped" }), "android", false)[0]).toBe("notifications"); // no app: nothing to back up with
    expect(planFor(steps({ app: "skipped" }), "iphone", false)[0]).toBe("photos");
    expect(planFor(steps({ app: "skipped" }), "android", true).slice(0, 2)).toEqual(["app", "photos"]);
    expect(planFor(steps({ app: "done", photos: "skipped" }), "android", false)).toEqual([
      "notifications",
      "passwords",
      "calendar",
      "hi",
    ]);
  });
  it("later on: what was put off too", () => {
    expect(planFor(steps({ app: "done", photos: "skipped", hi: "done" }), "iphone", true)).toEqual([
      "photos",
      "notifications",
      "passwords",
      "calendar",
    ]);
  });
  it("on a computer: the phone first, and its own steps are left for it", () => {
    expect(planFor(steps({}), "computer", false)).toEqual(["phone", "notifications", "passwords", "calendar", "hi"]);
    expect(planFor(steps({ app: "done", photos: "done" }), "computer", false)[0]).toBe("notifications");
  });
  it("counts what was answered before, for the bar", () => {
    const some = steps({ app: "done", photos: "skipped", notifications: "done" });
    expect([answeredHere(some, "android"), answeredHere(some, "computer")]).toEqual([3, 1]);
  });
  it("says what's left in words", () => {
    expect(whatIsLeft(steps({ notifications: "done", passwords: "done", calendar: "done" }))).toBe(
      "the app, your photos and saying hi"
    );
    expect(whatIsLeft(steps({ app: "done", photos: "done", notifications: "done", passwords: "done", calendar: "done" }))).toBe(
      "saying hi"
    );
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
  expect(backToJoining()).toBe("/welcome");
  expect(backToJoining()).toBeNull();
});
