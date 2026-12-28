import { useLayoutEffect, useRef, type RefObject } from "react";

import { prefersReducedMotion } from "@/components/shared/usePresence";

/**
 * Widgets glide to where they now belong instead of jumping there. ``what``
 * is the layout; ``null`` while nothing is being moved.
 */
export function useSettle(grid: RefObject<HTMLElement>, what: unknown) {
  const was = useRef(new Map<string, { x: number; y: number }>());
  useLayoutEffect(() => {
    const cells = [...(grid.current?.children ?? [])] as HTMLElement[];
    const now = new Map(cells.map((c) => [c.dataset.id ?? "", { x: c.offsetLeft, y: c.offsetTop }]));
    const before = was.current;
    was.current = what === null ? new Map() : now;
    if (what === null || before.size === 0 || prefersReducedMotion()) return;
    for (const c of cells) {
      const [a, b] = [before.get(c.dataset.id ?? ""), now.get(c.dataset.id ?? "")!];
      const how = { duration: 280, easing: "cubic-bezier(.2,.8,.2,1)" };
      if (!a) c.animate?.([{ transform: "scale(.7)", opacity: 0 }, { transform: "none", opacity: 1 }], how);
      else if (Math.abs(a.x - b.x) + Math.abs(a.y - b.y) > 1) c.animate?.([{ transform: `translate(${a.x - b.x}px, ${a.y - b.y}px)` }, { transform: "none" }], how);
    }
  }, [grid, what]);
}
