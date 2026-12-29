import { createContext, useContext } from "react";

import type { Bootstrap } from "@/api/porch";

/** What every Porch page needs to know about where it's drawn. */
export interface PorchCtx {
  /** Phone layout: full screen, bottom bar. */
  isPhone: boolean;
  /** Inside Promptly's own layout (a big screen): its sidebar is right there. */
  embedded: boolean;
  /** Where a page puts its top: above the part that scrolls. */
  top: HTMLElement | null;
  /** Bootstrap: you, your groups and invites (always loaded once a page draws). */
  b: Bootstrap;
}

export const PorchContext = createContext<PorchCtx>({ isPhone: false, embedded: false, top: null, b: null as unknown as Bootstrap });

export function usePorch(): PorchCtx {
  return useContext(PorchContext);
}
