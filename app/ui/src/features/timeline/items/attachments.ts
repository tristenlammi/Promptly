import { call } from "@/lib/engine";

/**
 * Pictures the person attached, read back from the engine to show as thumbnails. Kept for the
 * session so scrolling a long thread does not ask twice, and bounded: the oldest picture goes
 * first once there are too many or they add up to too much.
 */
const MAX_ENTRIES = 40;
/** Characters of base64 kept in all (about 24 MB of pictures). */
const MAX_CHARS = 32 * 1024 * 1024;

const done = new Map<string, string>();
const pending = new Map<string, Promise<string>>();
let chars = 0;

const keyOf = (threadId: string, path: string) => `${threadId}\n${path}`;

function remember(key: string, url: string): void {
  const old = done.get(key);
  if (old !== undefined) {
    chars -= old.length;
    done.delete(key);
  }
  done.set(key, url);
  chars += url.length;
  for (const [k, v] of done) {
    if (done.size <= MAX_ENTRIES && chars <= MAX_CHARS) break;
    if (k === key) continue;
    done.delete(k);
    chars -= v.length;
  }
}

/** The picture already read for this thread and path, if it is still kept. */
export function cachedAttachment(threadId: string, path: string): string | null {
  const key = keyOf(threadId, path);
  const url = done.get(key);
  if (url === undefined) return null;
  // Most recently used last.
  done.delete(key);
  done.set(key, url);
  return url;
}

/**
 * Reads the picture and gives it as something an `<img>` can show. Rejects with the engine's
 * sentence when it cannot be read, and when what came back is not a picture.
 */
export function loadAttachment(threadId: string, path: string): Promise<string> {
  const key = keyOf(threadId, path);
  const have = cachedAttachment(threadId, path);
  if (have) return Promise.resolve(have);
  const running = pending.get(key);
  if (running) return running;
  const p = call("turns.read_attachment", { thread_id: threadId, path })
    .then((res) => {
      if (!res.mime.startsWith("image/")) throw new Error("That file is not a picture.");
      const url = `data:${res.mime};base64,${res.data_base64}`;
      remember(key, url);
      return url;
    })
    .finally(() => pending.delete(key));
  pending.set(key, p);
  return p;
}

/** Forgets everything kept (for tests). */
export function clearAttachments(): void {
  done.clear();
  pending.clear();
  chars = 0;
}
