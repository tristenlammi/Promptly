import { diffWordsWithSpace } from "diff";

export type DiffLineKind = "add" | "del" | "context" | "hunk" | "meta";

export interface DiffSegment {
  text: string;
  /** Part of the line that changed (word level). */
  changed: boolean;
}

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
  oldNo: number | null;
  newNo: number | null;
  /** Word-level segments, for an added or removed line paired with its counterpart. */
  segments?: DiffSegment[];
  /** The file ends on this line with no newline after it (git's "\ No newline at end of file"). */
  noNewline?: boolean;
}

const MAX_WORD_DIFF_CHARS = 500;
const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * Reads a unified diff of one file into lines with numbers, and marks the words that changed
 * where a run of removed lines is followed by a run of added ones.
 *
 * Only lines inside a hunk (as many as its `@@` header counts) are code. Everything outside
 * one is git's file header (`diff --git`, `index`, `new file mode`, `similarity index`,
 * `rename from`, `--- a/x`, `+++ b/x`, `Binary files … differ`, …) and is left out, so a
 * removed line that happens to start with `--` is still a removed line. Git's
 * `\ No newline at end of file` becomes the `noNewline` flag of the line before it.
 */
export function parsePatch(patch: string): DiffLine[] {
  const raw = patch.replace(/\r\n/g, "\n").split("\n");
  if (raw[raw.length - 1] === "") raw.pop();
  // Lines with no hunk header and no file header (a hand-made snippet): one hunk from line 1.
  const headerless = raw.length > 0 && !raw.some((l) => HUNK_RE.test(l) || GIT_HEADER_RE.test(l));
  return parseLines(raw, headerless);
}

/** A line of git's file header (what comes before a file's first hunk). */
const GIT_HEADER_RE =
  /^(diff |index |--- |\+\+\+ |new file mode|deleted file mode|old mode|new mode|similarity index|dissimilarity index|rename (from|to) |copy (from|to) |Binary files )/;

function parseLines(raw: string[], headerless: boolean): DiffLine[] {
  const out: DiffLine[] = [];
  let oldNo = headerless ? 1 : 0;
  let newNo = headerless ? 1 : 0;
  // Lines still to come in the current hunk, per side. Both 0: outside a hunk.
  let oldLeft = headerless ? Infinity : 0;
  let newLeft = headerless ? Infinity : 0;
  for (const line of raw) {
    if (line.startsWith("\\")) {
      const prev = out[out.length - 1];
      if (prev && (prev.kind === "add" || prev.kind === "del" || prev.kind === "context")) prev.noNewline = true;
      continue;
    }
    // Inside a hunk while its counts last; after that, lines that are not a header still
    // belong to it (a hunk whose header counted short), anything else starts the next file.
    const sawHunk = out.length > 0;
    const inHunk = oldLeft > 0 || newLeft > 0 || (sawHunk && !GIT_HEADER_RE.test(line) && !HUNK_RE.test(line));
    if (!inHunk) {
      const m = HUNK_RE.exec(line);
      if (!m) continue; // a file header line
      oldNo = Number(m[1]);
      newNo = Number(m[3]);
      oldLeft = m[2] === undefined ? 1 : Number(m[2]);
      newLeft = m[4] === undefined ? 1 : Number(m[4]);
      out.push({ kind: "hunk", text: line, oldNo: null, newNo: null });
      continue;
    }
    if (line.startsWith("+")) {
      out.push({ kind: "add", text: line.slice(1), oldNo: null, newNo: newNo++ });
      newLeft--;
    } else if (line.startsWith("-")) {
      out.push({ kind: "del", text: line.slice(1), oldNo: oldNo++, newNo: null });
      oldLeft--;
    } else if (HUNK_RE.test(line)) {
      // A hunk header where the last one's counts said more lines would come: start over.
      const m = HUNK_RE.exec(line)!;
      oldNo = Number(m[1]);
      newNo = Number(m[3]);
      oldLeft = m[2] === undefined ? 1 : Number(m[2]);
      newLeft = m[4] === undefined ? 1 : Number(m[4]);
      out.push({ kind: "hunk", text: line, oldNo: null, newNo: null });
    } else {
      out.push({ kind: "context", text: line.slice(1), oldNo: oldNo++, newNo: newNo++ });
      oldLeft--;
      newLeft--;
    }
    if (oldLeft < 0) oldLeft = 0;
    if (newLeft < 0) newLeft = 0;
  }
  markWords(out);
  return out;
}

function markWords(lines: DiffLine[]) {
  let i = 0;
  while (i < lines.length) {
    if (lines[i]!.kind !== "del") {
      i++;
      continue;
    }
    const delStart = i;
    while (i < lines.length && lines[i]!.kind === "del") i++;
    const addStart = i;
    while (i < lines.length && lines[i]!.kind === "add") i++;
    const dels = lines.slice(delStart, addStart);
    const adds = lines.slice(addStart, i);
    const pairs = Math.min(dels.length, adds.length);
    for (let k = 0; k < pairs; k++) {
      const d = dels[k]!;
      const a = adds[k]!;
      if (d.text.length > MAX_WORD_DIFF_CHARS || a.text.length > MAX_WORD_DIFF_CHARS) continue;
      const parts = diffWordsWithSpace(d.text, a.text);
      const common = parts.filter((p) => !p.added && !p.removed).reduce((n, p) => n + p.value.length, 0);
      // Lines that share little are shown whole, not as confetti.
      if (common < Math.min(d.text.length, a.text.length) * 0.4) continue;
      d.segments = parts.filter((p) => !p.added).map((p) => ({ text: p.value, changed: !!p.removed }));
      a.segments = parts.filter((p) => !p.removed).map((p) => ({ text: p.value, changed: !!p.added }));
    }
  }
}
