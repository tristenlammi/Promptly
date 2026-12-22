import { ImageIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Dialog, Tooltip } from "@/components/ui";
import { errorMessage } from "@/lib/engine/types";
import { basename } from "@/lib/format";
import { cachedAttachment, loadAttachment } from "./attachments";

type Shown = { status: "waiting" } | { status: "loading" } | { status: "ready"; url: string } | { status: "failed"; reason: string };

/**
 * A picture sent with a message: a small thumbnail, read from the engine only once it scrolls
 * into view; a plain tile with the file's name while it loads or when it cannot be read; a click
 * shows it larger.
 */
export function AttachmentThumb({ threadId, path }: { threadId: string; path: string }) {
  const name = basename(path);
  const box = useRef<HTMLButtonElement>(null);
  const [shown, setShown] = useState<Shown>(() => {
    const url = cachedAttachment(threadId, path);
    return url ? { status: "ready", url } : { status: "waiting" };
  });
  const [big, setBig] = useState(false);

  useEffect(() => {
    const kept = cachedAttachment(threadId, path);
    if (kept) {
      setShown({ status: "ready", url: kept });
      return;
    }
    const el = box.current;
    let cancelled = false;
    const load = () => {
      setShown({ status: "loading" });
      loadAttachment(threadId, path).then(
        (url) => !cancelled && setShown({ status: "ready", url }),
        (e: unknown) => !cancelled && setShown({ status: "failed", reason: errorMessage(e) }),
      );
    };
    if (!el || typeof IntersectionObserver === "undefined") {
      load();
      return () => {
        cancelled = true;
      };
    }
    const watcher = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        watcher.disconnect();
        load();
      }
    });
    watcher.observe(el);
    return () => {
      cancelled = true;
      watcher.disconnect();
    };
  }, [threadId, path]);

  if (shown.status === "ready") {
    return (
      <>
        <Tooltip content={path}>
          <button
            type="button"
            onClick={() => setBig(true)}
            className="block overflow-hidden rounded-md border border-border bg-surface focus-ring"
            aria-label={`Picture: ${name}. Click to see it larger`}
          >
            <img src={shown.url} alt={name} className="block h-14 max-w-32 object-cover" draggable={false} />
          </button>
        </Tooltip>
        <Dialog open={big} onOpenChange={setBig} title={name} size="xl">
          <div className="flex justify-center overflow-auto pb-3">
            <img src={shown.url} alt={name} className="max-h-[60vh] max-w-full object-contain" />
          </div>
        </Dialog>
      </>
    );
  }

  const failed = shown.status === "failed";
  return (
    <Tooltip content={failed ? `${path}: ${shown.reason}` : path}>
      <button
        ref={box}
        type="button"
        disabled
        className="inline-flex h-14 w-20 flex-col items-center justify-center gap-1 rounded-md border border-border bg-surface text-fg-subtle disabled:cursor-default"
        aria-label={failed ? `Picture: ${name} (could not be shown)` : `Picture: ${name}`}
      >
        <ImageIcon className="size-4" aria-hidden />
        <span className="max-w-[72px] truncate text-2xs">{name}</span>
      </button>
    </Tooltip>
  );
}
