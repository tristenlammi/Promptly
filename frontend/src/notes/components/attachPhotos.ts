import type { PhotoItem } from "@/api/photos";

import { notesActions } from "../store";
import { uuid } from "../types";

/** Pictures from Photos into a note (referenced, not copied). */
export function attachPhotos(noteId: string, items: PhotoItem[]): void {
  for (const p of items)
    notesActions.attach(noteId, {
      id: uuid(),
      kind: "image",
      file_id: p.id,
      filename: p.filename,
      width: p.width,
      height: p.height,
      urls: { original: null, thumb: p.thumb, preview: p.thumb, play: null },
    });
}
