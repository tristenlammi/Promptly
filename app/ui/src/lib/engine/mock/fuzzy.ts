/**
 * Loose matching of a query against a path ("thrpan" finds `ThreadPanel.tsx`): every character
 * of the query must appear in order. Higher is better; `null` is no match.
 */
export function fuzzyScore(query: string, path: string): number | null {
  const q = query.toLowerCase().replace(/\s+/g, "");
  if (q === "") return 0;
  const p = path.toLowerCase();
  const baseStart = path.lastIndexOf("/") + 1;
  let score = 0;
  let qi = 0;
  let prev = -2;
  for (let i = 0; i < p.length && qi < q.length; i++) {
    if (p[i] !== q[qi]) continue;
    let s = 1;
    if (i === prev + 1) s += 4;
    const before = path[i - 1];
    const here = path[i] ?? "";
    if (i === 0 || before === "/" || before === "." || before === "-" || before === "_") s += 3;
    else if (before !== undefined && before === before.toLowerCase() && here !== here.toLowerCase()) s += 3;
    if (i >= baseStart) s += 2;
    score += s;
    prev = i;
    qi++;
  }
  if (qi < q.length) return null;
  // Shorter paths win ties.
  return score - path.length * 0.01;
}
