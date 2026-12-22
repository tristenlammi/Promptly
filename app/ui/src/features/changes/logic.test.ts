import { describe, expect, it } from "vitest";
import type { FileDiff, Turn } from "@/protocol";
import { parseCached, patchSides } from "@/components/ui/diff/colours";
import { composeNotesMessage, describeLines, type Note } from "./notes";
import { linePieces } from "@/components/ui/diff/pieces";
import { buildRows, expandGap, lineIdsBetween, pairRows, splitLines, type GapRow, type LineRow, type Row } from "@/components/ui/diff/rows";
import { diffRequest, resolveScope } from "./scope";
import { filterFiles, flatEntries, treeEntries } from "./tree";
import { restorePaths } from "./revert";
import { fileSignature, isViewed, setViewed, useViewedStore, viewedKey } from "./memory";

// A 40-line file where lines 5 and 30 changed: two hunks, unchanged lines between and around.
const FILE = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
const PATCH = [
  "diff --git a/f.ts b/f.ts",
  "index 111..222 100644",
  "--- a/f.ts",
  "+++ b/f.ts",
  "@@ -2,7 +2,7 @@ function top() {",
  " line 2",
  " line 3",
  " line 4",
  "-old 5",
  "+line 5",
  " line 6",
  " line 7",
  " line 8",
  "@@ -27,7 +27,7 @@ function bottom() {",
  " line 27",
  " line 28",
  " line 29",
  "-old 30",
  "+line 30",
  " line 31",
  " line 32",
  " line 33",
  "",
].join("\n");

const gaps = (rows: Row[]) => rows.filter((r): r is GapRow => r.type === "gap");
const lines = (rows: Row[]) => rows.filter((r): r is LineRow => r.type === "line");

describe("folded unchanged regions", () => {
  const parsed = parseCached(PATCH);

  it("folds before the first hunk, between hunks, and (once the file is read) after the last", () => {
    const rows = buildRows(parsed, { fileLines: null, canExpand: true, expanded: {} });
    const g = gaps(rows);
    expect(g.map((x) => [x.key, x.hidden, x.newStart, x.position])).toEqual([
      ["h0", 1, 1, "start"],
      ["h1", 18, 9, "middle"],
      ["end", null, 34, "end"],
    ]);
    expect(g[1]!.header).toBe("function bottom() {");
    const withFile = buildRows(parsed, { fileLines: FILE, canExpand: true, expanded: {} });
    expect(gaps(withFile).find((x) => x.key === "end")!.hidden).toBe(7);
  });

  it("opens a fold from above and from below, with the file's own lines and numbers", () => {
    let exp = expandGap({}, "h1", "down", 5);
    exp = expandGap(exp, "h1", "up", 3);
    const rows = buildRows(parsed, { fileLines: FILE, canExpand: true, expanded: exp });
    const g = gaps(rows).find((x) => x.key === "h1")!;
    expect(g.hidden).toBe(10);
    expect(g.newStart).toBe(14);
    const revealed = lines(rows).filter((l) => l.src === "file");
    expect(revealed.map((l) => l.newNo)).toEqual([9, 10, 11, 12, 13, 24, 25, 26]);
    expect(revealed[0]!.text).toBe("line 9");
    expect(revealed[0]!.oldNo).toBe(9);
  });

  it("removes a fold once it is fully open, and never opens without the file", () => {
    const all = buildRows(parsed, { fileLines: FILE, canExpand: true, expanded: expandGap({}, "h1", "all") });
    expect(gaps(all).some((x) => x.key === "h1")).toBe(false);
    const noFile = buildRows(parsed, { fileLines: null, canExpand: true, expanded: expandGap({}, "h1", "all") });
    expect(gaps(noFile).find((x) => x.key === "h1")!.hidden).toBe(18);
  });

  it("does not offer the end of a file it cannot read", () => {
    const rows = buildRows(parsed, { fileLines: null, canExpand: false, expanded: {} });
    expect(gaps(rows).map((g) => g.key)).toEqual(["h0", "h1"]);
    expect(gaps(rows).every((g) => !g.expandable)).toBe(true);
  });

  it("folds a long unchanged run inside a hunk, keeping three lines at each end, and opens it from the patch", () => {
    const body = Array.from({ length: 20 }, (_, i) => ` same ${i + 1}`);
    const p = ["@@ -1,22 +1,22 @@", "-a", "+b", ...body, "-c", "+d", ""].join("\n");
    const parsedLong = parseCached(p);
    const rows = buildRows(parsedLong, { fileLines: null, canExpand: false, expanded: {} });
    const g = gaps(rows)[0]!;
    expect(g.hidden).toBe(14);
    expect(g.expandable).toBe(true);
    const opened = buildRows(parsedLong, { fileLines: null, canExpand: false, expanded: expandGap({}, g.key, "all") });
    expect(gaps(opened)).toHaveLength(0);
    expect(lines(opened).map((l) => l.text)).toContain("same 10");
  });

  it("handles a new file (no fold before it, none after)", () => {
    const p = "new file mode 100644\n--- /dev/null\n+++ b/n.ts\n@@ -0,0 +1,2 @@\n+a\n+b\n";
    const rows = buildRows(parseCached(p), { fileLines: null, canExpand: false, expanded: {} });
    expect(rows.map((r) => r.type)).toEqual(["line", "line"]);
    expect(lines(rows).map((l) => l.id)).toEqual(["n1", "n2"]);
  });

  it("draws none of git's file header as code", () => {
    const rows = buildRows(parseCached("diff --git a/x b/x\nnew file mode 100644\nindex 0000000..e69de29\n--- /dev/null\n+++ b/x\n@@ -0,0 +1 @@\n+x\n"), { fileLines: null, canExpand: false, expanded: {} });
    expect(lines(rows).map((l) => l.text)).toEqual(["x"]);
  });

  it("splits text into lines like a diff counts them", () => {
    expect(splitLines("a\r\nb\n")).toEqual(["a", "b"]);
  });
});

