import { Camera, EyeOff, File as FileIcon, FileText, FolderInput, Image as ImageIcon, Loader2, Paperclip, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";

import { projectsApi, type Attached, type AttachedIn, type Attachment } from "@/api/projects";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

/**
 * Files on a message: the pieces the project's message box and an agent's
 * message box share. A file is sent to Promptly as soon as it is chosen
 * (dropped, pasted, picked, or taken with a phone's camera), so the box can
 * say how it was read ("read as text, 4 pages") before anything goes to the AI.
 */

const muted = "text-[var(--text-muted)]";
export const MAX_ATTACHMENTS = 10;
export const MAX_ATTACH_BYTES = 20 * 1024 * 1024;

/** One file in the message box: on its way up, ready, or refused. */
export interface Pending {
  key: string;
  name: string;
  state: "sending" | "ready" | "failed";
  error?: string;
  /** What Promptly made of it, once it is up. */
  file?: Attachment;
  /** "Put this in the project": the place in the folder, once the owner has confirmed it. */
  put?: string | null;
  /** A picture for a model that can't see: sent anyway, or for a crew member that sees. */
  mode?: "unseen" | "hand" | null;
}

export function sizeWords(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** How a file was read for the AI, in a few words: the chip under its name. */
export function readWords(a: Pick<Attached, "kind" | "pages" | "chars" | "cut" | "unseen" | "hand">, sees = true): string {
  if (a.kind === "image") {
    if (a.unseen) return "a picture the AI cannot see; described by you";
    if (a.hand) return "a picture for a crew member that can see";
    return sees ? "picture" : "picture: this model can't see it";
  }
  if (a.kind === "document") {
    const pages = a.pages ? `, ${a.pages} page${a.pages === 1 ? "" : "s"}` : "";
    return `read as text${pages}${a.cut ? " · cut to size" : ""}`;
  }
  return "not read: only its name goes to the AI";
}

/** Over the cap: what was cut, said plainly. */
export function cutWords(a: Pick<Attachment, "cut" | "chars" | "read_chars">): string | null {
  if (!a.cut) return null;
  if (a.chars && a.read_chars && a.chars > a.read_chars) {
    return `This is long: the AI is given the first ${a.read_chars.toLocaleString("en-US")} of its ${a.chars.toLocaleString("en-US")} characters. The rest was cut.`;
  }
  return "This is long: only the first part of it is given to the AI.";
}

/** Said where "Put this in the project" is switched off because that computer's Promptly Desktop is too old for the file. */
export const PUT_NEEDS_UPDATE = "Update Promptly Desktop on that computer to put pictures and other files in the project. It is still attached for the AI.";

/** A place in the project folder, as typed. Null: not a place inside it. */
export function cleanPutPath(raw: string): string | null {
  const p = raw.trim().replace(/\\/g, "/");
  if (!p || p.startsWith("/") || p.length > 400 || p.includes(":")) return null;
  const parts = p.split("/");
  if (parts.some((s) => s === "" || s === "." || s === "..") || parts[0] === ".git") return null;
  return p;
}

/** What goes with the message for each file. */
export function toWire(items: Pending[], binaryPuts?: boolean | null): AttachedIn[] {
  return items.flatMap((i) =>
    i.state === "ready" && i.file ? [{ id: i.file.id, ...(i.put && !(binaryPuts === false && i.file.put_as === "file") ? { put_path: i.put } : {}), ...(i.mode === "unseen" ? { unseen_ok: true } : {}), ...(i.mode === "hand" ? { hand: true } : {}) }] : []
  );
}

/** Why the message can't be sent yet because of what is attached. Null: it can. */
export function blocked(items: Pending[], sees: boolean): string | null {
  if (items.some((i) => i.state === "sending")) return "A file is still being sent to Promptly.";
  if (items.some((i) => i.state === "failed")) return "Take away the file that couldn't be attached first.";
  if (!sees && items.some((i) => i.file?.kind === "image" && !i.mode)) return "Choose what to do with the picture first.";
  return null;
}

/** Sent attachments back in the box (a rewind put the message back for editing). */
export function fromSent(sent: Attached[]): Pending[] {
  return sent.map((a) => ({
    key: `back-${a.id}`,
    name: a.name,
    state: "ready" as const,
    file: {
      id: a.id,
      name: a.name,
      mime: a.mime ?? "",
      size: a.size ?? 0,
      kind: a.kind,
      pages: a.pages ?? null,
      chars: a.chars ?? null,
      cut: a.cut === true,
      read_chars: null,
      can_put: true,
      default_path: `attachments/${a.name}`,
    },
    put: a.put ?? null,
    mode: a.unseen ? ("unseen" as const) : a.hand ? ("hand" as const) : null,
  }));
}

let counter = 0;

/** The files of the message being written. */
export function useAttachments(projectId: string) {
  const [items, setItems] = useState<Pending[]>([]);
  // Files still on their way to Promptly, by item. Taken away (or the page left) before it arrived: the
  // upload is stopped, and one that arrives all the same is forgotten again at once.
  const sending = useRef(new Map<string, AbortController>());
  const letGo = useCallback((key?: string) => {
    for (const [k, c] of [...sending.current]) {
      if (key !== undefined && k !== key) continue;
      c.abort();
      sending.current.delete(k);
    }
  }, []);
  useEffect(() => () => letGo(), [letGo]);
  const patch = useCallback((key: string, change: Partial<Pending>) => setItems((list) => list.map((i) => (i.key === key ? { ...i, ...change } : i))), []);
  // How many files the box holds, counted as they are added (before the page is drawn again).
  const count = useRef(0);
  count.current = items.length;
  const add = useCallback(
    (files: File[] | FileList | null | undefined) => {
      const list = Array.from(files ?? []);
      if (!list.length) return;
      // Worked out once, outside React's state update (which may be run twice): each file is sent once.
      const room = Math.max(0, MAX_ATTACHMENTS - count.current);
      const fresh: Pending[] = [];
      list.forEach((file, n) => {
        const key = `f${++counter}`;
        if (n >= room) {
          fresh.push({ key, name: file.name, state: "failed", error: `A message can have at most ${MAX_ATTACHMENTS} files.` });
          return;
        }
        if (file.size > MAX_ATTACH_BYTES) {
          fresh.push({ key, name: file.name, state: "failed", error: `That file is too big to attach (the most is ${MAX_ATTACH_BYTES / (1024 * 1024)} MB).` });
          return;
        }
        fresh.push({ key, name: file.name, state: "sending" });
        const ctl = new AbortController();
        sending.current.set(key, ctl);
        projectsApi
          .attach(projectId, file, ctl.signal)
          .then((got) => {
            if (sending.current.get(key) !== ctl) {
              // Taken away while it was on its way: Promptly forgets it again.
              void projectsApi.removeAttachment(got.id).catch(() => undefined);
              return;
            }
            sending.current.delete(key);
            patch(key, { state: "ready", file: got, name: got.name });
          })
          .catch((e) => {
            if (sending.current.get(key) !== ctl) return;
            sending.current.delete(key);
            patch(key, { state: "failed", error: apiErrorMessage(e, "That file couldn't be attached. Try again.") });
          });
      });
      count.current += fresh.length;
      setItems((have) => [...have, ...fresh]);
    },
    [projectId, patch]
  );
  const remove = useCallback((key: string, forget = true) => {
    letGo(key);
    setItems((list) => {
      const gone = list.find((i) => i.key === key);
      // Taken back before it was sent: Promptly forgets it (one that is on a message already is kept there).
      if (forget && gone?.file) void projectsApi.removeAttachment(gone.file.id).catch(() => undefined);
      return list.filter((i) => i.key !== key);
    });
  }, [letGo]);
  const clear = useCallback(() => {
    letGo();
    setItems([]);
  }, [letGo]);
  const load = useCallback(
    (sent: Attached[]) => {
      letGo();
      setItems(fromSent(sent));
    },
    [letGo]
  );
  return { items, add, remove, patch, clear, load };
}

export type Attachments = ReturnType<typeof useAttachments>;

/** Dropping files on the message box, and pasting them into it. */
export function dropHandlers(add: (files: FileList | File[]) => void, setOver?: (over: boolean) => void) {
  const has = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
  return {
    onDragOver: (e: DragEvent) => {
      if (!has(e)) return;
      e.preventDefault();
      setOver?.(true);
    },
    onDragLeave: () => setOver?.(false),
    onDrop: (e: DragEvent) => {
      if (!has(e)) return;
      e.preventDefault();
      setOver?.(false);
      add(e.dataTransfer.files);
    },
  };
}

export function pasteFiles(e: ClipboardEvent, add: (files: File[]) => void): void {
  const files = Array.from(e.clipboardData?.files ?? []);
  if (!files.length) return;
  e.preventDefault();
  add(files);
}

/** The paperclip (any file) and, on a phone, the camera. */
export function AttachButtons({ onFiles, disabled }: { onFiles: (files: FileList | null) => void; disabled?: boolean }) {
  const any = useRef<HTMLInputElement | null>(null);
  const camera = useRef<HTMLInputElement | null>(null);
  const button = "inline-flex h-11 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] hover:bg-[var(--hover)] hover:text-[var(--text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:opacity-40";
  return (
    <>
      <input
        ref={any}
        type="file"
        multiple
        hidden
        data-testid="attach-input"
        onChange={(e) => {
          onFiles(e.target.files);
          e.target.value = "";
        }}
      />
      <input
        ref={camera}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        data-testid="attach-camera-input"
        onChange={(e) => {
          onFiles(e.target.files);
          e.target.value = "";
        }}
      />
      <button type="button" className={button} disabled={disabled} onClick={() => any.current?.click()} aria-label="Attach a file" title="Attach a file (or drop one here, or paste it)" data-testid="attach-button">
        <Paperclip className="h-5 w-5" />
      </button>
      {/* A phone's camera: shown where the pointer is a finger. */}
      <button type="button" className={cn(button, "hidden [@media(pointer:coarse)]:inline-flex")} disabled={disabled} onClick={() => camera.current?.click()} aria-label="Take a photo" title="Take a photo" data-testid="attach-camera">
        <Camera className="h-5 w-5" />
      </button>
    </>
  );
}

function KindIcon({ kind }: { kind: Attached["kind"] }) {
  const cls = "h-4 w-4 shrink-0";
  return kind === "image" ? <ImageIcon className={cls} aria-hidden /> : kind === "document" ? <FileText className={cls} aria-hidden /> : <FileIcon className={cls} aria-hidden />;
}

/** How wide the small copy of a picture is that a message draws (twice its 48 px, for sharp screens). */
export const THUMB_WIDTH = 96;

/**
 * The small copies on screen, one per attachment however many places draw it:
 * fetched once, its object URL shared, and let go of when the last one is gone.
 */
const thumbs = new Map<string, { users: number; url: string | null; waiting: Promise<string | null>; heard: Set<(url: string | null) => void> }>();

export function holdThumb(id: string, heard: (url: string | null) => void, fetchBlob: (id: string) => Promise<Blob> = (i) => projectsApi.attachmentBlob(i, THUMB_WIDTH)): () => void {
  let held = thumbs.get(id);
  if (!held) {
    const made: { users: number; url: string | null; waiting: Promise<string | null>; heard: Set<(url: string | null) => void> } = { users: 0, url: null, waiting: Promise.resolve(null), heard: new Set() };
    made.waiting = fetchBlob(id)
      .then((blob) => {
        // Everyone let go while it was on its way: nothing is kept.
        if (made.users === 0) return null;
        made.url = URL.createObjectURL(blob);
        return made.url;
      })
      .catch(() => null);
    thumbs.set(id, made);
    held = made;
  }
  const mine = held;
  mine.users += 1;
  mine.heard.add(heard);
  void mine.waiting.then((url) => {
    if (mine.heard.has(heard)) heard(url);
  });
  return () => {
    mine.heard.delete(heard);
    mine.users -= 1;
    if (mine.users > 0) return;
    if (thumbs.get(id) === mine) thumbs.delete(id);
    if (mine.url) URL.revokeObjectURL(mine.url);
    mine.url = null;
  };
}

/** How many small copies are held right now (tests). */
export const thumbsHeld = () => thumbs.size;

/** A picture's small preview, fetched as its owner (its small copy, never the whole file). */
export function Thumb({ id, name }: { id: string; name: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setUrl(null);
    return holdThumb(id, setUrl);
  }, [id]);
  if (!url) return <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-[var(--hover)]"><ImageIcon className={cn("h-4 w-4", muted)} aria-hidden /></span>;
  return <img src={url} alt={name} data-testid="attachment-thumb" className="h-12 w-12 shrink-0 rounded-lg border border-[var(--border)] object-cover" />;
}

/**
 * The files of the message being written, above the box: each with how it
 * was read, "Put this in the project" (with the place, which the owner
 * confirms), and for a picture the model can't see, what to do about it.
 */
export function AttachmentTray({
  items,
  sees,
  crewSees = [],
  canPut = true,
  binaryPuts,
  onRemove,
  onChange,
  onChooseModel,
}: {
  /** False: that computer's Promptly Desktop is known to be too old to take a file that isn't plain text. */
  binaryPuts?: boolean | null;
  items: Pending[];
  /** Whether the model this message goes to can see pictures. */
  sees: boolean;
  /** Crew members that can (their model names), when the orchestrator can't. */
  crewSees?: string[];
  /** Whether "Put this in the project" is offered here (not on an agent's page). */
  canPut?: boolean;
  onRemove: (key: string) => void;
  onChange: (key: string, change: Partial<Pending>) => void;
  onChooseModel?: () => void;
}) {
  if (!items.length) return null;
  return (
    <ul data-testid="attachment-tray" className="mb-2 flex flex-col gap-2" aria-label="Attached to this message">
      {items.map((i) => (
        <TrayItem key={i.key} item={i} sees={sees} crewSees={crewSees} canPut={canPut} binaryPuts={binaryPuts} onRemove={() => onRemove(i.key)} onChange={(c) => onChange(i.key, c)} onChooseModel={onChooseModel} />
      ))}
    </ul>
  );
}

function TrayItem({
  item,
  sees,
  crewSees,
  canPut,
  binaryPuts,
  onRemove,
  onChange,
  onChooseModel,
}: {
  binaryPuts?: boolean | null;
  item: Pending;
  sees: boolean;
  crewSees: string[];
  canPut: boolean;
  onRemove: () => void;
  onChange: (change: Partial<Pending>) => void;
  onChooseModel?: () => void;
}) {
  const f = item.file;
  // "Put this in the project": the place is shown and can be changed; it counts once it is confirmed.
  const [path, setPath] = useState<string | null>(null);
  const bad = path !== null && cleanPutPath(path) === null;
  // A file that isn't plain text goes in pieces, which an older Promptly Desktop can't take.
  const tooOld = !!f && binaryPuts === false && f.put_as === "file";
  const small = "rounded-lg border border-[var(--border)] px-2 py-1 text-xs font-medium text-[var(--text)] hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]";
  return (
    <li data-testid="attachment" data-state={item.state} className="flex flex-col gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2">
      <div className="flex items-center gap-2">
        {item.state === "sending" ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--accent)]" aria-hidden /> : f?.kind === "image" ? <Thumb id={f.id} name={f.name} /> : <span className={muted}><KindIcon kind={f?.kind ?? "file"} /></span>}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm text-[var(--text)]">{item.name}</p>
          <p className={cn("text-xs", item.state === "failed" ? "text-[var(--danger)]" : muted)} data-testid="attachment-how">
            {item.state === "sending" ? "Sending to Promptly…" : item.state === "failed" ? item.error : f ? `${readWords({ ...f, unseen: item.mode === "unseen", hand: item.mode === "hand" }, sees)}${f.size ? ` · ${sizeWords(f.size)}` : ""}` : ""}
          </p>
        </div>
        <button type="button" onClick={onRemove} aria-label={`Take away ${item.name}`} title="Take it away" className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--hover)] hover:text-[var(--text)]">
          <X className="h-4 w-4" />
        </button>
      </div>
      {f && cutWords(f) && <p className={cn("text-xs", muted)} data-testid="attachment-cut">{cutWords(f)}</p>}
      {f?.kind === "image" && !sees && (
        <div data-testid="cant-see" className="flex flex-col gap-1.5 rounded-lg border border-[var(--warning-border)] bg-[var(--warning-bg)] p-2">
          <p className="flex items-start gap-1.5 text-xs text-[var(--text)]">
            <EyeOff className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
            {item.mode === "unseen"
              ? "The AI will be told a picture is attached that it cannot see. Say what it shows in your message."
              : item.mode === "hand"
                ? `The orchestrator can't see it, and will be told it can hand it to ${crewSees.join(" or ") || "a crew member that can"}.`
                : "The model this goes to can't see pictures. What should happen with this one?"}
          </p>
          <div className="flex flex-wrap gap-1.5">
            <button type="button" className={cn(small, item.mode === "unseen" && "border-[var(--accent)]")} aria-pressed={item.mode === "unseen"} onClick={() => onChange({ mode: "unseen" })} data-testid="send-unseen">
              Send it anyway, and I'll describe it
            </button>
            {crewSees.length > 0 ? (
              <button type="button" className={cn(small, item.mode === "hand" && "border-[var(--accent)]")} aria-pressed={item.mode === "hand"} onClick={() => onChange({ mode: "hand" })} data-testid="send-hand">
                Let {crewSees[0]} look at it
              </button>
            ) : onChooseModel ? (
              <button type="button" className={small} onClick={onChooseModel} data-testid="choose-seeing-model">
                Choose a model that can see
              </button>
            ) : null}
          </div>
        </div>
      )}
      {f && canPut && item.state === "ready" && (
        <div className="flex flex-col gap-1.5">
          {item.put && !tooOld ? (
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--text)]" data-testid="put-set">
              <FolderInput className={cn("h-3.5 w-3.5 shrink-0", muted)} aria-hidden />
              <span className="min-w-0 break-all">
                Will be put in the project at <code className="font-mono">{item.put}</code> when you send.
              </span>
              <button type="button" className="font-medium text-[var(--accent-text,var(--accent))] hover:underline" onClick={() => onChange({ put: null })}>
                Don't put it there
              </button>
            </p>
          ) : path === null || tooOld ? (
            tooOld ? (
              <>
                <button type="button" className={cn(small, "self-start disabled:cursor-not-allowed disabled:opacity-50")} disabled data-testid="put-offer">
                  Put this in the project
                </button>
                <p className={cn("text-xs", muted)} data-testid="put-old">
                  {PUT_NEEDS_UPDATE}
                </p>
              </>
            ) : f.can_put ? (
              <button type="button" className={cn(small, "self-start")} onClick={() => setPath(f.default_path)} data-testid="put-offer">
                Put this in the project
              </button>
            ) : (
              <p className={cn("text-xs", muted)} data-testid="put-not">
                This file is too big to put in the project folder from here.
              </p>
            )
          ) : (
            <form
              className="flex flex-col gap-1.5"
              data-testid="put-form"
              onSubmit={(e) => {
                e.preventDefault();
                e.stopPropagation();
                const clean = cleanPutPath(path);
                if (clean) {
                  onChange({ put: clean });
                  setPath(null);
                }
              }}
            >
              <label className="text-xs text-[var(--text)]" htmlFor={`put-${item.key}`}>
                Where in the project folder? It is written there when you send, as part of this request, so a rewind takes it away again.
              </label>
              <div className="flex flex-wrap items-center gap-1.5">
                <input
                  id={`put-${item.key}`}
                  value={path}
                  onChange={(e) => setPath(e.target.value)}
                  data-testid="put-path"
                  className="h-9 min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 font-mono text-[13px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
                />
                <button type="submit" disabled={bad} data-testid="put-confirm" className="h-9 rounded-lg bg-[#D97757] px-3 text-xs font-semibold text-white disabled:opacity-50">
                  Put it there
                </button>
                <button type="button" className={small} onClick={() => setPath(null)}>
                  Cancel
                </button>
              </div>
              {bad && <p className="text-xs text-[var(--danger)]">That isn't a place inside the project folder. Give a path like attachments/notes.txt.</p>}
            </form>
          )}
        </div>
      )}
    </li>
  );
}

/** What was attached to a message that has been sent: chips under it, a picture as a small preview. */
export function SentAttachments({ items, align = "end", putting }: { items: Attached[] | undefined; align?: "start" | "end"; putting?: Record<string, string> }) {
  if (!items || !items.length) return null;
  return (
    <ul data-testid="sent-attachments" className={cn("flex max-w-[88%] flex-wrap gap-1.5", align === "end" ? "justify-end self-end" : "self-start")} aria-label="Attached">
      {items.map((a) => (
        <li key={a.id} data-testid="sent-attachment" className="flex max-w-full items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5">
          {a.kind === "image" ? <Thumb id={a.id} name={a.name} /> : <span className={muted}><KindIcon kind={a.kind} /></span>}
          <span className="min-w-0">
            <span className="block truncate text-xs font-medium text-[var(--text)]">{a.name}</span>
            <span className={cn("block text-[11px]", muted)}>
              {readWords(a)}
              {/* On its way into the folder: said on the chip, with how far it has got, until it has ended. */}
              {putting?.[a.id] ? <span data-testid="chip-putting" role="status">{` · ${putting[a.id]}`}</span> : a.put ? ` · put in the project at ${a.put}` : ""}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}
