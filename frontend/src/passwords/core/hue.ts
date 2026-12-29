// The soft colour behind an entry's letter. By name, so it's the same on every device and the
// server has no part in it. On its own because the small list has to open fast.
export function hueOf(name: string): number {
  let h = 2166136261;
  for (const c of name.toLowerCase()) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return (h >>> 7) % 6;
}