describe("side-by-side pairing", () => {
  it("pairs removed runs with the added runs after them, unchanged lines on both sides", () => {
    const p = ["@@ -1,5 +1,4 @@", " keep", "-a", "-b", "-c", "+A", "+B", " end", "+tail", ""].join("\n");
    const split = pairRows(buildRows(parseCached(p), { fileLines: null, canExpand: false, expanded: {} }));
    const view = split.map((r) => (r.type === "pair" ? [r.left?.text ?? null, r.right?.text ?? null] : r.row.type));
    expect(view).toEqual([
      ["keep", "keep"],
      ["a", "A"],
      ["b", "B"],
      ["c", null],
      ["end", "end"],
      [null, "tail"],
    ]);
  });

  it("keeps folds as full-width rows", () => {
    const split = pairRows(buildRows(parseCached(PATCH), { fileLines: null, canExpand: true, expanded: {} }));
    expect(split.filter((r) => r.type === "full")).toHaveLength(3);
  });
});

describe("line pieces", () => {
  it("cuts at both token and word-mark edges", () => {
    const pieces = linePieces(
      "const a = 1",
      [{ content: "const", htmlStyle: { k: 1 } }, { content: " a = ", htmlStyle: { k: 2 } }, { content: "1", htmlStyle: { k: 3 } }],
      [
        { text: "const a", changed: false },
        { text: " = 1", changed: true },
      ],
    );
    expect(pieces.map((p) => [p.text, p.changed])).toEqual([
      ["const", false],
      [" a", false],
      [" = ", true],
      ["1", true],
    ]);
  });

  it("ignores tokens that don't spell the line", () => {
    expect(linePieces("abc", [{ content: "xyz" }], undefined)).toEqual([{ text: "abc", changed: false }]);
  });

  it("maps each patch line to its side's text", () => {
    const s = patchSides(parseCached("@@ -1,2 +1,2 @@\n a\n-b\n+c\n"));
    expect(s.oldText).toBe("a\nb");
    expect(s.newText).toBe("a\nc");
    expect([...s.oldIdx]).toEqual([-1, 0, 1, -1]);
    expect([...s.newIdx]).toEqual([-1, 0, -1, 1]);
  });
});

describe("notes", () => {
  const rows = buildRows(parseCached(PATCH), { fileLines: null, canExpand: true, expanded: {} });

  it("describes and quotes the selected lines", () => {
    const ids = lineIdsBetween(rows, "o5", "n6");
    expect(ids).toEqual(["o5", "n5", "n6"]);
    const sel = lines(rows).filter((l) => ids.includes(l.id));
    const d = describeLines(sel);
    expect(d.where).toBe("lines 5–6");
    expect(d.quoted).toEqual(["-old 5", "+line 5", " line 6"]);
    expect(d.line).toBe(5);
    expect(describeLines(lines(rows).filter((l) => l.id === "o30")).where).toBe("removed line 30");
  });

  it("composes one message with each note's file, lines, quote and text", () => {
    const notes: Note[] = [
      { id: "1", path: "src/a.ts", lineIds: ["n5"], where: "line 5", quoted: ["+line 5"], line: 5, text: "Rename this." },
      { id: "2", path: "src/b.md", lineIds: [], where: "", quoted: ["+use ```code```"], line: null, text: "  Shorter, please. " },
    ];
    expect(composeNotesMessage(notes)).toBe(
      [
        "I have 2 notes on your changes. Please address each one:",
        "",
        "1. `src/a.ts`, line 5\n```diff\n+line 5\n```\nRename this.",
        "",
        "2. `src/b.md`\n````diff\n+use ```code```\n````\nShorter, please.",
      ].join("\n"),
    );
  });
});

