import { ChevronDown, ChevronUp, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PpWebState } from "@/lib/shell";
import { stage } from "./drag";
import { useWebStore, web } from "./store";

/** Opens the bar, or goes on to the next place with the words when it is open. */
export function find(step: "open" | "on" | "back") {
  const { finding } = useWebStore.getState();
  const tab = useWebStore.getState().state?.tabs.find((t) => t.id === useWebStore.getState().state?.active);
  if (!tab?.url || tab.trouble) return;
  if (step === "open" || !finding) {
    window.focus();
    useWebStore.setState({ finding: { id: tab.id, asked: (finding?.asked ?? 0) + 1 } });
  } else void web("find", { id: finding.id, on: step === "on" });
}

/** Looks for words on the page in front: a small bar in its corner, gone when the page is. */
export function FindBar({ state }: { state: PpWebState }) {
  const finding = useWebStore((s) => s.finding);
  const tab = state.tabs.find((t) => t.id === finding?.id);
  const there = !!tab && state.active === tab.id && !state.panel && !tab.trouble && !tab.loading;
  const url = tab?.url.split("#")[0];
  const at = useRef(url);
  useEffect(() => {
    if (!finding) return void (at.current = undefined);
    at.current ??= url;
    if (there && at.current === url) return;
    void web("find", { id: finding.id });
    at.current = undefined;
    useWebStore.setState({ finding: null });
  }, [finding, there, url]);
  return finding && there ? <Bar key={finding.id} id={finding.id} asked={finding.asked} /> : null;
}

/** What was last looked for: the next search begins with it, as everywhere. */
let last = "";

function Bar({ id, asked }: { id: number; asked: number }) {
  const [words, setWords] = useState(last);
  const [found, setFound] = useState<{ at: number; of: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    const pane = stage.panes.find((p) => p.id === id)?.area;
    if (box.current && pane) Object.assign(box.current.style, { top: `${pane[1]}px`, left: `${Math.max(pane[0], pane[2] - box.current.offsetWidth - 14)}px` });
  });
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [asked]);
  useEffect(() => {
    last = words;
    const due = setTimeout(() => void web("find", { id, text: words }), words.length === 1 ? 250 : 90);
    if (!words) setFound(null);
    return () => clearTimeout(due);
  }, [id, words]);
  useEffect(() => {
    const on = ({ detail }: WindowEventMap["pp-shell:web-find"]) => detail.id === id && setFound(detail);
    window.addEventListener("pp-shell:web-find", on);
    return () => window.removeEventListener("pp-shell:web-find", on);
  }, [id]);

  const step = (on: boolean) => words && void web("find", { id, on });
  const close = () => {
    void web("find", { id });
    useWebStore.setState({ finding: null });
    void web("focus");
  };
  const none = !!words && found?.of === 0;
  return (
    <div ref={box} data-bubble className="find" role="search" aria-label="Find on this page">
      <div>
        <input
          ref={input}
          value={words}
          placeholder="Find on this page"
          aria-label="Find on this page"
          spellCheck={false}
          onChange={(e) => setWords(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") step(!e.shiftKey);
            else if (e.key === "Escape") close();
            else return;
            e.preventDefault();
            e.stopPropagation();
          }}
        />
        <span role="status" className={none ? "none" : undefined}>
          {!words || !found ? "" : none ? "Not here" : `${Math.max(1, found.at)} of ${found.of}`}
        </span>
        <button type="button" title="Previous (Shift+Enter)" aria-label="Previous" disabled={!found?.of} onClick={() => step(false)}>
          <ChevronUp />
        </button>
        <button type="button" title="Next (Enter)" aria-label="Next" disabled={!found?.of} onClick={() => step(true)}>
          <ChevronDown />
        </button>
        <button type="button" title="Close (Esc)" aria-label="Close" onClick={close}>
          <X />
        </button>
      </div>
    </div>
  );
}
