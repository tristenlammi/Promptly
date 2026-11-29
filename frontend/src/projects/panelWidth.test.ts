// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { CHAT_MIN, clampWidth, keyWidth, loadWidth, PANEL_DEFAULT, PANEL_MIN, PANEL_STEP, saveWidth, widestWidth } from "./panelWidth";

afterEach(() => {
  vi.restoreAllMocks();
  try {
    window.localStorage.clear();
  } catch {
    // nothing to clear
  }
});

describe("the right panel's width", () => {
  it("stays between its least and what leaves the conversation room", () => {
    expect(clampWidth(100, 1400)).toBe(PANEL_MIN);
    expect(clampWidth(5000, 1400)).toBe(1400 - CHAT_MIN);
    expect(clampWidth(500.4, 1400)).toBe(500);
    // A page too narrow for both: the panel keeps its least, and the default is never more than fits.
    expect(clampWidth(900, 600)).toBe(PANEL_MIN);
    expect(clampWidth(Number.NaN, 1400)).toBe(PANEL_DEFAULT);
    expect(widestWidth(1600)).toBe(1600 - CHAT_MIN);
  });

  it("moves with the arrow keys, Home and End", () => {
    expect(keyWidth("ArrowLeft", false, 400, 1400)).toBe(400 + PANEL_STEP);
    expect(keyWidth("ArrowRight", true, 400, 1400)).toBe(400 - PANEL_STEP * 4);
    expect(keyWidth("Home", false, 700, 1400)).toBe(PANEL_MIN);
    expect(keyWidth("End", false, 400, 1400)).toBe(1400 - CHAT_MIN);
    expect(keyWidth("a", false, 400, 1400)).toBeNull();
  });

  it("is remembered per person, and storage that fails is no harm", () => {
    expect(loadWidth("u1")).toBeNull();
    saveWidth(512.6, "u1");
    expect(loadWidth("u1")).toBe(513);
    expect(loadWidth("u2")).toBeNull();
    window.localStorage.setItem("promptly.projects.panel-width.u3", "nonsense");
    expect(loadWidth("u3")).toBeNull();
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(loadWidth("u1")).toBeNull();
    expect(() => saveWidth(400, "u1")).not.toThrow();
  });
});
