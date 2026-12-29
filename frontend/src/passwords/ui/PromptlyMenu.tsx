// The way back to Promptly's board from the vault's own header. Kept apart
// from PromptlyNav.tsx (the frame itself) because the vault UI is also built
// into the extension and the desktop app, which never show Promptly's
// navigation and mustn't carry it: there's no provider there, so the slot
// draws nothing.
import { ChevronDown, Minimize2 } from "lucide-react";
import { createContext, useContext, useEffect } from "react";

export type PromptlyNavControls = {
  /** The vault's header shows the way back: no floating one. Returns the release. */
  claim: () => () => void;
};

export const PromptlyNavContext = createContext<PromptlyNavControls | null>(null);

/** Where the vault's header puts the way back. Nothing outside Promptly
 *  (installed app, extension, desktop app). */
export function PromptlyMenuSlot({ className }: { className?: string }) {
  const claim = useContext(PromptlyNavContext)?.claim;
  useEffect(() => claim?.(), [claim]);
  return claim ? <PromptlyBack className={className} /> : null;
}

/** "Back to the board", as at the top of every page in Promptly. */
export function PromptlyBack({ className = "" }: { className?: string }) {
  return (
    <a href="/today" aria-label="Back to the board" title="Back to the board" className={`ui-ib ${className}`}>
      <ChevronDown className="h-5 w-5 md:hidden" aria-hidden />
      <Minimize2 className="hidden h-[18px] w-[18px] md:block" aria-hidden />
    </a>
  );
}
