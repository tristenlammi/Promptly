import { FolderInput, X } from "lucide-react";
import { dismissOffer, openImport, useOffer } from "./importing";
import { useWebStore } from "./store";

/** One quiet line on the start page, until it is used or sent away. */
export function ImportOffer() {
  const gone = useOffer((s) => s.gone);
  const ready = useWebStore((s) => !!s.state?.extension);
  if (gone || !ready) return null;
  return (
    <div className="bring">
      <button type="button" onClick={openImport}>
        <FolderInput className="i" />
        <span>Bring your bookmarks and history from another browser</span>
      </button>
      <button type="button" className="x" title="Don't show this again" aria-label="Don't show this again" onClick={dismissOffer}>
        <X className="i" />
      </button>
    </div>
  );
}
