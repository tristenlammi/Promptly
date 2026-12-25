import { Search } from "lucide-react";
import { useState } from "react";
import { Fav } from "./Fav";
import { behind } from "./Marks";
import { AboutPrivate } from "./private/About";
import { flat, useWebStore, web } from "./store";

/** What a tab shows before it goes anywhere: a place to type, and the person's own bookmarks. */
export function NewTab({ id, narrow }: { id: number; narrow: boolean }) {
  const [text, setText] = useState("");
  const marks = useWebStore((s) => s.marks);
  const first = flat(marks).filter((b) => b.url).slice(0, narrow ? 6 : 12);
  return (
    <div className="nt">
      <form
        className="q"
        onSubmit={(e) => {
          e.preventDefault();
          void web("go", { id, text });
        }}
      >
        <Search className="i" />
        <input autoFocus aria-label="Search or type an address" placeholder="Search or type an address" spellCheck={false} autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} />
      </form>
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
    </div>
  );
}
