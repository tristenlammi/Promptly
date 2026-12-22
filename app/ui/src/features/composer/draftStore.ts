import { create } from "zustand";
import type { PickedElement } from "./elements";
import type { Attachment, Mention } from "./parts";
import type { TerminalSnippet } from "./snippets";

/**
 * The composer's own memory, per thread: the draft (text, mentions, pictures) and the
 * messages this window sent that are waiting behind a running turn.
 *
 * Drafts live here while the app runs and are copied to `localStorage` (debounced) so a
 * reload or a crash does not lose them. Bounded: the 50 most recently edited threads, and at
 * most 100 KB per draft there (the text is cut to fit; the in-memory draft stays whole).
 * Pictures are kept there only by their saved path, without a thumbnail.
 */

export interface Draft {
  text: string;
  mentions: Mention[];
  attachments: Attachment[];
  /** Elements picked in the Preview panel. Kept while the app runs, not across a restart. */
  elements?: PickedElement[];
  /** Pieces of the terminal's output. Kept while the app runs, not across a restart. */
  snippets?: TerminalSnippet[];
}


interface ComposerStore {
  drafts: Record<string, Draft>;
}

export const STORAGE_KEY = "pp.composer.drafts";
export const MAX_STORED_DRAFTS = 50;
export const MAX_STORED_BYTES = 100_000;
const PERSIST_DELAY_MS = 300;

export const EMPTY_DRAFT: Draft = Object.freeze({ text: "", mentions: [], attachments: [] }) as Draft;

// ---- localStorage ----

interface StoredDraft {
  text: string;
  mentions: Mention[];
  images: { name: string; mime: string; path: string }[];
  at: number;
}

let stored: Record<string, StoredDraft> | null = null;
const dirty = new Set<string>();
let timer: ReturnType<typeof setTimeout> | null = null;

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readStored(): Record<string, StoredDraft> {
  if (stored) return stored;
  stored = {};
  try {
    const raw = storage()?.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === "object") {
      for (const [id, v] of Object.entries(parsed as Record<string, unknown>)) {
        const d = v as Partial<StoredDraft> | null;
        if (!d || typeof d.text !== "string") continue;
        stored[id] = {
          text: d.text,
          mentions: Array.isArray(d.mentions) ? d.mentions.filter((m) => m && typeof m.path === "string") : [],
          images: Array.isArray(d.images) ? d.images.filter((i) => i && typeof i.path === "string") : [],
          at: typeof d.at === "number" ? d.at : 0,
        };
      }
    }
  } catch {
    // A damaged entry is not worth more than starting with no saved drafts.
  }
  return stored;
}

const encoder = new TextEncoder();
const byteLength = (s: string) => encoder.encode(s).length;

/** The draft as stored, cut to fit the per-draft limit; null when there is nothing to keep. */
export function toStored(d: Draft, at: number): StoredDraft | null {
  const images = d.attachments
    .filter((a) => a.status === "ready" && a.path)
    .map((a) => ({ name: a.name, mime: a.mime, path: a.path! }));
  if (!d.text.trim() && !images.length && !d.mentions.length) return null;
  const out: StoredDraft = { text: d.text, mentions: d.mentions, images, at };
  let size = byteLength(JSON.stringify(out));
  while (size > MAX_STORED_BYTES && out.text.length) {
    const over = size - MAX_STORED_BYTES;
    out.text = out.text.slice(0, Math.max(0, out.text.length - Math.max(over, 16)));
    size = byteLength(JSON.stringify(out));
  }
  if (size > MAX_STORED_BYTES) {
    out.mentions = [];
    out.images = [];
  }
  return out;
}

function flush(): void {
  timer = null;
  const all = readStored();
  const drafts = useComposerStore.getState().drafts;
  const now = Date.now();
  for (const id of dirty) {
    const d = drafts[id];
    const s = d ? toStored(d, now) : null;
    if (s) all[id] = s;
    else delete all[id];
  }
  dirty.clear();
  const ids = Object.keys(all).sort((a, b) => all[b]!.at - all[a]!.at);
  for (const id of ids.slice(MAX_STORED_DRAFTS)) delete all[id];
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Storage full or refused: the draft is still in memory.
  }
}

function schedulePersist(threadId: string): void {
  dirty.add(threadId);
  if (timer) clearTimeout(timer);
  timer = setTimeout(flush, PERSIST_DELAY_MS);
}

/** Writes pending drafts to storage now (tests; before the page goes away). */
export function flushDrafts(): void {
  if (timer) clearTimeout(timer);
  flush();
}

if (typeof window !== "undefined") window.addEventListener("pagehide", () => dirty.size && flushDrafts());

// ---- drafts ----

