import { useQuery } from "@tanstack/react-query";
import { Skeleton } from "@/components/shared/Skeleton";
import {
  CheckSquare,
  ChevronRight,
  ChefHat,
  ClipboardList,
  File as FileIcon,
  Folder,
  House,
  CircleDashed,
  Image as ImageIcon,
  Images,
  Lock,
  Plane,
  StickyNote,
  type LucideIcon,
} from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { useNavigate } from "react-router-dom";

import type { FileItem } from "@/api/files";
import { crossApi, type ShareKind } from "@/api/crossapp";
import { openFile } from "@/components/files/helpers";

const FilePreviewModal = lazy(() => import("@/components/files/FilePreviewModal").then((m) => ({ default: m.FilePreviewModal })));

/**
 * Something sent to the room with "Send to…" (the message's ``meta.share``):
 * a file, folder, photo, album, task, recipe, trip, form, note or Porch post,
 * drawn from the live thing as *you* can see it. If you can't open it, a
 * neutral card says so — the message itself never carries its name. A
 * form's card is for answering it ("Fill in"), for anyone the form lets
 * answer; it never opens the form itself (Forms WP-F1.7 — the one card
 * Porch posts show too).
 */

export const SHARE_ICONS: Record<ShareKind, LucideIcon> = {
  file: FileIcon,
  folder: Folder,
  photo: ImageIcon,
  album: Images,
  task: CheckSquare,
  recipe: ChefHat,
  trip: Plane,
  form: ClipboardList,
  note: StickyNote,
  porch_post: House,
  porch_story: CircleDashed,
};

export const shareKey = (messageId: string) => ["rooms", "share-card", messageId] as const;

export function ShareCard({ messageId, kind, label }: { messageId: string; kind: ShareKind; label?: string }) {
  const navigate = useNavigate();
  const [preview, setPreview] = useState<FileItem | null>(null);
  const { data, isLoading, isError } = useQuery({
    queryKey: shareKey(messageId),
    queryFn: () => crossApi.card(messageId),
    staleTime: 60_000,
    retry: 1,
  });
  const Icon = SHARE_ICONS[kind] ?? FileIcon;
  if (isLoading) {
    return (
      <div className="rm-card rm-share" aria-busy="true">
        <Skeleton className="h-12 w-12 shrink-0" />
        <span className="flex flex-1 flex-col gap-2">
          <Skeleton className="h-3.5 w-2/3" />
          <Skeleton className="h-3 w-1/3" />
        </span>
      </div>
    );
  }
  const card = data?.card ?? null;
  if (isError || !card) {
    return (
      <div className="rm-card rm-share">
        <span className="rm-share-icon">
          <Lock className="h-5 w-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{kind === "porch_post" ? "Porch post" : kind === "porch_story" ? "Porch story" : "Shared item"}</span>
          <span className="ui-small block">
            {isError
              ? "Couldn't load this."
              : kind === "note"
                ? "This note isn't shared with you."
                : kind === "porch_post"
                  ? "This post isn't shared with you."
                : kind === "porch_story"
                  ? "This story has ended."
                : `You don't have access to ${data?.label ?? label ?? "it"}.`}
          </span>
        </span>
      </div>
    );
  }

  const open = () => {
    if (card.href) {
      navigate(card.href);
      return;
    }
    if (card.file && !openFile(card.file, navigate)) setPreview(card.file);
  };

  return (
    <>
      <button type="button" onClick={open} className="rm-card rm-share">
        {card.thumb || card.image_url ? (
          <img src={card.thumb ?? card.image_url ?? undefined} alt="" loading="lazy" referrerPolicy="no-referrer" draggable={false} />
        ) : (
          <span className="rm-share-icon">{card.emoji ? card.emoji : <Icon className="h-5 w-5" />}</span>
        )}
        <span className="min-w-0 flex-1">
          <b>{card.title}</b>
          <span className="ui-small block truncate">{card.subtitle}</span>
          {card.description && <span className="ui-small line-clamp-2 block">{card.description}</span>}
          {card.action && <span className="mt-0.5 block text-sm font-semibold">{card.action}</span>}
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" aria-hidden />
      </button>
      {preview && (
        <Suspense fallback={null}>
          <FilePreviewModal open file={preview} onClose={() => setPreview(null)} />
        </Suspense>
      )}
    </>
  );
}
