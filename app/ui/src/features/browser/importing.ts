import { create } from "zustand";
import { toast } from "@/components/ui";
import { leaveAppSettings } from "@/features/promptly/store";
import { getShell, shellError, type PpImportCall, type PpImported, type PpImportPlace, type PpImportSource, type PpImportStep } from "@/lib/shell";
import { loadMarks, useWebStore, web } from "./store";

/** The choice of a bookmarks file, among the browsers. */
export const FILE = "file";

export type ImportStage =
  | "choose"
  /** The vault is locked: it is asked for first. */
  | "locked"
  | "running"
  | "done"
  /** How to bring passwords, which the other browser keeps to itself. */
  | "passwords";

interface Importing {
  open: boolean;
  stage: ImportStage;
  /** `null` while they are looked for. */
  sources: PpImportSource[] | null;
  from: string;
  bookmarks: boolean;
  history: boolean;
  place: PpImportPlace;
  step: PpImportStep | null;
  result: PpImported | null;
  error: string;
  undoing: boolean;
  undone: boolean;
  /** The vault is open to be unlocked, and the import goes on after it. */
  waiting: boolean;
}

const START: Importing = {
  open: false,
  stage: "choose",
  sources: null,
  from: "",
  bookmarks: true,
  history: true,
  place: "folder",
  step: null,
  result: null,
  error: "",
  undoing: false,
  undone: false,
  waiting: false,
};

export const useImport = create<Importing>(() => START);
const set = useImport.setState;

export async function importing(call: PpImportCall): Promise<unknown> {
  return web("import", { call });
}

export function openImport() {
  // From the settings: it is done in the browser, where the vault can be unlocked too.
  if (!useWebStore.getState().state?.showing) {
    void web("show");
    leaveAppSettings();
  }
  const { stage, undoing } = useImport.getState();
  if (stage === "running" || undoing) return set({ open: true });
  set({ ...START, open: true });
  void importing({ do: "find" }).then((found) => {
    const sources = Array.isArray(found) ? (found as PpImportSource[]) : [];
    set((s) => ({ sources, from: s.from || (sources[0]?.id ?? FILE) }));
  });
}

/** Closing it does not stop what is going on. */
export function closeImport() {
  set({ open: false, waiting: false });
}

/** `unasked`: the person would rather not unlock the vault now. */
export async function startImport(unasked = false) {
  const s = useImport.getState();
  if (s.stage === "running") return;
  const marks = s.bookmarks || s.from === FILE;
  if (marks && !unasked && !useWebStore.getState().state?.unlocked) return set({ stage: "locked", waiting: false, open: true });
  set({ stage: "running", step: null, error: "", waiting: false, open: true, undone: false });
  try {
    const call: PpImportCall = s.from === FILE ? { do: "file", place: s.place } : { do: "start", from: s.from, bookmarks: s.bookmarks, history: s.history, place: s.place };
    const result = (await getShell()?.web?.("import", { call })) as PpImported | null | undefined;
    // No file was chosen.
    if (!result) return set({ stage: "choose" });
    set({ stage: "done", result });
    dismissOffer();
    if (!useImport.getState().open) toast.success(summary(result), { duration: 12_000, action: { label: "Show", onClick: () => set({ open: true }) } });
  } catch (e) {
    set({ stage: "choose", error: shellError(e), open: true });
  }
  await loadMarks();
}

/** Opens the vault to be unlocked. `ImportDialog` goes on once it is. */
export function unlockFirst() {
  set({ waiting: true });
  void web("panel", { text: "vault" });
}

export async function undoImport() {
  set({ undoing: true, step: null });
  const r = (await importing({ do: "undo" })) as { gone: number; left: number } | undefined;
  set({ undoing: false, undone: !!r });
  if (r?.left) toast(`${count(r.left, "folder or bookmark", "folders or bookmarks")} stayed, because something was changed since`);
  await loadMarks();
}

export const count = (n: number, one: string, many: string) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;

/** "312 bookmarks and 4,810 pages of history" */
export function summary(r: PpImported): string {
  const parts = [
    r.bookmarks?.added ? count(r.bookmarks.added, "bookmark", "bookmarks") : "",
    r.history?.pages ? count(r.history.pages, "page of history", "pages of history") : "",
  ].filter(Boolean);
  return parts.length ? parts.join(" and ") : "Nothing new to bring over";
}

/** What did not come along, and why. */
export function leftOut(r: PpImported): string[] {
  const b = r.bookmarks;
  const lines: string[] = [];
  if (b) {
    const { already, scripts, other, long } = b.skipped;
    if (already) lines.push(`${count(already, "bookmark was", "bookmarks were")} here already.`);
    if (scripts) lines.push(`${count(scripts, "bookmark is a small program", "bookmarks are small programs")} instead of a page. Those could do harm on the page you are on.`);
    if (other) lines.push(`${count(other, "bookmark goes", "bookmarks go")} to something that is not on the web, such as the other browser's own settings or a file.`);
    if (long) lines.push(`${count(long, "bookmark has an address that is", "bookmarks have addresses that are")} too long to keep.`);
    if (b.failed) lines.push(`${count(b.failed, "bookmark", "bookmarks")} could not be saved. Import again to try those once more.`);
  }
  if (r.history?.older) lines.push("Only the newest part of the history came along. There was more than Promptly keeps.");
  return lines;
}

// ---- the offer on the start page --------------------------------------------------------------------

const KEY = "pp.browser.import-offer";

export const useOffer = create<{ gone: boolean }>(() => {
  try {
    return { gone: localStorage.getItem(KEY) === "gone" };
  } catch {
    return { gone: false };
  }
});

export function dismissOffer() {
  useOffer.setState({ gone: true });
  try {
    localStorage.setItem(KEY, "gone");
  } catch {
    // It is gone until the app is closed.
  }
}
