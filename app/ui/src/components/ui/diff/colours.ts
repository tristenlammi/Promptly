import { languageFromPath, tokenize } from "../code/highlighter";
import { parsePatch, type DiffLine } from "./parsePatch";
import type { Tok } from "./pieces";
import type { LineRow } from "./rows";

/** Parsed patches, by patch text. Bounded. */
const parsed = new Map<string, DiffLine[]>();
const MAX_PARSED = 60;

export function parseCached(patch: string): DiffLine[] {
  const hit = parsed.get(patch);
  if (hit) return hit;
  const lines = parsePatch(patch);
  parsed.set(patch, lines);
  if (parsed.size > MAX_PARSED) {
    const first = parsed.keys().next().value;
    if (first !== undefined) parsed.delete(first);
  }
  return lines;
}

/**
 * The old and the new side of a patch as two texts (to colour each with its grammar), and for
 * each parsed line its line in the text of its side (-1 for none).
 */
export function patchSides(lines: DiffLine[]): { oldText: string; newText: string; oldIdx: Int32Array; newIdx: Int32Array } {
  const oldLines: string[] = [];
  const newLines: string[] = [];
  const oldIdx = new Int32Array(lines.length).fill(-1);
  const newIdx = new Int32Array(lines.length).fill(-1);
  lines.forEach((l, i) => {
    if (l.kind === "del" || l.kind === "context") {
      oldIdx[i] = oldLines.length;
      oldLines.push(l.text);
    }
    if (l.kind === "add" || l.kind === "context") {
      newIdx[i] = newLines.length;
      newLines.push(l.text);
    }
  });
  return { oldText: oldLines.join("\n"), newText: newLines.join("\n"), oldIdx, newIdx };
}

/** Syntax colours of one file's diff: the patch's two sides, and the whole file when read. */
export interface FileColours {
  patch: string;
  old: Tok[][] | null;
  new: Tok[][] | null;
  oldIdx: Int32Array;
  newIdx: Int32Array;
}

export async function colourPatch(path: string, patch: string): Promise<FileColours> {
  const lines = parseCached(patch);
  const s = patchSides(lines);
  const lang = languageFromPath(path);
  const [o, n] = await Promise.all([s.oldText ? tokenize(s.oldText, lang) : null, s.newText ? tokenize(s.newText, lang) : null]);
  return { patch, old: o as Tok[][] | null, new: n as Tok[][] | null, oldIdx: s.oldIdx, newIdx: s.newIdx };
}

export async function colourText(path: string, lines: string[]): Promise<Tok[][] | null> {
  return (await tokenize(lines.join("\n"), languageFromPath(path))) as Tok[][] | null;
}

/** The colours of one row, if known. */
export function rowTokens(row: LineRow, c: FileColours | undefined, fileTokens: Tok[][] | null | undefined): Tok[] | undefined {
  if (row.src === "file") return fileTokens?.[row.srcIndex] ?? undefined;
  if (!c) return undefined;
  const idx = row.kind === "del" ? c.oldIdx[row.srcIndex] : c.newIdx[row.srcIndex];
  if (idx === undefined || idx < 0) return undefined;
  return (row.kind === "del" ? c.old : c.new)?.[idx];
}
