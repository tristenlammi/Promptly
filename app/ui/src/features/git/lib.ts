import type { ChangeKind, GitFile } from "@/protocol";

/** The two groups of the Changes list: what is staged, and what is not (including new files). */
export type Group = "staged" | "changes";

export interface Row {
  key: string;
  group: Group;
  file: GitFile;
}

export function rowKey(group: Group, path: string): string {
  return `${group}:${path}`;
}

/** Splits git's files into the two groups. A partly staged file is in both. */
export function groupFiles(files: GitFile[]): { staged: Row[]; changes: Row[] } {
  const staged: Row[] = [];
  const changes: Row[] = [];
  for (const file of files) {
    if (file.staged && !file.conflicted) staged.push({ key: rowKey("staged", file.path), group: "staged", file });
    if (file.unstaged || file.untracked || file.conflicted)
      changes.push({ key: rowKey("changes", file.path), group: "changes", file });
  }
  return { staged, changes };
}

const LETTERS: Record<ChangeKind, string> = { added: "A", modified: "M", deleted: "D", renamed: "R" };
const WORDS: Record<ChangeKind, string> = { added: "added", modified: "modified", deleted: "deleted", renamed: "renamed" };

/** The status letter and its meaning for a row, as in `git status --short`. */
export function statusOf(row: Row): { letter: string; word: string } {
  const { file, group } = row;
  if (group === "changes" && file.conflicted) return { letter: "!", word: "conflicted" };
  if (group === "changes" && file.untracked) return { letter: "U", word: "new, not tracked yet" };
  const kind = group === "staged" ? file.staged : file.unstaged;
  return kind ? { letter: LETTERS[kind], word: WORDS[kind] } : { letter: "?", word: "changed" };
}

export function splitPath(path: string): { dir: string; name: string } {
  const i = path.lastIndexOf("/");
  return i < 0 ? { dir: "", name: path } : { dir: path.slice(0, i + 1), name: path.slice(i + 1) };
}

export const SUBJECT_SOFT_LIMIT = 72;

/** The message git gets: the subject, a blank line, the body. */
export function joinMessage(subject: string, body: string): string {
  const s = subject.trim();
  const b = body.trim();
  return b ? `${s}\n\n${b}` : s;
}

/**
 * Separates the sentence from the output in an engine refusal, so output (a failed hook's
 * text, git's own words) can sit in a collapsible block. The engine writes "The commit
 * didn't go through: <git's words>".
 */
export function splitRefusal(code: string, message: string): { sentence: string; output: string } {
  const text = message.trim();
  if (code === "git_commit_failed") {
    const i = text.indexOf(": ");
    if (i > 0 && (text.includes("\n") || text.length - i > 120)) return { sentence: text.slice(0, i + 1), output: text.slice(i + 2) };
  }
  const nl = text.indexOf("\n");
  if (nl > 0) return { sentence: text.slice(0, nl), output: text.slice(nl + 1).trim() };
  return { sentence: text, output: "" };
}

/** The first few names, then "and N more", for a dialog. */
export function nameFiles(paths: string[], max = 6): string[] {
  if (paths.length <= max) return paths;
  return [...paths.slice(0, max), `and ${paths.length - max} more`];
}

export { plural } from "@/lib/format";
