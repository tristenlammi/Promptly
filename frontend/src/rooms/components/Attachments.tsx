import { ChevronLeft, ChevronRight, Download, FileText, FileX, X } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import type { Attachment, RemovedAttachment } from "@/api/rooms";
import { cn } from "@/utils/cn";

import { linkFailed } from "../cache";
import { fileSize } from "../format";
import { AnimatedAttachment, isAnimated } from "./GifViews";

export function isImage(a: Pick<Attachment, "mime">) {
  return a.mime.startsWith("image/");
}

/** Picture types every browser shows. A phone's HEIC (and TIFF) aren't:
 *  Chrome, Firefox and Android can't draw them, so the chat shows the copy
 *  the server made instead, and the original is there to download. */
const SHOWN_EVERYWHERE = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif", "image/bmp", "image/x-icon", "image/vnd.microsoft.icon"];

/** The picture to show full size: the original when browsers can draw it. */
export function viewUrl(a: Pick<Attachment, "mime" | "url" | "thumb_url">): string {
  return SHOWN_EVERYWHERE.includes(a.mime.toLowerCase()) ? a.url : (a.thumb_url ?? a.url);
}

/** A picture in the chat. If it can't be drawn (a link that ran out gets a
 *  fresh one by itself; a format this browser can't show doesn't), it
 *  says so and offers the file, rather than a broken picture. */
