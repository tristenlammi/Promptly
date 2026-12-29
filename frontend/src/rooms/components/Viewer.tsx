/**
 * Every photo and video of a chat, one after the other, whichever message
 * they came in: swipe, the arrow keys or the two arrows. It opens out of the
 * picture you tapped. From here a photo is answered, saved to your own Photos
 * (a copy that's yours), or taken to Porch.
 */
import { ChevronLeft, ChevronRight, CornerUpLeft, Download, House, ImageDown, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";

import { roomsApi, type Bootstrap, type MediaItem } from "@/api/rooms";
import { isTopLayer, lockScroll, pushLayer, removeLayer, trapTab } from "@/components/shared/overlayStack";
import { useAllApps } from "@/items/navApps";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { shortName } from "../cache";
import { dayLabel, timeOf } from "../format";
import { calm, EASE } from "../motion";
import { isVideo, viewUrl } from "./Pictures";

/** Your own copy, with the way to it. */
export async function savePhotos(ids: string[], openPhotos: (fileId: string) => void) {
  let last = "";
  let failed: unknown = null;
  for (const id of ids) {
    try {
      last = await roomsApi.savePhoto(id);
    } catch (err) {
      failed = err;
    }
  }
  if (last) {
    const file = last;
    toast.success(ids.length > 1 ? "Saved to your Photos, copies of your own" : "Saved to your Photos, a copy of your own", { action: { label: "Look", onClick: () => openPhotos(file) } });
  }
  if (failed) toast.error(apiErrorMessage(failed, "That couldn't be saved. Try again."));
}

const SIDES = 1;

export function Viewer({
  b,
  items,
  at,
  onAt,
  onOlder,
  onClose,
  onReply,
}: {
  b: Bootstrap;
  /** Oldest first, as the chat has them. */
  items: MediaItem[];
  at: string;
  onAt: (id: string) => void;
  /** Near the oldest one here: more of them, if there are. */
  onOlder: () => void;
  onClose: () => void;
  onReply?: (p: MediaItem) => void;
}) {
  const navigate = useNavigate();
  const { all } = useAllApps();
  const porch = all.some((a) => a.id === "porch");
  const root = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const i = Math.max(
    0,
    items.findIndex((p) => p.id === at),
  );
  const item = items[i];
  const [bare, setBare] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const leaving = useRef(false);

  const close = useCallback(() => {
    if (leaving.current) return;
    leaving.current = true;
    const el = root.current;
    if (!el || calm()) return onClose();
    el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: "ease-out", fill: "forwards" }).finished.then(onClose, onClose);
  }, [onClose]);
  const closeRef = useRef(close);
  closeRef.current = close;

  // It grows out of the picture that was tapped.
  useLayoutEffect(() => {
    if (calm()) return;
    const from = document.querySelector<HTMLElement>(`[data-photo="${CSS.escape(at)}"]`)?.getBoundingClientRect();
    const pic = root.current?.querySelector<HTMLElement>(`[data-slide="${CSS.escape(at)}"] :is(img,video)`);
    root.current?.animate([{ backgroundColor: "transparent" }, {}], { duration: 220, easing: "ease-out" });
    if (!from || !pic) return;
    const to = pic.getBoundingClientRect();
    if (!to.width || !from.width) return;
    const k = Math.max(from.width / to.width, from.height / to.height);
    pic.animate([{ transform: `translate(${from.left + from.width / 2 - to.left - to.width / 2}px, ${from.top + from.height / 2 - to.top - to.height / 2}px) scale(${k})` }, { transform: "none" }], { duration: 320, easing: EASE });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- as it opens
  }, []);

  useEffect(() => {
    const layer = pushLayer();
    const free = lockScroll();
    const had = document.activeElement as HTMLElement | null;
    root.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (!isTopLayer(layer)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeRef.current();
      } else if (e.key === "Tab") trapTab(e, root.current);
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      removeLayer(layer);
      free();
      if (had?.isConnected) had.focus({ preventScroll: true });
    };
  }, []);

  // The one in the middle is the one it's about. Set by script when it's
  // changed by the keys or the arrows; read from the scroll after a swipe.
  const mine = useRef(at);
  useLayoutEffect(() => {
    const el = strip.current;
    const slide = el?.querySelector<HTMLElement>(`[data-slide="${CSS.escape(at)}"]`);
    if (!el || !slide || (mine.current === at && Math.abs(el.scrollLeft - slide.offsetLeft) < 4)) return;
    const jump = mine.current === at;
    mine.current = at;
    el.scrollTo({ left: slide.offsetLeft, behavior: jump || calm() ? "auto" : "smooth" });
  }, [at, items]);
  const settle = useRef(0);
  const onScroll = () => {
    window.clearTimeout(settle.current);
    settle.current = window.setTimeout(() => {
      const el = strip.current;
      if (!el) return;
      const got = items[Math.round(el.scrollLeft / el.clientWidth)];
      if (got && got.id !== at) {
        mine.current = got.id;
        onAt(got.id);
      }
    }, 90);
  };
  useEffect(() => () => window.clearTimeout(settle.current), []);
  useEffect(() => {
    if (i < 4) onOlder();
  }, [i, onOlder]);

  const go = (by: number) => {
    const next = items[i + by];
    if (next) onAt(next.id);
  };
  const act = async (what: string, run: () => Promise<void>) => {
    if (busy) return;
    setBusy(what);
    try {
      await run();
    } finally {
      setBusy(null);
    }
  };
  if (!item) return null;
  const who = item.author_id === b.me.id ? "You" : shortName(b.users, item.author_id);

  return createPortal(
    <div
      ref={root}
      role="dialog"
      aria-modal="true"
      aria-label="Photos in this chat"
      tabIndex={-1}
      className="rm-view"
      data-bare={bare || undefined}
      onKeyDown={(e) => {
        if (e.key === "ArrowRight") go(1);
        else if (e.key === "ArrowLeft") go(-1);
      }}
    >
      <header className="rm-view-bar">
        <button type="button" aria-label="Close" onClick={close}>
          <X />
        </button>
        <span className="min-w-0 flex-1" aria-live="polite">
          <b>{who}</b>
          <small>{item.created_at ? `${dayLabel(item.created_at)}, ${timeOf(item.created_at)}` : ""}</small>
        </span>
        <a href={item.url} download={item.filename} target="_blank" rel="noopener noreferrer" aria-label="Download">
          <Download />
        </a>
      </header>
      <div ref={strip} className="rm-view-strip" onScroll={onScroll} onClick={(e) => (e.target as HTMLElement).tagName !== "VIDEO" && setBare((v) => !v)}>
        {items.map((p, n) => (
          <div key={p.id} data-slide={p.id} aria-hidden={p.id !== at}>
            {Math.abs(n - i) <= SIDES &&
              (isVideo(p) ? (
                <video src={p.url} poster={p.thumb_url ?? undefined} controls={p.id === at} playsInline preload="metadata" ref={(v) => void (v && p.id !== at && v.pause())} />
              ) : (
                <img src={viewUrl(p)} alt={p.author_id === b.me.id ? "Your photo" : `Photo from ${shortName(b.users, p.author_id)}`} draggable={false} style={p.width && p.height ? { aspectRatio: `${p.width} / ${p.height}` } : undefined} />
              ))}
          </div>
        ))}
      </div>
      {i > 0 && (
        <button type="button" className="rm-view-side" data-to="back" aria-label="The one before" onClick={() => go(-1)}>
          <ChevronLeft />
        </button>
      )}
      {i < items.length - 1 && (
        <button type="button" className="rm-view-side" data-to="on" aria-label="The next one" onClick={() => go(1)}>
          <ChevronRight />
        </button>
      )}
      <footer className="rm-view-acts">
        {item.body && <p>{item.body}</p>}
        <div>
          {onReply && (
            <button type="button" onClick={() => onReply(item)}>
              <CornerUpLeft /> Reply
            </button>
          )}
          <button type="button" aria-busy={busy === "save"} onClick={() => void act("save", () => savePhotos([item.id], (id) => navigate(`/photos?photo=${id}`)))}>
            <ImageDown /> Save
          </button>
          {porch && !isVideo(item) && (
            <button
              type="button"
              aria-busy={busy === "porch"}
              onClick={() =>
                void act("porch", async () => {
                  try {
                    // Porch takes one of your own photos, and asks who it's for.
                    const mineNow = await roomsApi.savePhoto(item.id);
                    onClose();
                    navigate(`/porch/new?file=${mineNow}`);
                  } catch (err) {
                    toast.error(apiErrorMessage(err, "That couldn't be taken to Porch. Try again."));
                  }
                })
              }
            >
              <House /> Porch
            </button>
          )}
        </div>
      </footer>
    </div>,
    document.body,
  );
}
