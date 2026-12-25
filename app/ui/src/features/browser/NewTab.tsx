import { Search } from "lucide-react";
import { useRef } from "react";
import { Fav } from "./Fav";
import { Omnibox } from "./history/Omnibox";
import { ImportOffer } from "./ImportOffer";
import { behind } from "./Marks";
import { AboutPrivate } from "./private/About";
import { flat, useWebStore, web } from "./store";

/** What a tab shows before it goes anywhere: a place to type, and the person's own bookmarks. */
export function NewTab({ id, narrow }: { id: number; narrow: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const marks = useWebStore((s) => s.marks);
  const first = flat(marks).filter((b) => b.url).slice(0, narrow ? 6 : 12);
  return (
    <div className="nt">
      <div ref={box} className="q">
        <Search className="i" />
        <Omnibox tab={id} anchor={box} />
      </div>
      {first.length ? (
        <div className="qs">
          {first.map((b) => (
            <button key={b.id} type="button" title={b.url} onClick={(e) => void (e.ctrlKey ? behind(b) : web("go", { id, text: b.url }))} onAuxClick={(e) => e.button === 1 && behind(b)}>
              <Fav url={b.url} size={38} />
              <span>{b.title || b.url}</span>
            </button>
          ))}
        </div>
      ) : null}
      {window.__PP_PRIVATE__ && !narrow ? <AboutPrivate /> : null}
      {window.__PP_PRIVATE__ ? null : <ImportOffer />}
    </div>
  );
}
