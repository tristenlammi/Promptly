import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { findIn, type Match } from "./find";
import type { PageState } from "./model";
import type { TextMap } from "./PageView";
import type { Face } from "./useFaces";

type PDFPageProxy = import("pdfjs-dist").PDFPageProxy;

const NAMES = ["pdf-find", "pdf-find-now"];
interface Registry {
  set: (name: string, h: unknown) => void;
  delete: (name: string) => void;
}
const registry = () => (typeof CSS !== "undefined" ? (CSS as unknown as { highlights?: Registry }).highlights : undefined);

/** Search through every page, also those not on screen yet. */
export function useFind(open: boolean, pages: PageState[], faces: Map<string, Face>, maps: React.MutableRefObject<Map<string, TextMap>>, drawn: number, onGo: (page: string, spot: Range | null) => void) {
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<Match[]>([]);
  const [at, setAt] = useState(0);
  const [looking, setLooking] = useState(false);
  const texts = useRef(new WeakMap<PDFPageProxy, string[]>());
  const go = useRef(onGo);
  go.current = onGo;
  const sources = useMemo(() => pages.map((p) => [p.key, faces.get(p.key)?.shown ?? null] as const), [pages, faces]);

  useEffect(() => {
    if (!open || !query.trim()) {
      setMatches([]);
      setLooking(false);
      return;
    }
    let off = false;
    setLooking(true);
    const wait = window.setTimeout(async () => {
      const found: Match[] = [];
      for (const [key, page] of sources) {
        if (!page) continue;
        let items = texts.current.get(page);
        if (!items) {
          try {
            const content = await page.getTextContent({ disableNormalization: true, includeMarkedContent: true });
            items = content.items.flatMap((i) => ("str" in i ? [i.str] : []));
            texts.current.set(page, items);
          } catch {
            continue;
          }
        }
        if (off) return;
        found.push(...findIn(key, { items }, query));
      }
      if (off) return;
      setMatches(found);
      setLooking(false);
      setAt((n) => Math.min(n, Math.max(0, found.length - 1)));
    }, 120);
    return () => {
      off = true;
      window.clearTimeout(wait);
    };
  }, [open, query, sources]);

  const rangeOf = useCallback(
    (m: Match): Range | null => {
      const divs = maps.current.get(m.page)?.divs;
      const [a, b] = [divs?.[m.from[0]]?.firstChild, divs?.[m.to[0]]?.firstChild];
      if (!a || !b) return null;
      const r = document.createRange();
      try {
        r.setStart(a, Math.min(m.from[1], a.textContent?.length ?? 0));
        r.setEnd(b, Math.min(m.to[1], b.textContent?.length ?? 0));
      } catch {
        return null;
      }
      return r;
    },
    [maps],
  );

  // Colour what was found on the pages that are there.
  useEffect(() => {
    const reg = registry();
    const Made = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
    if (!reg || !Made) return;
    const all = matches.flatMap((m, i) => (i === at ? [] : (rangeOf(m) ?? [])));
    const now = matches[at] ? rangeOf(matches[at]) : null;
    reg.set(NAMES[0], new Made(...all));
    reg.set(NAMES[1], new Made(...(now ? [now] : [])));
    return () => NAMES.forEach((n) => reg.delete(n));
  }, [matches, at, drawn, rangeOf]);

  // Go to the one that is meant.
  const target = matches[at];
  const seen = useRef("");
  useEffect(() => {
    if (!target) {
      seen.current = "";
      return;
    }
    const id = `${query}|${target.page}|${target.from}`;
    const spot = rangeOf(target);
    if (seen.current === `${id}|there` || (seen.current === id && !spot)) return;
    seen.current = spot ? `${id}|there` : id;
    go.current(target.page, spot);
  }, [target, query, drawn, rangeOf]);

  const step = (by: number) => matches.length && setAt((n) => (n + by + matches.length) % matches.length);
  return {
    query,
    setQuery: (q: string) => {
      setQuery(q);
      setAt(0);
    },
    count: matches.length,
    at,
    looking,
    step,
  };
}
