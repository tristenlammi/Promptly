import type { FileItem } from "@/api/files";
import { ask } from "@/components/ask/state";
import { toast } from "@/store/toastStore";

/** Most files one "Ask about these" attaches — more than this stops being
 *  a useful prompt and starts being a context-window problem. */
export const ASK_MAX_FILES = 10;

/**
 * "Ask about this": these files go along in the Ask panel — your own, shared
 * with you, or in a workspace you're in (the chat resolves them by access).
 * With ``text`` it is asked at once ("Summarize this file.").
 */
export function askAboutFiles(files: Pick<FileItem, "id" | "filename" | "mime_type" | "size_bytes">[], text = ""): void {
  if (files.length === 0) return;
  if (files.length > ASK_MAX_FILES) toast.info(`Attached the first ${ASK_MAX_FILES} files.`);
  ask({
    text,
    send: !!text,
    files: files.slice(0, ASK_MAX_FILES).map(({ id, filename, mime_type, size_bytes }) => ({ id, filename, mime_type, size_bytes })),
  });
}
