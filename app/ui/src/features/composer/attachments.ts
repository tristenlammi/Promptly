import { isAway, theComputer } from "@/lib/away";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { addAttachment, getDraft, patchAttachment } from "./draftStore";
import { smaller } from "./smaller";

/** The largest picture or document the composer sends. */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
/** The same from another device, as it is sent: what one message through Promptly holds. */
const MAX_AWAY_BYTES = 10 * 1024 * 1024;

let seq = 0;

/** Reads a file as base64 (without the `data:` prefix), reporting progress 0..1. */
function readBase64(file: File, onProgress: (p: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onprogress = (e) => {
      if (e.lengthComputable && e.total) onProgress(e.loaded / e.total);
    };
    reader.onerror = () => reject(new Error(`Couldn't read ${file.name}.`));
    reader.onload = () => {
      const s = String(reader.result ?? "");
      const i = s.indexOf(",");
      resolve(i >= 0 ? s.slice(i + 1) : s);
    };
    reader.readAsDataURL(file);
  });
}

function previewUrl(file: File): string | undefined {
  try {
    return typeof URL.createObjectURL === "function" ? URL.createObjectURL(file) : undefined;
  } catch {
    return undefined;
  }
}

/** A name for a pasted picture that has none ("image.png" from the clipboard). */
function nameFor(file: File): string {
  if (file.name && file.name !== "image.png") return file.name;
  if (!file.type.startsWith("image/")) return file.name || "Attached file";
  const ext = file.type.split("/")[1] ?? "png";
  return `Pasted picture.${ext}`;
}

/**
 * Adds a picture or a document to the thread's draft and saves it with `turns.attach`. One over the
 * limit is refused (the sentence is returned and nothing is added). The thumbnail shows
 * reading progress, then a spinner while the engine saves it, then the picture; a failure
 * stays on the thumbnail with its reason until removed.
 */
export function attachFile(threadId: string, file: File): string | null {
  const picture = file.type.startsWith("image/");
  if (file.size > MAX_IMAGE_BYTES) {
    return `${nameFor(file)} is larger than 20 MB, the most ${picture ? "a picture" : "an attached file"} can be.`;
  }
  // A picture is made smaller on the way; a document goes as it is.
  if (isAway() && !picture && file.size > MAX_AWAY_BYTES) {
    return `${nameFor(file)} is larger than 10 MB, the most that can be sent from here. Attach it at ${theComputer()}.`;
  }
  if (file.size === 0) return `${nameFor(file)} is empty, so there is nothing to attach.`;
  const id = `att-${Date.now().toString(36)}-${++seq}`;
  const mime = file.type || "application/octet-stream";
  addAttachment(threadId, {
    id,
    name: nameFor(file),
    mime,
    size: file.size,
    status: "reading",
    progress: 0,
    previewUrl: picture ? previewUrl(file) : undefined,
  });
  const still = () => getDraft(threadId).attachments.some((a) => a.id === id);
  void (async () => {
    try {
      const sent = picture && isAway() ? await smaller(file) : file;
      if (isAway() && sent.size > MAX_AWAY_BYTES) throw new Error("It is larger than 10 MB, the most that can be sent from here.");
      const data = await readBase64(sent, (p) => still() && patchAttachment(threadId, id, { progress: p }));
      if (!still()) return;
      patchAttachment(threadId, id, { status: "uploading", progress: 1 });
      const { path } = await call(
        "turns.attach",
        { thread_id: threadId, name: nameFor(sent), mime: sent.type || mime, data_base64: data },
        { timeoutMs: 120_000 },
      );
      patchAttachment(threadId, id, { status: "ready", path });
    } catch (e) {
      patchAttachment(threadId, id, { status: "error", error: errorMessage(e) });
    }
  })();
  return null;
}