function fromStored(s: StoredDraft): Draft {
  return {
    text: s.text,
    mentions: s.mentions,
    attachments: s.images.map((i, n) => ({
      id: `restored-${n}-${i.path}`,
      name: i.name,
      mime: i.mime,
      size: 0,
      status: "ready",
      progress: 1,
      path: i.path,
    })),
  };
}

/** Every saved draft, read once when the composer is first loaded. */
function hydrateAll(): Record<string, Draft> {
  const out: Record<string, Draft> = {};
  for (const [id, s] of Object.entries(readStored())) out[id] = fromStored(s);
  return out;
}

export const useComposerStore = create<ComposerStore>(() => ({ drafts: hydrateAll() }));

/** The thread's draft now. */
export function getDraft(threadId: string): Draft {
  return useComposerStore.getState().drafts[threadId] ?? EMPTY_DRAFT;
}

function update(threadId: string, fn: (d: Draft) => Draft): void {
  const prev = getDraft(threadId);
  const next = fn(prev);
  if (next === prev) return;
  useComposerStore.setState((s) => ({ drafts: { ...s.drafts, [threadId]: next } }));
  schedulePersist(threadId);
}

export function setDraftText(threadId: string, text: string): void {
  update(threadId, (d) => (d.text === text ? d : { ...d, text }));
}

export function setDraft(threadId: string, draft: Draft): void {
  update(threadId, () => draft);
}

export function addMention(threadId: string, m: Mention): void {
  update(threadId, (d) => (d.mentions.some((x) => x.path === m.path) ? d : { ...d, mentions: [...d.mentions, m] }));
}

/** Forgets mentions whose token left the text. */
export function setMentions(threadId: string, mentions: Mention[]): void {
  update(threadId, (d) => ({ ...d, mentions }));
}

export function addAttachment(threadId: string, a: Attachment): void {
  update(threadId, (d) => ({ ...d, attachments: [...d.attachments, a] }));
}

export function patchAttachment(threadId: string, id: string, patch: Partial<Attachment>): void {
  update(threadId, (d) =>
    d.attachments.some((a) => a.id === id)
      ? { ...d, attachments: d.attachments.map((a) => (a.id === id ? { ...a, ...patch } : a)) }
      : d,
  );
}

export function removeAttachment(threadId: string, id: string): void {
  update(threadId, (d) => {
    const a = d.attachments.find((x) => x.id === id);
    if (!a) return d;
    if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);
    return { ...d, attachments: d.attachments.filter((x) => x.id !== id) };
  });
}

/** The most picked elements one message carries. */
export const MAX_ELEMENTS = 8;

export function addElement(threadId: string, e: PickedElement): void {
  update(threadId, (d) => ({ ...d, elements: [...(d.elements ?? []), e].slice(-MAX_ELEMENTS) }));
}

export function removeElement(threadId: string, index: number): void {
  update(threadId, (d) => ({ ...d, elements: (d.elements ?? []).filter((_, i) => i !== index) }));
}

/** The most pieces of terminal output one message carries. */
export const MAX_SNIPPETS = 4;

export function addSnippet(threadId: string, s: TerminalSnippet): void {
  update(threadId, (d) => ({ ...d, snippets: [...(d.snippets ?? []), s].slice(-MAX_SNIPPETS) }));
}

export function removeSnippet(threadId: string, index: number): void {
  update(threadId, (d) => ({ ...d, snippets: (d.snippets ?? []).filter((_, i) => i !== index) }));
}

const NO_SNIPPETS: TerminalSnippet[] = [];

export function useDraftSnippets(threadId: string): TerminalSnippet[] {
  return useComposerStore((s) => s.drafts[threadId]?.snippets ?? NO_SNIPPETS);
}

const NO_ELEMENTS: PickedElement[] = [];

export function useDraftElements(threadId: string): PickedElement[] {
  return useComposerStore((s) => s.drafts[threadId]?.elements ?? NO_ELEMENTS);
}

/** Empties the draft. Thumbnails of pictures already sent stay valid until the page closes. */
export function clearDraft(threadId: string): void {
  update(threadId, (d) => (d === EMPTY_DRAFT ? d : EMPTY_DRAFT));
}

export function useDraftText(threadId: string): string {
  return useComposerStore((s) => s.drafts[threadId]?.text ?? "");
}

export function useDraftMentions(threadId: string): Mention[] {
  return useComposerStore((s) => s.drafts[threadId]?.mentions ?? EMPTY_DRAFT.mentions);
}

export function useDraftAttachments(threadId: string): Attachment[] {
  return useComposerStore((s) => s.drafts[threadId]?.attachments ?? EMPTY_DRAFT.attachments);
}

/** Forgets what is in memory and reads storage again, as a fresh start of the app would (tests). */
export function resetComposerStore(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  dirty.clear();
  stored = null;
  useComposerStore.setState({ drafts: hydrateAll() }, true);
}
