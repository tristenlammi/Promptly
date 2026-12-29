import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import DOMPurify from "dompurify";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Copy as CopyIcon,
  Download,
  Loader2,
  Pencil,
  Share2,
  Star,
  X,
  MessageSquareText,
  Sparkles,
  FilePen,
  FileSpreadsheet,
} from "lucide-react";

import { apiClient } from "@/api/client";
import { pdfApi } from "@/api/pdf";
import { useQueryClient } from "@tanstack/react-query";
import { confirm } from "@/components/shared/ConfirmDialog";
import {
  filesApi,
  type FileItem,
  type SignedUrls,
} from "@/api/files";
import { Button } from "@/components/shared/Button";
import { CodeArtifactView } from "@/components/codeArtifacts/CodeArtifactView";
import { GranteesPill } from "@/components/files/GranteesPill";
import { askAboutFiles } from "@/components/files/askAbout";
import { ConvertWithAi } from "@/components/files/ConvertWithAi";
import { OfficeTextPreview, SpreadsheetPreview, WordPreview } from "@/components/files/OfficePreviews";
import { resolveAssetsInHtml } from "@/lib/assetLinks";
import { isSpreadsheetFile, openSpreadsheetAsSheet } from "@/lib/office/sheetActions";
import { isWordFile, openWordAsDocument } from "@/lib/office/wordActions";
import {
  artifactLanguageFromFile,
  type ArtifactLanguage,
} from "@/components/codeArtifacts/previewable";
import { anyLayer } from "@/components/shared/overlayStack";
import { cn } from "@/utils/cn";

import { ZoomStage } from "./ZoomStage";
import { useRecordOpen } from "@/hooks/useRecordOpen";

import { useAskPage } from "@/components/ask/context";
import {
  classifyMime,
  downloadAuthed,
  extractError,
  humanSize,
  languageFromFilename,
  type PreviewKind,
} from "./helpers";

interface FilePreviewModalProps {
  open: boolean;
  /** The currently previewed file. ``null`` closes the modal. */
  file: FileItem | null;
  /** The sibling list — lets Prev/Next walk through e.g. search hits
   *  or a folder listing. When omitted the arrows are hidden. */
  siblings?: FileItem[];
  onClose: () => void;
  /** Select a new file to preview. Called by Prev/Next. */
  onSelect?: (file: FileItem) => void;
  /** Optional Star toggle — if provided the modal renders a star
   *  button in the toolbar. */
  onToggleStar?: (file: FileItem) => void;
  /** Optional Share trigger — opens the ShareLinkDialog upstream. */
  onShare?: (file: FileItem) => void;
  /** Optional Edit trigger — only rendered for Drive Documents. The
   *  parent wires this to open the DocumentEditorModal. */
  onEdit?: (file: FileItem) => void;
  /** Optional "Copy to my files" trigger. Only renders the action
   *  when the caller is a grantee with ``can_copy=true`` on this
   *  file. The parent wires this to ``filesApi.copyFileToMine``
   *  + a query refetch + toast. */
  onCopyToMine?: (file: FileItem) => void;
  /** Open a PDF at this page — a chat citation's link (WP-5.2). */
  initialPage?: number;
}

// Hosts allowed as <iframe> embeds inside rendered documents — matches
// what the TipTap editor actually emits. Anything else is stripped.
const ALLOWED_EMBED_SRC =
  /^https:\/\/(www\.youtube-nocookie\.com|www\.youtube\.com|player\.vimeo\.com)\//i;

/** Remove any <iframe> whose src isn't on the embed-host allowlist from
 *  an already-DOMPurify-sanitized HTML string. Parsed in an inert
 *  document so nothing executes during the scrub. */
function stripDisallowedIframes(sanitizedHtml: string): string {
  try {
    const doc = new DOMParser().parseFromString(sanitizedHtml, "text/html");
    doc.querySelectorAll("iframe").forEach((el) => {
      if (!ALLOWED_EMBED_SRC.test(el.getAttribute("src") || "")) el.remove();
    });
    return doc.body.innerHTML;
  } catch {
    // If parsing fails, fall back to dropping all iframes.
    return sanitizedHtml.replace(/<iframe[\s\S]*?<\/iframe>/gi, "");
  }
}

