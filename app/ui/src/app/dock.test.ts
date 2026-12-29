import { describe, expect, it } from "vitest";
import type { Project } from "@/protocol";
import type { Organising } from "@/stores/organising";
import { dockProjects } from "./dockPrefs";

const project = (id: string, created: number, opened: number) => ({ id, name: id, created_at: created, last_opened_at: opened }) as Project;
const ALL = [project("a", 1, 50), project("b", 2, 90), project("c", 3, 70), project("d", 4, 10), project("e", 5, 80)];
const kept = (to: Partial<Organising> = {}) => ({ pinned: {}, archived: {}, ...to }) as Organising;
const ids = (ps: Project[]) => ps.map((p) => p.id).join("");

describe("the projects in the dock", () => {
  it("are those used last, and keep their order when another is opened", () => {
    expect(ids(dockProjects(ALL, kept(), null, 3))).toBe("bce");
    const later = ALL.map((p) => (p.id === "c" ? { ...p, last_opened_at: 100 } : p));
    expect(ids(dockProjects(later, kept(), "c", 3))).toBe("bce");
  });

  it("begin with the pinned ones, and leave out what is archived", () => {
    expect(ids(dockProjects(ALL, kept({ pinned: { d: 1 }, archived: { b: 1 } } as never), null, 3))).toBe("dce");
  });

  it("have the open one too, in the last place", () => {
    expect(ids(dockProjects(ALL, kept(), "a", 3))).toBe("bca");
    expect(ids(dockProjects(ALL, kept({ archived: { a: 1 } } as never), "a", 3))).toBe("bca");
  });
});
