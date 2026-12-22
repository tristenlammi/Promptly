/**
 * A picture from a phone's camera, made small enough to send: a photo is many megabytes, all of
 * it on its way over a phone's connection, and no model reads more than this of it.
 */

/** The longest side it keeps, in pixels. */
export const LONGEST_SIDE = 2048;
/** One smaller than this, and of a kind every agent reads, goes as it is. */
export const SMALL_ENOUGH = 1024 * 1024;
const READ_BY_ALL = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

/** The size to draw it at, keeping its shape and never growing it. */
export function fit(width: number, height: number): { width: number; height: number } {
  const by = Math.min(1, LONGEST_SIDE / Math.max(width, height, 1));
  return { width: Math.max(1, Math.round(width * by)), height: Math.max(1, Math.round(height * by)) };
}

/** The picture as a JPEG that fits, or the same file when it is fine already or cannot be drawn here. */
export async function smaller(file: File): Promise<File> {
  if (file.size <= SMALL_ENOUGH && READ_BY_ALL.has(file.type)) return file;
  // One frame of a moving picture would not be the picture.
  if (file.type === "image/gif" || file.type === "image/svg+xml") return file;
  try {
    const picture = await createImageBitmap(file, { imageOrientation: "from-image" });
    const canvas = document.createElement("canvas");
    Object.assign(canvas, fit(picture.width, picture.height));
    const paper = canvas.getContext("2d");
    if (!paper) return file;
    // What was see-through would come out black.
    paper.fillStyle = "white";
    paper.fillRect(0, 0, canvas.width, canvas.height);
    paper.drawImage(picture, 0, 0, canvas.width, canvas.height);
    picture.close();
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.86));
    if (!blob || (blob.size >= file.size && READ_BY_ALL.has(file.type))) return file;
    return new File([blob], `${file.name.replace(/\.[^.]+$/, "") || "Picture"}.jpg`, { type: "image/jpeg" });
  } catch {
    return file;
  }
}