describe("scopes", () => {
  const turn = (id: string, before: string | null, after: string | null): Turn => ({
    id,
    thread_id: "t",
    status: after ? "completed" : "running",
    started_at: 0,
    completed_at: null,
    checkpoint_before: before,
    checkpoint_after: after,
    usage: null,
    error: null,
  });
  const turns = [turn("a", null, null), turn("b", "cp1", "cp2"), turn("c", "cp3", null)];
  const ws = { kind: "thread", thread_id: "t" } as const;

  it("asks for the right diff for each scope", () => {
    const ctx = { turns, isRepo: true, baseBranch: "main" };
    const thread = resolveScope({ kind: "thread" }, ctx);
    if (thread.source !== "checkpoints") throw new Error("thread");
    expect(diffRequest(thread, "t", ws, { path: null, summaryOnly: true })).toEqual({
      method: "checkpoints.diff",
      params: { thread_id: "t", from: { kind: "checkpoint", id: "cp1" }, to: { kind: "working" }, path: null, summary_only: true },
    });
    expect(thread.revertTo).toBe("cp1");
    expect(thread.revertAllWholeWorkspace).toBe(true);

    const last = resolveScope({ kind: "last" }, ctx);
    expect(last).toMatchObject({ source: "checkpoints", from: "cp3", to: { kind: "working" }, live: true, revertAllWholeWorkspace: false });
    const one = resolveScope({ kind: "turn", turnId: "b" }, ctx);
    expect(one).toMatchObject({ from: "cp1", to: { kind: "checkpoint", id: "cp2" }, live: false, label: "Turn 1", revertTo: "cp1" });

    const head = resolveScope({ kind: "git-head" }, ctx);
    if (head.source !== "git") throw new Error("git");
    expect(diffRequest(head, "t", ws, { path: "x", summaryOnly: false })).toEqual({
      method: "git.diff",
      params: { workspace: ws, against: { kind: "head" }, path: "x", summary_only: false },
    });
    expect(resolveScope({ kind: "git-branch" }, ctx)).toMatchObject({ source: "git", against: { kind: "branch", branch: "main" }, label: "Against main" });
  });

  it("says why a scope can't be shown", () => {
    expect(resolveScope({ kind: "thread" }, { turns: [turn("a", null, null)], isRepo: true, baseBranch: null })).toMatchObject({ reason: "no-checkpoints" });
    expect(resolveScope({ kind: "turn", turnId: "zzz" }, { turns, isRepo: true, baseBranch: null })).toMatchObject({ reason: "turn-gone" });
    expect(resolveScope({ kind: "git-head" }, { turns, isRepo: false, baseBranch: null })).toMatchObject({ reason: "not-repo" });
    expect(resolveScope({ kind: "git-branch" }, { turns, isRepo: true, baseBranch: null })).toMatchObject({ reason: "no-branch" });
  });
});

describe("file list", () => {
  const f = (path: string, extra: Partial<FileDiff> = {}): FileDiff => ({ path, change: "modified", added: 1, removed: 0, binary: false, patch: null, ...extra });
  const files = [f("src/lib/a.ts"), f("src/lib/b.ts", { added: 2 }), f("README.md"), f("src/app/x/y.tsx")];

  it("filters by every word, in the old name too", () => {
    expect(filterFiles(files, "lib b.ts").map((x) => x.path)).toEqual(["src/lib/b.ts"]);
    expect(filterFiles([f("new.ts", { old_path: "legacy/old.ts", change: "renamed" })], "legacy")).toHaveLength(1);
  });

  it("builds a tree with joined single-child folders, folders first, and folds", () => {
    const t = treeEntries(files, new Set());
    expect(t.map((e) => `${e.depth}:${e.type}:${e.type === "dir" ? e.name : e.path}`)).toEqual([
      "0:dir:src",
      "1:dir:app/x",
      "2:file:src/app/x/y.tsx",
      "1:dir:lib",
      "2:file:src/lib/a.ts",
      "2:file:src/lib/b.ts",
      "0:file:README.md",
    ]);
    const lib = t.find((e) => e.type === "dir" && e.name === "lib");
    expect(lib).toMatchObject({ added: 3, count: 2 });
    expect(treeEntries(files, new Set(["src"])).map((e) => e.path)).toEqual(["src", "README.md"]);
    expect(flatEntries(files).map((e) => e.path)).toEqual(["README.md", "src/app/x/y.tsx", "src/lib/a.ts", "src/lib/b.ts"]);
  });

  it("restores a renamed file under both names", () => {
    expect(restorePaths([f("new.ts", { old_path: "old.ts", change: "renamed" }), f("a.ts")])).toEqual(["new.ts", "old.ts", "a.ts"]);
  });
});

describe("viewed ticks", () => {
  it("stay while the file is unchanged and clear when it changes", () => {
    const file: FileDiff = { path: "a.ts", change: "modified", added: 1, removed: 1, binary: false, patch: null };
    const key = viewedKey("t", "thread:cp1", "a.ts");
    setViewed(key, file, true);
    expect(isViewed(useViewedStore.getState().marks, key, file)).toBe(true);
    expect(isViewed(useViewedStore.getState().marks, key, { ...file, added: 2 })).toBe(false);
    expect(fileSignature(file)).not.toBe(fileSignature({ ...file, removed: 5 }));
    setViewed(key, file, false);
    expect(isViewed(useViewedStore.getState().marks, key, file)).toBe(false);
  });
});
