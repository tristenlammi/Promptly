import { describe, expect, it } from "vitest";

import { BUILT_IN_APPS, CORE_APPS, type NavApp } from "@/items/builtInApps";

import { appAt } from "./dockState";

const added = ["workout", "meals", "budget", "habits", "health", "journal", "mealplan", "contacts", "trip"].map((id) => ({ id, to: `/apps/${id}` }) as NavApp);
const apps = [...CORE_APPS, ...BUILT_IN_APPS, ...added];
const open = (path: string, page: { path: string; app: string } | null = null, of = apps) => appAt(path, page, of)?.id;

describe("which app the dock marks", () => {
  it("is the app itself for every app kept in a file, at either address", () => {
    for (const { id } of added) {
      expect(open(`/apps/${id}/f1`)).toBe(id);
      expect(open("/files/item/f1", { path: "/files/item/f1", app: `/apps/${id}` })).toBe(id);
    }
  });
  it("is nothing for a moment while the page is still finding out, rather than Files", () => {
    expect(open("/files/item/f2")).toBeUndefined();
    expect(open("/files/item/f2", { path: "/files/item/f1", app: "/apps/meals" })).toBeUndefined();
  });
  it("is Files for a file of an app you haven't added", () => {
    expect(open("/files/item/f1", { path: "/files/item/f1", app: "/apps/workout" }, CORE_APPS)).toBe("files");
  });
  it("is Files in Files, and Photos in Photos", () => {
    expect(open("/files")).toBe("files");
    expect(open("/files/f/one", { path: "/files/item/f1", app: "/apps/meals" })).toBe("files");
    expect(open("/files/photos")).toBe("photos");
    expect(open("/chat/one")).toBe("chat");
  });
});