/**
 * Stage 1 preview surface — the main new UX for Drive.
 *
 * We purposefully use `<iframe>` for PDFs (no new dep) and the
 * existing ``rehype-highlight`` chunk that already ships for the
 * chat bubble renderer (so code highlighting doesn't double the
 * bundle). Binary types fall back to a metadata card + Download
 * button.
 *
 * Keyboard handlers are wired at the modal level:
 *   - Esc      — close
 *   - ←  /  →  — Prev / Next (when siblings are provided)
 *   - Space    — toggle Prev/Next focus to the nearest sibling
 */
export function FilePreviewModal({
  open,
  file,
  siblings,
  onClose,
  onSelect,
  onToggleStar,
  onShare,
  onEdit,
  onCopyToMine,
  initialPage,
}: FilePreviewModalProps) {
  // "Ask about this" / "Summarize" from Files: the Ask panel, with this file
  // attached. Not offered inside a chat — it already is one.
  const navigate = useNavigate();
  const inFiles = useLocation().pathname.startsWith("/files");
  useRecordOpen("file", open ? file?.id : null);
  useAskPage(open && file && inFiles ? { app: "files", open: { name: file.filename, ref: { kind: "file", id: file.id } }, ideas: ["What is this about?", "What are the main points?"] } : null);
  const index = useMemo(() => {
    if (!file || !siblings?.length) return -1;
    return siblings.findIndex((s) => s.id === file.id);
  }, [file, siblings]);

  const hasPrev = index > 0;
  const hasNext = index >= 0 && siblings !== undefined && index < siblings.length - 1;

  // Unsaved changes in the PDF viewer (WP-6.5) — leaving asks first.
  const dirtyRef = useRef(false);
  // Its pages lie where the arrows to the other files would be.
  const [working, setWorking] = useState(false);
  useEffect(() => setWorking(false), [file?.id]);
  const leave = useCallback(async (go: () => void) => {
    if (dirtyRef.current) {
      const ok = await confirm({
        title: "Discard your changes?",
        message: "This PDF has changes that haven't been saved.",
        confirmLabel: "Discard",
        danger: true,
      });
      if (!ok) return;
      dirtyRef.current = false;
    }
    go();
  }, []);
  const close = useCallback(() => void leave(onClose), [leave, onClose]);
  useEffect(() => {
    dirtyRef.current = false;
  }, [file?.id]);
  useEffect(() => {
    if (!open) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current) e.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [open]);

  const goPrev = useCallback(() => {
    if (hasPrev && siblings && onSelect) void leave(() => onSelect(siblings[index - 1]));
  }, [hasPrev, siblings, onSelect, index, leave]);
  const goNext = useCallback(() => {
    if (hasNext && siblings && onSelect) void leave(() => onSelect(siblings[index + 1]));
  }, [hasNext, siblings, onSelect, index, leave]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      // Typing in a form field, the PDF search or a markup note isn't
      // navigation; arrows inside the PDF viewer scroll it.
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
      const inPdf = !!t?.closest?.("[data-pdf-viewer]");
      if (e.key === "Escape") {
        // A menu or a dialog over it takes Escape first.
        if (e.defaultPrevented || typing || anyLayer()) return;
        e.preventDefault();
        close();
      } else if (e.key === "ArrowLeft") {
        if (typing || inPdf) return;
        e.preventDefault();
        goPrev();
      } else if (e.key === "ArrowRight") {
        if (typing || inPdf) return;
        e.preventDefault();
        goNext();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, close, goPrev, goNext]);

  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  if (!open || !file) return null;

  const kind = classifyMime(file.mime_type ?? "", file.filename, file.source_kind);
  const isDocument = kind === "document";
  // Drive stage 5 — viewing a file shared *with* you (role="grantee")
  // by another Promptly user. The owner banner + copy-to-mine
  // affordance are conditionally rendered off this.
  const sharedWithMe = file.sharing?.role === "grantee";
  const canCopyToMine = sharedWithMe && file.sharing?.can_copy === true;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex flex-col bg-black/80 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="preview-title"
    >
      {/* Header — pads the iOS notch / Android status-bar inset so
          the close button is always tap-reachable, and uses larger
          touch targets (40px) than the desktop chrome.*/}
      <div className="flex shrink-0 items-center gap-2 border-b border-white/10 bg-black/40 px-3 py-2 pt-[max(env(safe-area-inset-top,0),0.5rem)] text-white md:px-4 md:py-2.5">
        <div className="min-w-0 flex-1">
          <h2
            id="preview-title"
            className="truncate text-sm font-semibold"
            title={file.filename}
          >
            {file.filename}
          </h2>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 truncate text-[11px] text-white/60">
            <span>
              {humanSize(file.size_bytes)} · {file.mime_type || "unknown"}
            </span>
            {file.sharing && (
              <GranteesPill
                sharing={file.sharing}
                variant="full"
                // Owner + has the "Share" affordance available?
                // Then the pill doubles as the fastest way to open
                // the grants modal from the preview header.
                onClick={
                  onShare && !sharedWithMe
                    ? (e) => {
                        e.stopPropagation();
                        onShare(file);
                      }
                    : undefined
                }
                className="border-white/30 bg-white/15 text-white hover:bg-white/20"
              />
            )}
          </div>
        </div>
        <div className="flex items-center gap-0.5 md:gap-1">
          {/* Owner-only edit affordance — grantees see the doc in
              read-only mode (the editor would 403 on save anyway). */}
          {isDocument && onEdit && !sharedWithMe && (
            <PreviewIconButton label="Edit" onClick={() => onEdit(file)}>
              <Pencil className="h-5 w-5 md:h-4 md:w-4" />
            </PreviewIconButton>
          )}
          {/* Copy-to-mine: only shown to grantees whose grant
              carries ``can_copy``. Owners already have the file in
              their drive and should use the share modal to
              duplicate via the standard rename flow. */}
          {canCopyToMine && onCopyToMine && (
            <PreviewIconButton
              label="Copy to my files"
              onClick={() => onCopyToMine(file)}
            >
              <CopyIcon className="h-5 w-5 md:h-4 md:w-4" />
            </PreviewIconButton>
          )}
          {onToggleStar && (
            <PreviewIconButton
              label={file.starred_at ? "Unstar" : "Star"}
              onClick={() => onToggleStar(file)}
              active={!!file.starred_at}
            >
              <Star className={cn("h-5 w-5 md:h-4 md:w-4", file.starred_at && "fill-current")} />
            </PreviewIconButton>
          )}
          {/* Share is owner-only on the new model — granting is the
              owner's prerogative. Hidden for grantees. */}
          {onShare && !sharedWithMe && (
            <PreviewIconButton label="Share" onClick={() => onShare(file)}>
              <Share2 className="h-5 w-5 md:h-4 md:w-4" />
            </PreviewIconButton>
          )}
          {inFiles && !file.trashed_at && isWordFile(file) && (
            <PreviewIconButton
              label="Open in Promptly Docs"
              onClick={() => {
                onClose();
                void openWordAsDocument(file, navigate);
              }}
            >
              <FilePen className="h-5 w-5 md:h-4 md:w-4" />
            </PreviewIconButton>
          )}
          {inFiles && !file.trashed_at && isSpreadsheetFile(file) && (
            <PreviewIconButton
              label="Open in Promptly Sheets"
              onClick={() => {
                onClose();
                void openSpreadsheetAsSheet(file, navigate);
              }}
            >
              <FileSpreadsheet className="h-5 w-5 md:h-4 md:w-4" />
            </PreviewIconButton>
          )}
          {inFiles && !file.trashed_at && (kind === "image" || kind === "pdf") && (
            <ConvertWithAi file={file} onDone={onClose} />
          )}
          {inFiles && !file.trashed_at && (
            <>
              <PreviewIconButton
                label="Ask about this"
                onClick={() => {
                  onClose();
                  askAboutFiles([file]);
                }}
              >
                <MessageSquareText className="h-5 w-5 md:h-4 md:w-4" />
              </PreviewIconButton>
              <PreviewIconButton
                label="Summarize"
                onClick={() => {
                  onClose();
                  askAboutFiles([file], "Summarize this file.");
                }}
              >
                <Sparkles className="h-5 w-5 md:h-4 md:w-4" />
              </PreviewIconButton>
            </>
          )}
          <PreviewIconButton label="Download" onClick={() => downloadAuthed(file)}>
            <Download className="h-5 w-5 md:h-4 md:w-4" />
          </PreviewIconButton>
          <PreviewIconButton label="Close" onClick={close}>
            <X className="h-5 w-5 md:h-4 md:w-4" />
          </PreviewIconButton>
        </div>
      </div>

      {(file.blob_state === "missing" || file.blob_state === "damaged") && (
        <div
          role="alert"
          className="flex shrink-0 items-center gap-2 border-b border-red-500/40 bg-red-500/15 px-4 py-2 text-sm text-red-100"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {file.blob_state === "missing"
            ? "This file's contents are missing from storage. Restore it from a backup — your admin can see it in Settings, This Promptly, Storage."
            : "This file no longer matches what was stored — it may be damaged. Restore it from a backup — your admin can see it in Settings, This Promptly, Storage."}
        </div>
      )}

      {/* Viewport */}
      <div
        className={cn(
          "relative flex min-h-0 flex-1 items-center justify-center overflow-hidden",
          kind !== "pdf" && "p-2 pb-safe md:p-4",
        )}
      >
        {/* Prev / Next arrows — rendered outside the body so they
            don't overlap pinch-zoom gestures on touch devices.
            Larger tap targets on mobile than desktop. */}
        {hasPrev && !working && (
          <button
            type="button"
            onClick={goPrev}
            aria-label="Previous file"
            className="absolute left-2 top-1/2 z-10 -translate-y-1/2 rounded-full bg-black/50 p-3 text-white transition hover:bg-black/70 md:left-4 md:p-2"
          >
            <ChevronLeft className="h-6 w-6 md:h-5 md:w-5" />
          </button>
        )}
        {hasNext && !working && (
          <button
            type="button"
            onClick={goNext}
            aria-label="Next file"
            className="absolute right-2 top-1/2 z-10 -translate-y-1/2 rounded-full bg-black/50 p-3 text-white transition hover:bg-black/70 md:right-4 md:p-2"
          >
            <ChevronRight className="h-6 w-6 md:h-5 md:w-5" />
          </button>
        )}

        <PreviewBody
          file={file}
          kind={kind}
          initialPage={initialPage}
          onSwipe={(dir) => (dir === 1 ? goNext() : goPrev())}
          onClose={close}
          onDirtyChange={(d) => {
            dirtyRef.current = d;
          }}
          onWorking={setWorking}
        />
      </div>
    </div>,
    document.body
  );
}

