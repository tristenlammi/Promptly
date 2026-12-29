/** Photos, videos and files in a message. A tap opens a photo or video over
 *  the chat (``Viewer``), where you go on through all of them. */
import { Download, FileText, FileX, Play } from "lucide-react";
import { useState } from "react";

import type { Attachment, RemovedAttachment } from "@/api/rooms";

import { linkFailed } from "../cache";
import { fileSize } from "../format";
import { localPic } from "../localPics";
import type { LocalFile } from "../store";
import { AnimatedAttachment, isAnimated } from "./GifViews";

export const isImage = (a: { mime: string }) => a.mime.startsWith("image/");
export const isVideo = (a: { mime: string }) => a.mime.startsWith("video/");

/** Picture types every browser shows. A phone's HEIC (and TIFF) aren't:
 *  Chrome, Firefox and Android can't draw them, so the chat shows the copy
 *  the server made instead, and the original is there to download. */
const SHOWN_EVERYWHERE = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif", "image/bmp", "image/x-icon", "image/vnd.microsoft.icon"];

/** The picture to show full size: the original when browsers can draw it. */
export function viewUrl(a: Pick<Attachment, "mime" | "url" | "thumb_url">): string {
  return SHOWN_EVERYWHERE.includes(a.mime.toLowerCase()) ? a.url : (a.thumb_url ?? a.url);
}

/** A picture that can't be drawn says so (a link that ran out gets a fresh
 *  one by itself), rather than showing a broken one. */
function Picture({ src, name }: { src: string; name: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (failed === src)
    return (
      <span className="rm-pic-failed" data-testid="picture-failed">
        <FileText className="h-5 w-5" aria-hidden />
        <span className="max-w-full truncate">{name}</span>
        <span>Can't show this picture here</span>
      </span>
    );
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => {
        if (!linkFailed(src)) setFailed(src);
      }}
    />
  );
}

const MOST = 6;

interface Tile {
  key: string;
  label: string;
  src: string | null;
  video: boolean;
  /** A video without a picture of itself: its first frame. */
  frame?: string;
  ratio?: number;
  name: string;
}

function Grid({ tiles, onOpen, busy }: { tiles: Tile[]; onOpen?: (key: string) => void; busy?: boolean }) {
  const shown = tiles.slice(0, MOST);
  const n = Math.min(tiles.length, MOST);
  // One photo keeps its own shape, within reason; it takes its room at once.
  const ratio = n === 1 ? Math.min(1.9, Math.max(0.72, shown[0].ratio ?? 4 / 3)) : undefined;
  return (
    <div className="rm-pics" data-n={n} data-busy={busy || undefined} style={ratio ? { aspectRatio: String(ratio), width: `min(100%, ${Math.round(Math.min(380, 420 * ratio))}px)` } : undefined}>
      {shown.map((t, i) => {
        const inner = (
          <>
            {t.src ? <Picture src={t.src} name={t.name} /> : t.frame ? <video src={`${t.frame}#t=0.1`} preload="metadata" muted playsInline tabIndex={-1} aria-hidden /> : <span className="rm-pic-failed">{t.name}</span>}
            {t.video && <Play className="rm-play" aria-hidden />}
            {i === MOST - 1 && tiles.length > MOST && <span className="rm-pics-more">+{tiles.length - MOST + 1}</span>}
          </>
        );
        return onOpen ? (
          <button key={t.key} type="button" data-photo={t.key} onClick={() => onOpen(t.key)} aria-label={t.label}>
            {inner}
          </button>
        ) : (
          <span key={t.key}>{inner}</span>
        );
      })}
    </div>
  );
}

export function Pictures({ attachments, onOpen }: { attachments: Attachment[]; onOpen: (id: string) => void }) {
  // GIFs play on their own, one each; stills and videos share the grid.
  const moving = attachments.filter((a) => isImage(a) && isAnimated(a));
  const media = attachments.filter((a) => (isImage(a) && !isAnimated(a)) || isVideo(a));
  if (!moving.length && !media.length) return null;
  return (
    <>
      {media.length > 0 && (
        <Grid
          onOpen={onOpen}
          tiles={media.map((a, i) => ({
            key: a.id,
            name: a.filename,
            label: `Open ${isVideo(a) ? "video" : "photo"}${media.length > 1 ? ` ${i + 1} of ${media.length}` : ""}`,
            src: localPic(a.id) ?? a.thumb_url ?? (isVideo(a) ? null : a.url),
            video: isVideo(a),
            frame: isVideo(a) ? a.url : undefined,
            ratio: a.width && a.height ? a.width / a.height : undefined,
          }))}
        />
      )}
      {moving.map((a) => (
        <AnimatedAttachment key={a.id} a={a} onOpen={() => onOpen(a.id)} />
      ))}
    </>
  );
}

/** What you sent a moment ago, from this device, while it's going up. */
export function LocalPictures({ files }: { files: LocalFile[] }) {
  const media = files.filter((f) => f.url && (isImage(f) || isVideo(f)));
  const rest = files.filter((f) => !media.includes(f));
  return (
    <>
      {media.length > 0 && <Grid busy tiles={media.map((f, i) => ({ key: `${i}`, name: f.name, label: f.name, src: isVideo(f) ? null : f.url, video: isVideo(f), frame: isVideo(f) ? f.url! : undefined, ratio: f.ratio }))} />}
      {rest.map((f, i) => (
        <FileLine key={i} name={f.name} size={f.size} />
      ))}
    </>
  );
}

function FileLine({ name, size, url }: { name: string; size: number; url?: string }) {
  const inner = (
    <>
      <FileText className="h-5 w-5 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">
        <b>{name}</b>
        <small>{fileSize(size)}</small>
      </span>
      {url && <Download className="h-4 w-4 shrink-0 text-[var(--text-muted)]" aria-hidden />}
    </>
  );
  return url ? (
    <a className="rm-file" href={url} download={name} target="_blank" rel="noopener noreferrer">
      {inner}
    </a>
  ) : (
    <span className="rm-file">{inner}</span>
  );
}

export function Files({ attachments }: { attachments: Attachment[] }) {
  return (
    <>
      {attachments.map((a) => (
        <FileLine key={a.id} name={a.filename} size={a.size} url={a.url} />
      ))}
    </>
  );
}

/** Files the sender has since removed: the name stays, so the message still
 *  makes sense, and there is nothing to open. */
export function RemovedFiles({ removed }: { removed?: RemovedAttachment[] }) {
  return (
    <>
      {(removed ?? []).map((a) => (
        <span key={a.id} className="rm-file" data-gone>
          <FileX className="h-5 w-5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">
            <b>{a.mime.startsWith("audio/") && /^voice/i.test(a.filename) ? "Voice message" : a.filename}</b>
            <small>File removed</small>
          </span>
        </span>
      ))}
    </>
  );
}
