import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  flushDrafts,
  getDraft,
  MAX_STORED_BYTES,
  MAX_STORED_DRAFTS,
  resetComposerStore,
  setDraftText,
  STORAGE_KEY,
  toStored,
} from "./draftStore";

beforeEach(() => {
  localStorage.clear();
  resetComposerStore();
});
afterEach(() => localStorage.clear());

describe("drafts", () => {
  it("are kept per thread and come back after a restart", () => {
    setDraftText("t-1", "first");
    setDraftText("t-2", "second");
    flushDrafts();
    resetComposerStore();
    expect(getDraft("t-1").text).toBe("first");
    expect(getDraft("t-2").text).toBe("second");
  });

  it("an emptied draft is removed from storage", () => {
    setDraftText("t-1", "x");
    flushDrafts();
    setDraftText("t-1", "");
    flushDrafts();
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual({});
  });

  it(`keeps at most ${MAX_STORED_DRAFTS} threads, the most recent`, () => {
    const stored: Record<string, unknown> = {};
    for (let i = 0; i < MAX_STORED_DRAFTS; i++) stored[`old-${i}`] = { text: `old ${i}`, mentions: [], images: [], at: i };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
    resetComposerStore();
    setDraftText("new", "newest");
    flushDrafts();
    const after = JSON.parse(localStorage.getItem(STORAGE_KEY)!) as Record<string, unknown>;
    expect(Object.keys(after)).toHaveLength(MAX_STORED_DRAFTS);
    expect(after.new).toBeDefined();
    expect(after["old-0"]).toBeUndefined();
  });

  it("cuts a huge draft to 100 KB in storage but keeps it whole in memory", () => {
    const big = "x".repeat(MAX_STORED_BYTES * 2);
    setDraftText("t-big", big);
    flushDrafts();
    const raw = localStorage.getItem(STORAGE_KEY)!;
    const entry = (JSON.parse(raw) as Record<string, { text: string }>)["t-big"]!;
    expect(new TextEncoder().encode(JSON.stringify(entry)).length).toBeLessThanOrEqual(MAX_STORED_BYTES);
    expect(entry.text.length).toBeGreaterThan(MAX_STORED_BYTES * 0.9);
    expect(getDraft("t-big").text).toHaveLength(big.length);
    expect(toStored({ text: "  ", mentions: [], attachments: [] }, 0)).toBeNull();
  });

  it("survives damaged storage", () => {
    localStorage.setItem(STORAGE_KEY, "{not json");
    resetComposerStore();
    expect(getDraft("t-1").text).toBe("");
  });
});
