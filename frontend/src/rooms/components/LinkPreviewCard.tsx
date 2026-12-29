/**
 * A link's preview: the page's name, a line about it and its picture.
 *
 * This server fetched the page once and keeps its own small copy of the
 * picture, so showing the card contacts nobody: your device only talks to
 * the site if you tap through. The sender can take the card off (hold the message).
 */
import { roomsApi, type LinkPreview } from "@/api/rooms";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

import { useRoomsStore } from "../store";

export async function removePreview(messageId: string) {
  try {
    useRoomsStore.getState().upsertMessage(await roomsApi.removePreview(messageId));
  } catch (err) {
    toast.error(apiErrorMessage(err, "The card couldn't be taken off. Try again."));
  }
}

export function LinkPreviewCard({ preview }: { preview: LinkPreview }) {
  // A wide picture goes across the top; a square or tall one sits small on the right.
  const wide = preview.image && !!preview.w && !!preview.h && preview.w / preview.h >= 1.3 && preview.w >= 300;
  const picture = preview.image && preview.image_url ? preview.image_url : null;
  return (
    <a href={preview.url} target="_blank" rel="noopener noreferrer" className={cn("rm-card rm-preview", wide && "rm-preview-wide")}>
      {picture && wide && <img src={picture} alt="" loading="lazy" draggable={false} style={{ aspectRatio: `${preview.w} / ${preview.h}` }} />}
      <span className="min-w-0 flex-1">
        {preview.site && <span className="ui-small block truncate">{preview.site}</span>}
        <span className="line-clamp-2 block break-words font-semibold leading-snug">{preview.title}</span>
        {preview.description && <span className="ui-small line-clamp-2 block break-words">{preview.description}</span>}
      </span>
      {picture && !wide && <img src={picture} alt="" loading="lazy" draggable={false} />}
    </a>
  );
}
