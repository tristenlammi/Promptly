import { AlertCircle, File, FileText, Folder, ImageIcon, MousePointerClick, SquareTerminal, X } from "lucide-react";
import { Spinner, Tooltip } from "@/components/ui";
import { cn } from "@/lib/cn";
import { basename, bytes } from "@/lib/format";
import {
  getDraft,
  removeAttachment,
  removeElement,
  removeSnippet,
  setDraftText,
  setMentions,
  useDraftAttachments,
  useDraftElements,
  useDraftMentions,
  useDraftSnippets,
  useDraftText,
} from "./draftStore";
import { snippetLines, type TerminalSnippet } from "./snippets";
import { pickedLabel, pickedSource, type PickedElement } from "./elements";
import { isPicture, liveMentions, removeMentionFromText, type Attachment, type Mention } from "./parts";

/**
 * The row above the text: the files and folders mentioned (live while their `@path` is in the
 * text), the pictures and the attached documents, each removable.
 */
export function ContextRow({ threadId, onRemoved }: { threadId: string; onRemoved: () => void }) {
  const text = useDraftText(threadId);
  const mentions = useDraftMentions(threadId);
  const attachments = useDraftAttachments(threadId);
  const elements = useDraftElements(threadId);
  const snippets = useDraftSnippets(threadId);
  const live = liveMentions(text, mentions);
  if (!live.length && !attachments.length && !elements.length && !snippets.length) return null;

  const removeMention = (m: Mention) => {
    const d = getDraft(threadId);
    setDraftText(threadId, removeMentionFromText(d.text, m.path));
    setMentions(threadId, d.mentions.filter((x) => x.path !== m.path));
    onRemoved();
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5 px-1 pb-1.5 pt-0.5" aria-label="Attached to this message" role="list">
      {live.map((m) => (
        <MentionChip key={m.path} mention={m} onRemove={() => removeMention(m)} />
      ))}
      {attachments.map((a) => {
        const onRemove = () => {
          removeAttachment(threadId, a.id);
          onRemoved();
        };
        return isPicture(a) ? <Thumbnail key={a.id} a={a} onRemove={onRemove} /> : <FileChip key={a.id} a={a} onRemove={onRemove} />;
      })}
      {elements.map((e, i) => (
        <ElementChip
          key={`${i}:${e.selector}`}
          element={e}
          onRemove={() => {
            removeElement(threadId, i);
            onRemoved();
          }}
        />
      ))}
      {snippets.map((s, i) => (
        <SnippetChip
          key={`${i}:${s.title}:${s.text.length}`}
          snippet={s}
          onRemove={() => {
            removeSnippet(threadId, i);
            onRemoved();
          }}
        />
      ))}
    </div>
  );
}

/** A piece of the terminal's output: which tab and how much, and on hover its last lines. */
function SnippetChip({ snippet, onRemove }: { snippet: TerminalSnippet; onRemove: () => void }) {
  const n = snippetLines(snippet);
  const label = `${snippet.title}: ${n} ${n === 1 ? "line" : "lines"}`;
  const end = snippet.text.split("\n").slice(-8).join("\n");
  return (
    <span
      role="listitem"
      className="inline-flex h-6 max-w-72 items-center gap-1 rounded-md border border-accent-border bg-accent-soft pl-1.5 text-xs text-fg"
    >
      <SquareTerminal className="size-3.5 shrink-0 text-fg-muted" />
      <Tooltip content={<span className="block max-w-96 whitespace-pre-wrap break-all font-mono text-2xs">{end}</span>} side="top">
        <span className="min-w-0 truncate text-2xs" tabIndex={0} aria-label={`Terminal output, ${label}`}>
          {label}
        </span>
      </Tooltip>
      <button
        type="button"
        aria-label={`Remove the terminal output from ${snippet.title}`}
        onClick={onRemove}
        className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-fg-subtle hover:bg-hover hover:text-fg focus-ring"
      >
        <X className="size-3" />
      </button>
    </span>
  );
}

function MentionChip({ mention, onRemove }: { mention: Mention; onRemove: () => void }) {
  return (
    <span
      role="listitem"
      className="inline-flex h-6 max-w-64 items-center gap-1 rounded-md border border-border bg-subtle pl-1.5 text-xs text-fg"
    >
      {mention.isDir ? <Folder className="size-3.5 shrink-0 text-fg-subtle" /> : <File className="size-3.5 shrink-0 text-fg-subtle" />}
      <Tooltip content={mention.path} side="top">
        <span className="min-w-0 truncate font-mono text-2xs" tabIndex={-1}>
          {basename(mention.path)}
        </span>
      </Tooltip>
      <button
        type="button"
        aria-label={`Remove ${mention.path}`}
        onClick={onRemove}
        className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-fg-subtle hover:bg-hover hover:text-fg focus-ring"
      >
        <X className="size-3" />
      </button>
    </span>
  );
}

