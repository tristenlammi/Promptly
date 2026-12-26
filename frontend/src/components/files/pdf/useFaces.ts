import { useEffect, useMemo, useRef, useState } from "react";

import { pdfApi, type PdfAt } from "@/api/pdf";
import { openPdf, sharedWorker } from "@/lib/pdfjs";

import { normTurn, viewOf, type Box, type View } from "./geometry";
import { isRedrawn, previewPlan, type PageState } from "./model";

type PDFPageProxy = import("pdfjs-dist").PDFPageProxy;
type PDFDocumentProxy = import("pdfjs-dist").PDFDocumentProxy;
type LoadingTask = import("pdfjs-dist").PDFDocumentLoadingTask;

/** How a page looks right now. */
export interface Face {
  view: View;
  /** What is drawn. */
  shown: PDFPageProxy | null;
  /** The PDF's own page: its links and fields. */
  own: PDFPageProxy | null;
  /** Where changed words lie, and the changes the picture shows. */
  boxes: Record<number, Box>;
  words: string;
  waiting: boolean;
}

interface Redrawn {
  plan: string;
  words: string;
  page: PDFPageProxy;
  boxes: Record<number, Box>;
  task: LoadingTask;
}

const NONE: Record<number, Box> = {};
const KEEP = 8;

/** Every page's picture: the PDF's own, or the server's with the changed words. */
export function useFaces(
  pages: PageState[],
  docs: Map<string, PDFDocumentProxy>,
  at: PdfAt | null,
  files: Map<string, Blob>,
  /** The page someone is typing on: it is drawn again when they stop. */
  held: string | null,
  onError: (e: unknown) => void,
): Map<string, Face> {
  const [own, setOwn] = useState<Map<string, { doc: PDFDocumentProxy; page: PDFPageProxy }>>(new Map());
  const [redrawn, setRedrawn] = useState<Map<string, Redrawn>>(new Map());
  // Recent pictures, so undoing doesn't wait.
  const recent = useRef<Redrawn[]>([]);
  const asked = useRef<Map<string, { plan: string; stop: AbortController }>>(new Map());
  const failed = useRef<Set<string>>(new Set());
  const told = useRef(onError);
  told.current = onError;

  useEffect(() => {
    let off = false;
    void (async () => {
      const found: [string, { doc: PDFDocumentProxy; page: PDFPageProxy }][] = [];
      const flush = () => {
        const batch = found.splice(0);
        if (!off && batch.length) setOwn((had) => new Map([...had, ...batch]));
      };
      for (const p of pages) {
        const id = `${p.from}:${p.index}`;
        const doc = docs.get(p.from);
        if (!doc || own.get(id)?.doc === doc) continue;
        try {
          found.push([id, { doc, page: await doc.getPage(p.index + 1) }]);
        } catch {
          /* the document went away */
        }
        if (off) return;
        if (found.length === 1 || found.length >= 40) flush();
      }
      flush();
    })();
    return () => {
      off = true;
    };
    // ``own`` only grows here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pages, docs]);

  // Another file, or it was saved: what was drawn is about the one before.
  const revision = at?.revision;
  useEffect(() => {
    return () => {
      for (const { stop } of asked.current.values()) stop.abort();
      asked.current.clear();
      failed.current.clear();
      for (const r of recent.current.splice(0)) void r.task.destroy();
      setRedrawn(new Map());
    };
  }, [revision]);

  useEffect(() => {
    if (!at) return;
    for (const p of pages) {
      if (p.from !== "base" || p.key === held || !isRedrawn(p)) continue;
      const asks = previewPlan(p);
      const plan = JSON.stringify(asks);
      if (redrawn.get(p.key)?.plan === plan || asked.current.get(p.key)?.plan === plan || failed.current.has(plan)) continue;
      asked.current.get(p.key)?.stop.abort();
      const kept = recent.current.find((r) => r.plan === plan);
      if (kept) {
        asked.current.delete(p.key);
        setRedrawn((had) => new Map(had).set(p.key, kept));
        continue;
      }
      const stop = new AbortController();
      asked.current.set(p.key, { plan, stop });
      const wanted = new Map(asks.pictures.flatMap((c) => (c.file && files.has(c.file) ? [[c.file, files.get(c.file)!] as const] : [])));
      pdfApi
        .preview(at, asks, wanted, stop.signal)
        .then(async ({ pdf, boxes }) => {
          const task = await openPdf(pdf, { worker: await sharedWorker() });
          const page = await (await task.promise).getPage(1);
          if (stop.signal.aborted) return void task.destroy();
          const made: Redrawn = { plan, words: JSON.stringify(asks.words), page, boxes, task };
          recent.current = [made, ...recent.current];
          for (const old of recent.current.splice(KEEP + pages.length)) void old.task.destroy();
          asked.current.delete(p.key);
          setRedrawn((had) => new Map(had).set(p.key, made));
        })
        .catch((e) => {
          if (stop.signal.aborted) return;
          asked.current.delete(p.key);
          failed.current.add(plan);
          told.current(e);
        });
    }
  }, [pages, at, files, held, redrawn]);

  const guess = own.values().next().value?.page;
  return useMemo(() => {
    const out = new Map<string, Face>();
    const rough = guess ? (guess.view as Box) : ([0, 0, 595, 842] as Box);
    for (const p of pages) {
      const got = own.get(`${p.from}:${p.index}`);
      const mine = got?.page ?? null;
      const fresh = got && got.doc === docs.get(p.from) ? got.page : null;
      const box: Box = p.size ? [0, 0, ...p.size] : mine ? (mine.view as Box) : rough;
      const again = isRedrawn(p) ? redrawn.get(p.key) : undefined;
      out.set(p.key, {
        view: viewOf(box, normTurn((mine?.rotate ?? 0) + p.turn)),
        own: fresh,
        shown: again?.page ?? fresh,
        boxes: again?.boxes ?? NONE,
        words: again?.words ?? "[]",
        waiting: isRedrawn(p) && again?.plan !== JSON.stringify(previewPlan(p)),
      });
    }
    return out;
  }, [pages, docs, own, redrawn, guess]);
}