function Picture({ a, src, className }: { a: Attachment; src: string; className?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (failed === src) {
    return (
      <span className="flex h-full min-h-[96px] w-full flex-col items-center justify-center gap-1 p-3 text-center text-xs text-[var(--text-muted)]" data-testid="picture-failed">
        <FileText className="h-5 w-5" aria-hidden />
        <span className="max-w-full truncate">{a.filename}</span>
        <span>Can't show this picture here</span>
      </span>
    );
  }
  return (
    <img
      src={src}
      alt={a.filename}
      loading="lazy"
      className={className}
      onError={() => {
        if (!linkFailed(src)) setFailed(src);
      }}
    />
  );
}

export function isVideo(a: Pick<Attachment, "mime">) {
  return a.mime.startsWith("video/");
}

export function AttachmentList({ attachments, saveable }: { attachments: Attachment[]; /** GIFs get a "Save" button (sent messages only). */ saveable?: boolean }) {
  const [open, setOpen] = useState<number | null>(null);
  const all = attachments.filter(isImage);
  // GIFs play on their own, one each; stills share the grid.
  const moving = all.filter(isAnimated);
  const images = all.filter((a) => !isAnimated(a));
  // A video plays where it is (one from the camera, or any you attach).
  const videos = attachments.filter(isVideo);
  const files = attachments.filter((a) => !isImage(a) && !isVideo(a));
  if (!attachments.length) return null;
  return (
    <div className="mt-1 flex flex-col gap-1.5">
      {images.length > 0 && (
        <div
          className={cn(
            "grid max-w-[min(100%,420px)] gap-1 overflow-hidden rounded-xl",
            images.length === 1 ? "grid-cols-1" : images.length === 2 || images.length === 4 ? "grid-cols-2" : "grid-cols-3",
          )}
        >
          {images.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => setOpen(all.indexOf(a))}
              aria-label={`Open ${a.filename}`}
              className="group relative block overflow-hidden bg-[var(--surface-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              style={
                images.length === 1 && a.width && a.height
                  ? { aspectRatio: `${a.width} / ${a.height}`, maxHeight: 340 }
                  : { aspectRatio: "1 / 1" }
              }
            >
              <Picture
                a={a}
                src={a.thumb_url ?? a.url}
                className={cn("h-full w-full transition group-hover:brightness-95", images.length === 1 ? "object-contain" : "object-cover")}
              />
            </button>
          ))}
        </div>
      )}
      {moving.map((a) => (
        <AnimatedAttachment key={a.id} a={a} saveable={saveable} onOpen={() => setOpen(all.indexOf(a))} />
      ))}
      {videos.map((a) => (
        <video
          key={a.id}
          src={a.url}
          controls
          playsInline
          preload="metadata"
          aria-label={a.filename}
          className="max-h-[340px] w-fit max-w-[min(100%,420px)] rounded-xl bg-black"
        />
      ))}
      {files.map((a) => (
        <a
          key={a.id}
          href={a.url}
          download={a.filename}
          target="_blank"
          rel="noopener noreferrer"
          className="flex w-fit max-w-full items-center gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 hover:bg-[var(--hover)]"
        >
          <FileText className="h-5 w-5 shrink-0 text-[var(--accent-text)]" />
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-sm font-medium text-[var(--text)]">{a.filename}</span>
            <span className="text-xs text-[var(--text-muted)]">{fileSize(a.size)}</span>
          </span>
          <Download className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
        </a>
      ))}
      {open !== null && <Lightbox images={all} index={open} onIndex={setOpen} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** Files the sender has since removed: the name stays, so the message
 *  still makes sense, and there is nothing to open. */
export function RemovedAttachments({ removed }: { removed?: RemovedAttachment[] }) {
  if (!removed?.length) return null;
  return (
    <div className="mt-1 flex flex-col gap-1.5">
      {removed.map((a) => (
        <div
          key={a.id}
          className="flex w-fit max-w-full items-center gap-2.5 rounded-xl border border-dashed border-[var(--border)] px-3 py-2 text-[var(--text-muted)]"
        >
          <FileX className="h-5 w-5 shrink-0" />
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-sm">{a.mime.startsWith("audio/") && /^voice/i.test(a.filename) ? "Voice message" : a.filename}</span>
            <span className="text-xs">File removed</span>
          </span>
        </div>
      ))}
    </div>
  );
}

export function Lightbox({
  images,
  index,
  onIndex,
  onClose,
}: {
  images: Attachment[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
}) {
  const a = images[index];
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      } else if (e.key === "ArrowLeft" && index > 0) onIndex(index - 1);
      else if (e.key === "ArrowRight" && index < images.length - 1) onIndex(index + 1);
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [index, images.length, onClose, onIndex]);
  if (!a) return null;
  const btn =
    "flex h-11 w-11 items-center justify-center rounded-full bg-black/50 text-white hover:bg-black/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white";
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={a.filename} className="fixed inset-0 z-[90] flex flex-col bg-black/90" onClick={onClose}>
      <div className="flex items-center justify-between gap-2 p-3 pt-safe" onClick={(e) => e.stopPropagation()}>
        <span className="truncate text-sm text-white/80">
          {a.filename} {images.length > 1 && `· ${index + 1} of ${images.length}`}
        </span>
        <div className="flex gap-2">
          <a href={a.url} download={a.filename} target="_blank" rel="noopener noreferrer" aria-label="Download" className={btn}>
            <Download className="h-5 w-5" />
          </a>
          <button type="button" aria-label="Close" onClick={onClose} className={btn}>
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center p-2 pb-safe">
        <img src={viewUrl(a)} alt={a.filename} className="max-h-full max-w-full object-contain" onClick={(e) => e.stopPropagation()} onError={() => linkFailed(viewUrl(a))} />
        {index > 0 && (
          <button
            type="button"
            aria-label="Previous image"
            className={cn(btn, "absolute left-3 top-1/2 -translate-y-1/2")}
            onClick={(e) => {
              e.stopPropagation();
              onIndex(index - 1);
            }}
          >
            <ChevronLeft className="h-6 w-6" />
          </button>
        )}
        {index < images.length - 1 && (
          <button
            type="button"
            aria-label="Next image"
            className={cn(btn, "absolute right-3 top-1/2 -translate-y-1/2")}
            onClick={(e) => {
              e.stopPropagation();
              onIndex(index + 1);
            }}
          >
            <ChevronRight className="h-6 w-6" />
          </button>
        )}
      </div>
    </div>,
    document.body,
  );
}