function PreviewIconButton({
  label,
  onClick,
  active,
  children,
}: {
  label: string;
  onClick: () => void;
  active?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className={cn(
        // 44px on mobile (Apple touch target), 32px on desktop to keep
        // the slim chrome the desktop UX expects.
        "inline-flex h-11 w-11 items-center justify-center rounded-md transition md:h-8 md:w-8",
        active
          ? "bg-yellow-400/20 text-yellow-300"
          : "text-white/80 hover:bg-white/10 hover:text-white"
      )}
    >
      {children}
    </button>
  );
}

function PreviewBody({
  file,
  kind,
  initialPage,
  onDirtyChange,
  onWorking,
  onSwipe,
  onClose,
}: {
  file: FileItem;
  kind: PreviewKind;
  initialPage?: number;
  onDirtyChange?: (dirty: boolean) => void;
  onWorking?: (working: boolean) => void;
  onSwipe?: (dir: 1 | -1) => void;
  onClose?: () => void;
}) {
  switch (kind) {
    case "image":
      return <ImagePreview file={file} onSwipe={onSwipe} onClose={onClose} />;
    case "video":
      return <VideoPreview file={file} />;
    case "pdf":
      return <PdfPreview file={file} initialPage={initialPage} onDirtyChange={onDirtyChange} onWorking={onWorking} />;
    case "document":
      return <DocumentPreview file={file} />;
    case "code_artifact":
      return <CodeArtifactPreview file={file} />;
    case "markdown":
      return <MarkdownPreview file={file} />;
    case "code":
    case "text":
      return <TextPreview file={file} kind={kind} />;
    case "word":
      return <WordPreview file={file} />;
    case "office":
      return <OfficeTextPreview file={file} />;
    case "spreadsheet":
      return <SpreadsheetPreview file={file} />;
    default:
      return <BinaryFallback file={file} />;
  }
}

