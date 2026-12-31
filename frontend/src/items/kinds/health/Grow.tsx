import type { ReactNode } from "react";

import { usePresence } from "@/components/shared/usePresence";

/** Opens and closes by its height; what's inside is there only while it is open. */
export function Grow({ open, children }: { open: boolean; children: ReactNode }) {
  const { mounted, closing } = usePresence(open, 360);
  if (!mounted) return null;
  return (
    <div className="he-grow" data-closing={closing || undefined}>
      <div>{children}</div>
    </div>
  );
}
