/** Pictures you sent a moment ago, as this device has them: the message shows
 *  them at once instead of fetching its own picture back from the server. */
const MOST = 60;
const kept = new Map<string, string>();

export function keepLocal(attachmentId: string, url: string) {
  kept.set(attachmentId, url);
  if (kept.size > MOST) {
    const [old, gone] = kept.entries().next().value!;
    kept.delete(old);
    URL.revokeObjectURL(gone);
  }
}
export const localPic = (attachmentId: string) => kept.get(attachmentId) ?? null;