/** An element picked in the preview: what it is, and on hover where it is and where it comes from. */
function ElementChip({ element, onRemove }: { element: PickedElement; onRemove: () => void }) {
  const label = pickedLabel(element);
  const source = pickedSource(element);
  const tip = [element.selector, source ? `from ${source}` : null, element.url].filter(Boolean).join("\n");
  return (
    <span
      role="listitem"
      className="inline-flex h-6 max-w-72 items-center gap-1 rounded-md border border-accent-border bg-accent-soft pl-1.5 text-xs text-fg"
    >
      <MousePointerClick className="size-3.5 shrink-0 text-fg-muted" />
      <Tooltip content={<span className="whitespace-pre-wrap break-all">{tip}</span>} side="top">
        <span className="min-w-0 truncate text-2xs" tabIndex={0} aria-label={`Picked element: ${label}`}>
          {label}
        </span>
      </Tooltip>
      <button
        type="button"
        aria-label={`Remove the picked element ${label}`}
        onClick={onRemove}
        className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-fg-subtle hover:bg-hover hover:text-fg focus-ring"
      >
        <X className="size-3" />
      </button>
    </span>
  );
}

/** What a thumbnail or chip says about its attachment: its size, its progress or what went wrong. */
function attachmentTip(a: Attachment): string {
  if (a.status === "error") return `${a.name}: ${a.error ?? "couldn't be attached"}`;
  if (a.status === "reading") return `${a.name}: reading, ${Math.round(a.progress * 100)}%`;
  if (a.status === "uploading") return `${a.name}: saving…`;
  return `${a.name}${a.size ? `, ${bytes(a.size)}` : ""}`;
}

/** An attached document: its name, with its state where a mention chip has its icon. */
function FileChip({ a, onRemove }: { a: Attachment; onRemove: () => void }) {
  const busy = a.status === "reading" || a.status === "uploading";
  const tip = attachmentTip(a);
  return (
    <span
      role="listitem"
      className={cn(
        "inline-flex h-6 max-w-64 items-center gap-1 rounded-md border bg-subtle pl-1.5 text-xs text-fg",
        a.status === "error" ? "border-danger-border" : "border-border",
      )}
    >
      {busy ? (
        <Spinner size="sm" label={`Saving ${a.name}`} />
      ) : a.status === "error" ? (
        <AlertCircle className="size-3.5 shrink-0 text-danger-text" />
      ) : (
        <FileText className="size-3.5 shrink-0 text-fg-subtle" />
      )}
      <Tooltip content={tip} side="top">
        <span className="min-w-0 truncate text-2xs" tabIndex={0} aria-label={tip}>
          {a.name}
        </span>
      </Tooltip>
      <button
        type="button"
        aria-label={`Remove ${a.name}`}
        onClick={onRemove}
        className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-fg-subtle hover:bg-hover hover:text-fg focus-ring"
      >
        <X className="size-3" />
      </button>
    </span>
  );
}

function Thumbnail({ a, onRemove }: { a: Attachment; onRemove: () => void }) {
  const busy = a.status === "reading" || a.status === "uploading";
  const tip = attachmentTip(a);
  return (
    <span role="listitem" className="group relative inline-flex">
      <Tooltip content={tip} side="top">
        <span
          tabIndex={0}
          aria-label={tip}
          className={cn(
            "relative flex size-12 items-center justify-center overflow-hidden rounded-md border bg-subtle focus-ring",
            a.status === "error" ? "border-danger-border" : "border-border",
          )}
        >
          {a.previewUrl ? (
            <img src={a.previewUrl} alt="" className={cn("size-full object-cover", (busy || a.status === "error") && "opacity-50")} />
          ) : (
            <ImageIcon className="size-5 text-fg-subtle" />
          )}
          {busy ? (
            <span className="absolute inset-0 flex items-center justify-center bg-canvas/40">
              {a.status === "reading" ? (
                <ProgressRing value={a.progress} />
              ) : (
                <Spinner size="sm" label={`Saving ${a.name}`} className="text-fg" />
              )}
            </span>
          ) : null}
          {a.status === "error" ? (
            <span className="absolute inset-0 flex items-center justify-center">
              <AlertCircle className="size-5 text-danger-text" />
            </span>
          ) : null}
        </span>
      </Tooltip>
      <button
        type="button"
        aria-label={`Remove ${a.name}`}
        onClick={onRemove}
        className="absolute -right-1.5 -top-1.5 inline-flex size-4 items-center justify-center rounded-full border border-border bg-surface text-fg-muted shadow-xs hover:text-fg focus-ring"
      >
        <X className="size-2.5" />
      </button>
    </span>
  );
}

function ProgressRing({ value }: { value: number }) {
  const r = 7;
  const c = 2 * Math.PI * r;
  return (
    <svg viewBox="0 0 18 18" className="size-5 -rotate-90 text-fg" role="progressbar" aria-valuenow={Math.round(value * 100)} aria-valuemin={0} aria-valuemax={100}>
      <circle cx="9" cy="9" r={r} fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2.5" />
      <circle cx="9" cy="9" r={r} fill="none" stroke="currentColor" strokeWidth="2.5" strokeDasharray={`${c * value} ${c}`} />
    </svg>
  );
}