// ----------------------------------------------------------------
// Image — authenticated fetch → object URL → <img>
// ----------------------------------------------------------------
// Images a browser shows as-is; anything else (an iPhone's HEIC, a TIFF, a
// camera raw) is shown through the server's renderer (WP-7.3).
const BROWSER_IMAGES = new Set(["image/png", "image/jpeg", "image/jpg", "image/gif", "image/webp", "image/bmp", "image/avif", "image/svg+xml"]);

function ImagePreview({
  file,
  onSwipe,
  onClose,
}: {
  file: FileItem;
  onSwipe?: (dir: 1 | -1) => void;
  onClose?: () => void;
}) {
  const [zoomed, setZoomed] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [original, setOriginal] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const rendered = !BROWSER_IMAGES.has((file.mime_type ?? "").toLowerCase());
  useEffect(() => {
    let revoked = false;
    let blobUrl: string | null = null;
    setUrl(null);
    setOriginal(null);
    (async () => {
      try {
        // Signed links (WP-7.5): the media worker's 1440 px preview first —
        // a fraction of a phone photo's bytes — with the original a click
        // away for photos the browser can show as they are.
        const links = await filesApi.signedUrls(file.id).catch(() => null);
        if (revoked) return;
        const direct = links?.preview ?? (!rendered ? links?.original : null);
        if (direct) {
          setUrl(direct);
          if (links?.preview && !rendered && links.original) setOriginal(links.original);
          return;
        }
        const res = await apiClient.get<Blob>(
          rendered
            ? `/files/${file.id}/thumbnail?size=1024`
            : filesApi.downloadUrl(file.id).replace(/^\/api/, ""),
          { responseType: "blob" }
        );
        if (revoked) return;
        blobUrl = URL.createObjectURL(res.data);
        setUrl(blobUrl);
      } catch (e) {
        if (!revoked)
          setErr(
            rendered
              ? "There's no preview for this kind of camera file yet. Download it to open it in a photo editor."
              : extractError(e)
          );
      }
    })();
    return () => {
      revoked = true;
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [file.id, rendered]);

  // Zoomed in: swap the small preview for the original's full detail.
  useEffect(() => {
    if (zoomed && original) {
      setUrl(original);
      setOriginal(null);
    }
  }, [zoomed, original]);

  if (err) return <PreviewError>{err}</PreviewError>;
  if (!url) return <PreviewLoading />;
  // Wheel, pinch or double-click to zoom; drag to look around; swipe
  // across for the next file (the Photos viewer's gestures).
  return (
    <ZoomStage key={file.id} onSwipe={onSwipe} onClose={onClose} onZoomChange={setZoomed}>
      <img
        src={url}
        alt={file.filename}
        className="max-h-full max-w-full select-none rounded-md object-contain shadow-2xl"
        draggable={false}
        onError={() => setErr("This picture couldn't be loaded. Close it and open it again.")}
      />
    </ZoomStage>
  );
}

// ----------------------------------------------------------------
// Video — a signed, Range-capable link straight into <video> (WP-7.5):
// it starts at once and seeks anywhere without downloading the lot.
// ----------------------------------------------------------------
function VideoPreview({ file }: { file: FileItem }) {
  const [links, setLinks] = useState<SignedUrls | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // A source the browser couldn't play (an HEVC .mp4 in some browsers);
  // wait for the web copy instead.
  const [unplayable, setUnplayable] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const load = async () => {
      try {
        const next = await filesApi.signedUrls(file.id);
        if (cancelled) return;
        setLinks(next);
        const playable = next.video && next.video !== unplayable;
        const busy = next.state === null || next.state === "pending" || next.state === "processing";
        // Still being prepared: look again in a few seconds.
        if (!playable && busy) timer = window.setTimeout(() => void load(), 4000);
      } catch (e) {
        if (!cancelled) setErr(extractError(e));
      }
    };
    void load();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [file.id, unplayable]);

  if (err) return <PreviewError>{err}</PreviewError>;
  if (!links) return <PreviewLoading />;
  const src = links.video && links.video !== unplayable ? links.video : null;
  if (src) {
    return (
      <video
        key={src}
        src={src}
        poster={links.poster ?? undefined}
        controls
        playsInline
        preload="metadata"
        aria-label={file.filename}
        onError={() => setUnplayable(src)}
        className="max-h-full max-w-full rounded-md bg-black shadow-2xl"
      />
    );
  }
  if (links.state === "failed" || links.state === "skipped") {
    return (
      <PreviewError>
        This video couldn't be made playable in the browser. Download it to watch it.
      </PreviewError>
    );
  }
  return (
    <div className="flex flex-col items-center gap-3 text-sm text-white/80">
      {links.poster && (
        <img src={links.poster} alt="" className="max-h-[60vh] max-w-full rounded-md opacity-60 shadow-2xl" />
      )}
      <div className="flex items-center gap-2" role="status">
        <Loader2 className="h-4 w-4 animate-spin" /> Preparing this video for the browser…
      </div>
    </div>
  );
}

// ----------------------------------------------------------------
// PDF — fetch the bytes through the auth header and render them with
// pdf.js.
//
// This used to hand a blob URL to an <iframe> and let the browser's
// built-in plugin do the work. That plugin isn't ours to rely on:
// Chrome's "Download PDFs instead of automatically opening them"
// setting (and any other refusal to render a plugin document) makes
// the browser *download the file and leave the frame blank* — so
// opening a preview silently dropped a file in ~/Downloads and showed
// a white rectangle. Downloading is what the Download button is for.
//
// pdf.js is lazy-loaded so the ~350 kB only arrives for people who
// actually open a PDF.
// ----------------------------------------------------------------
// WP-6.5: the full viewer — text, search, forms, markup, page tools and
// Save (a new version) for anyone who can edit the file.
const PdfViewer = lazy(() => import("./pdf/PdfViewer").then((m) => ({ default: m.PdfViewer })));

function PdfPreview({
  file,
  initialPage,
  onDirtyChange,
  onWorking,
}: {
  file: FileItem;
  initialPage?: number;
  onDirtyChange?: (dirty: boolean) => void;
  onWorking?: (working: boolean) => void;
}) {
  const qc = useQueryClient();
  const [loaded, setLoaded] = useState<{ data: ArrayBuffer; revision: string | null; canEdit: boolean; tools: boolean } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setLoaded(null);
    setErr(null);
    (async () => {
      try {
        const [{ data, revision }, info] = await Promise.all([
          pdfApi.load(file.id),
          // Not every PDF is editable here (a chat-made one is rebuilt from
          // its Markdown) — those just open read-only.
          pdfApi.info(file.id).catch(() => null),
        ]);
        if (cancelled) return;
        setLoaded({ data, revision, canEdit: !!info?.can_edit && !file.trashed_at, tools: !!info && !file.trashed_at });
      } catch (e) {
        if (!cancelled) setErr(extractError(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [file.id, file.trashed_at, reloads]);

  if (err) return <PreviewError>{err}</PreviewError>;
  if (!loaded) return <PreviewLoading />;
  const mine = file.sharing?.role !== "grantee";
  return (
    <Suspense fallback={<PreviewLoading />}>
      <PdfViewer
        key={`${file.id}-${reloads}`}
        fileId={file.id}
        filename={file.filename}
        data={loaded.data}
        revision={loaded.revision}
        canEdit={loaded.canEdit}
        tools={loaded.tools}
        copyFolderId={mine ? file.folder_id : null}
        initialPage={initialPage}
        onDirtyChange={onDirtyChange}
        onWorking={onWorking}
        onChanged={() =>
          void qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0] ?? "").startsWith("files-") })
        }
        onReload={() => setReloads((n) => n + 1)}
      />
    </Suspense>
  );
}

// ----------------------------------------------------------------
// Drive Document — fetch the HTML snapshot written by the Hocuspocus
// -> backend snapshot pipeline, sanitize with DOMPurify (belt +
// braces; the backend already sanitizes) and render inside a
// prose-styled shell. Opens via the Edit button on the header.
// ----------------------------------------------------------------
/** Render a document's LaTeX (``data-latex`` on inline / block maths,
 *  WP-4.5) with KaTeX, which is only fetched when there's maths. */
async function renderDocMath(html: string): Promise<string> {
  if (!html.includes("data-latex")) return html;
  try {
    const { default: katex } = await import("katex");
    const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
    doc.querySelectorAll<HTMLElement>("[data-latex]").forEach((el) => {
      const latex = el.getAttribute("data-latex") ?? "";
      el.innerHTML = katex.renderToString(latex, {
        displayMode: el.getAttribute("data-type") === "block-math",
        throwOnError: false,
      });
    });
    return doc.body.innerHTML;
  } catch {
    return html; // the LaTeX source still reads
  }
}

function DocumentPreview({ file }: { file: FileItem }) {
  const [html, setHtml] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await apiClient.get<Blob>(
          filesApi.downloadUrl(file.id).replace(/^\/api/, ""),
          { responseType: "blob" }
        );
        const body = await res.data.text();
        if (cancelled) return;
        // ADD_TAGS covers the TipTap-specific elements we emit
        // server-side (details/summary, <audio>, YouTube iframe).
        const sanitized = DOMPurify.sanitize(body, {
          ADD_TAGS: ["iframe", "details", "summary", "audio", "source"],
          ADD_ATTR: [
            "allow",
            "allowfullscreen",
            "frameborder",
            "scrolling",
            "controls",
            "src",
            "type",
            "target",
            "rel",
            "data-type",
            "data-checked",
          ],
          FORBID_TAGS: ["script", "style"],
        });
        // Constrain <iframe src> to an allowlist. The editor only emits
        // youtube-nocookie embeds, but a tampered/shared document blob
        // could carry <iframe src="https://evil/"> that DOMPurify keeps
        // (src is in ADD_ATTR). Post-process the sanitized string in a
        // throwaway document and drop any iframe whose src isn't allowed.
        const safe = await resolveAssetsInHtml(await renderDocMath(stripDisallowedIframes(sanitized)));
        if (cancelled) return;
        setHtml(safe);
      } catch (e) {
        if (!cancelled) setErr(extractError(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [file.id, file.updated_at]);

  if (err) return <PreviewError>{err}</PreviewError>;
  if (html === null) return <PreviewLoading />;
  if (!html.trim()) {
    return (
      <div className="flex h-full w-full max-w-4xl flex-col items-center justify-center rounded-md bg-[var(--bg)] px-6 py-10 text-center text-sm text-[var(--text-muted)] shadow-2xl">
        <div className="mb-2 text-base font-medium text-[var(--text)]">
          This document is empty
        </div>
        <div>Click Edit in the header to start writing.</div>
      </div>
    );
  }
  return (
    <div className="h-full w-full max-w-4xl overflow-y-auto rounded-md bg-[var(--bg)] px-6 py-5 text-[var(--text)] shadow-2xl">
      {/* Reuse the editor's stylesheet so the preview is pixel-identical
          to what the user just typed — no surprise re-layout when the
          modal switches from edit to read-only. */}
      <div className="promptly-doc" dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}

// ----------------------------------------------------------------
// Markdown / Text / Code — fetch as text, cap at 512KB to keep the
// bundle-compiled highlighter from choking. Uses the exact same
// ReactMarkdown pipeline as MessageBubble so chat renderer stays
// in one place bundle-wise.
// ----------------------------------------------------------------
const TEXT_PREVIEW_CAP = 512 * 1024;

function useTextContent(file: FileItem): {
  text: string | null;
  err: string | null;
  truncated: boolean;
} {
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setText(null);
    setErr(null);
    setTruncated(false);
    (async () => {
      try {
        const res = await apiClient.get<Blob>(
          filesApi.downloadUrl(file.id).replace(/^\/api/, ""),
          { responseType: "blob", signal: controller.signal }
        );
        const fullSize = file.size_bytes;
        const blob = res.data;
        const slice =
          fullSize > TEXT_PREVIEW_CAP ? blob.slice(0, TEXT_PREVIEW_CAP) : blob;
        const body = await slice.text();
        if (controller.signal.aborted) return;
        setText(body);
        setTruncated(fullSize > TEXT_PREVIEW_CAP);
      } catch (e) {
        if (controller.signal.aborted) return;
        setErr(extractError(e));
      }
    })();
    return () => controller.abort();
  }, [file.id, file.size_bytes]);
  return { text, err, truncated };
}

function MarkdownPreview({ file }: { file: FileItem }) {
  const { text, err, truncated } = useTextContent(file);
  if (err) return <PreviewError>{err}</PreviewError>;
  if (text === null) return <PreviewLoading />;
  return (
    <div className="h-full w-full max-w-4xl overflow-y-auto rounded-md bg-[var(--bg)] px-6 py-5 text-[var(--text)] shadow-2xl">
      {truncated && <TruncatedBanner />}
      <div className="prose prose-sm max-w-none dark:prose-invert">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          rehypePlugins={[rehypeHighlight]}
        >
          {text}
        </ReactMarkdown>
      </div>
    </div>
  );
}

function TextPreview({ file, kind }: { file: FileItem; kind: PreviewKind }) {
  const { text, err, truncated } = useTextContent(file);
  if (err) return <PreviewError>{err}</PreviewError>;
  if (text === null) return <PreviewLoading />;
  const lang = kind === "code" ? languageFromFilename(file.filename) : undefined;
  // Wrap ``text`` in a fenced code block and run it through the
  // exact same ReactMarkdown pipeline so syntax highlighting comes
  // "for free" without us pulling in a second highlighter.
  const wrapped = "```" + (lang ?? "") + "\n" + text + "\n```";
  return (
    <div className="h-full w-full max-w-5xl overflow-y-auto rounded-md bg-[var(--bg)] px-5 py-4 text-[var(--text)] shadow-2xl">
      {truncated && <TruncatedBanner />}
      <div className="prose prose-sm max-w-none dark:prose-invert">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          rehypePlugins={[rehypeHighlight]}
        >
          {wrapped}
        </ReactMarkdown>
      </div>
    </div>
  );
}

function TruncatedBanner() {
  return (
    <div className="mb-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
      Preview truncated — download the file to see the full contents.
    </div>
  );
}

// ----------------------------------------------------------------
// Code artifact — the same Preview/Code tabbed experience the chat
// side panel uses. Previewable languages (HTML, SVG, Markdown,
// JSON, CSV) land here so that a file saved from a chat artifact
// panel re-opens in Drive with an identical UI. The code editor
// is mounted read-only: edits in the Drive preview modal would be
// misleading without a Save action (writes to Drive files use the
// dedicated upload / update APIs), and read-only is exactly what
// the rest of the modal's text/code/document surfaces already do.
// ----------------------------------------------------------------
function CodeArtifactPreview({ file }: { file: FileItem }) {
  const { text, err, truncated } = useTextContent(file);
  const language = useMemo<ArtifactLanguage>(() => {
    const resolved = artifactLanguageFromFile(file.mime_type, file.filename);
    return resolved ?? "plain";
  }, [file.mime_type, file.filename]);

  if (err) return <PreviewError>{err}</PreviewError>;
  if (text === null) return <PreviewLoading />;

  return (
    <div className="flex h-full w-full max-w-5xl flex-col overflow-hidden rounded-md bg-[var(--bg)] text-[var(--text)] shadow-2xl">
      {truncated && (
        <div className="shrink-0 px-3 pt-3">
          <TruncatedBanner />
        </div>
      )}
      <div className="min-h-0 flex-1">
        <CodeArtifactView source={text} language={language} readOnly />
      </div>
    </div>
  );
}

function BinaryFallback({ file }: { file: FileItem }) {
  return (
    <div className="rounded-md border border-[var(--border)] bg-[var(--bg)] p-8 text-center text-[var(--text)] shadow-2xl">
      <h3 className="text-base font-semibold">No preview available</h3>
      <p className="mt-1 text-sm text-[var(--text-muted)]">
        {file.filename} is a binary file that can't be previewed in the
        browser.
      </p>
      <div className="mt-5">
        <Button
          variant="primary"
          size="sm"
          leftIcon={<Download className="h-3.5 w-3.5" />}
          onClick={() => downloadAuthed(file)}
        >
          Download
        </Button>
      </div>
      <div className="mt-3 text-xs text-[var(--text-muted)]">
        {humanSize(file.size_bytes)} · {file.mime_type || "unknown"}
      </div>
    </div>
  );
}

function PreviewLoading() {
  return (
    <div className="flex items-center gap-2 text-sm text-white/80">
      <Loader2 className="h-4 w-4 animate-spin" /> Loading preview…
    </div>
  );
}

function PreviewError({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-md border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-200">
      {children}
    </div>
  );
}
