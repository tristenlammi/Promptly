import { describe, expect, it } from "vitest";
import type { Thread } from "@/protocol";
import { entryTitle, groupOf, overview, wantsYou } from "./model";

let n = 0;
function thread(patch: Partial<Thread>): Thread {
  n++;
  return {
    id: `t${n}`,
    project_id: "p1",
    title: `Thread ${n}`,
    status: "idle",
    provider_id: "fake",
    model: null,
    effort: null,
    mode: "build",
    access: "supervised",
    workspace: { kind: "local", path: "/work/p1", branch: "main", base_branch: null },
    created_at: n,
    updated_at: n,
    archived: false,
    unread: false,
    usage: null,
    preview: null,
    side_of: null,
    goal: null,
    helper: null,
    ...patch,
  } as Thread;
}

const copy = { kind: "worktree", path: "/data/worktrees/a", branch: "writer-1", base_branch: "main" } as Thread["workspace"];

describe("the project overview", () => {
  it("puts each thing in the group that says what it needs", () => {
    const main = thread({ id: "main", title: "Main" });
    const helper = (patch: Partial<Thread>, merged_at: number | null = null) => thread({ helper: { of: "main", name: "writer", task: "write it", merged_at, review: "none", in_review: false }, ...patch });
    expect(groupOf(thread({ status: "needs_you" }), null)).toBe("needs_you");
    expect(groupOf(thread({ status: "running" }), null)).toBe("working");
    expect(groupOf(thread({ status: "failed" }), null)).toBe("failed");
    expect(groupOf(thread({ unread: true }), null)).toBe("unread");
    expect(groupOf(thread({}), null)).toBe("idle");
    // A helper that finished in its own copy waits to be merged; once merged it is done.
    expect(groupOf(helper({ workspace: copy, preview: "Done." }), main)).toBe("ready");
    expect(groupOf(helper({ workspace: copy, preview: "Done." }, 5), main)).toBe("done");
    // One that worked in the leader's folder has nothing to merge, and one that has said nothing has nothing to bring in.
    expect(groupOf(helper({ preview: "Done." }), main)).toBe("done");
    expect(groupOf(helper({ workspace: copy }), main)).toBe("done");
    // What waits for the person comes before all of that.
    expect(groupOf(helper({ workspace: copy, preview: "x", status: "needs_you" }), main)).toBe("needs_you");
  });

  it("lists one project's threads, newest first, without archived ones or answered side questions", () => {
    const main = thread({ id: "m", title: "Main", updated_at: 10 });
    const older = thread({ title: "Older", updated_at: 5 });
    const other = thread({ project_id: "p2" });
    const gone = thread({ archived: true });
    const sideDone = thread({ side_of: "m" });
    const sideAsking = thread({ side_of: "m", status: "needs_you" });
    const ready = thread({ title: "writer: Due dates", helper: { of: "m", name: "writer", task: "t", merged_at: null, review: "none", in_review: false }, workspace: copy, preview: "Done." });
    const ofArchived = thread({ helper: { of: gone.id, name: "writer", task: "t", merged_at: null, review: "none", in_review: false }, workspace: copy, preview: "Done." });
    const groups = overview([older, main, other, gone, sideDone, sideAsking, ready, ofArchived], "p1");
    expect(groups.idle.map((e) => e.thread.title)).toEqual(["Main", "Older"]);
    expect(groups.needs_you.map((e) => e.thread.id)).toEqual([sideAsking.id]);
    expect(groups.ready.map((e) => e.thread.id)).toEqual([ready.id]);
    expect(groups.ready[0]!.parent?.id).toBe("m");
    expect(groups.ready[0]!.ownCopy).toBe(true);
    expect(wantsYou(groups)).toBe(2);
    // By its work: two helpers can share a name.
    expect(entryTitle(groups.ready[0]!)).toBe("Due dates");
    expect(entryTitle(groups.needs_you[0]!)).toBe("Side question");
  });
});
