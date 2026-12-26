import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { loadPdfViewer } from "@/lib/pdfjs";

import type { View } from "./geometry";

type PDFPageProxy = import("pdfjs-dist").PDFPageProxy;
type PDFDocumentProxy = import("pdfjs-dist").PDFDocumentProxy;
type LinkService = InstanceType<Awaited<ReturnType<typeof loadPdfViewer>>["viewer"]["PDFLinkService"]>;

/** Where the pieces of a page's text are on screen, for finding and marking. */
export interface TextMap {
  divs: HTMLElement[];
  items: string[];
}

export interface PageViewProps {
  /** Its place, from 1. */
  number: number;
  view: View;
  scale: number;
  /** What is drawn: the page, or the server's copy of it with the changes. Null: blank, or not there yet. */
  shown: PDFPageProxy | null;
  /** The page of the PDF itself: its links and its fields to fill in. */
  own: PDFPageProxy | null;
  doc: PDFDocumentProxy | null;
  linkService: LinkService | null;
  blank?: boolean;
  target?: boolean;
  onText?: (map: TextMap | null) => void;
  onDrawn?: (page: PDFPageProxy) => void;
  children?: ReactNode;
}

const MAX_PIXELS = 24_000_000;

/** One page: its picture, its text to select, its links and fields, and what
 *  the editor puts on top (``children``). Drawn only while it is near. */
export const PageView = memo(function PageView({ number, view, scale, shown, own, doc, linkService, blank, target, onText, onDrawn, children }: PageViewProps) {
  const root = useRef<HTMLDivElement | null>(null);
  const canvasHost = useRef<HTMLDivElement | null>(null);
  const textHost = useRef<HTMLDivElement | null>(null);
  const formHost = useRef<HTMLDivElement | null>(null);
  const [near, setNear] = useState(false);
  const told = useRef({ onText, onDrawn });
  told.current = { onText, onDrawn };

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { rootMargin: "120% 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // The picture. The old one stays, stretched, until the new one is ready.
  const zoom = Math.round(scale * 1000) / 1000;
  useEffect(() => {
    if (!near || !shown) {
      if (!near) canvasHost.current?.replaceChildren();
      return;
    }
    let off = false;
    let task: { cancel: () => void; promise: Promise<void> } | null = null;
    const wait = window.setTimeout(
      async () => {
        const { pdfjs } = await loadPdfViewer();
        if (off) return;
        const viewport = shown.getViewport({ scale: 1, rotation: view.turn });
        const dpr = Math.min(window.devicePixelRatio || 1, 3);
        const k = Math.min(zoom * dpr, Math.sqrt(MAX_PIXELS / (viewport.width * viewport.height)));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(viewport.width * k));
        canvas.height = Math.max(1, Math.round(viewport.height * k));
        const drawn = shown.getViewport({ scale: canvas.width / viewport.width, rotation: view.turn });
        try {
          task = shown.render({ canvas, viewport: drawn, annotationMode: pdfjs.AnnotationMode.ENABLE_FORMS });
          await task.promise;
          if (off) return;
          canvasHost.current?.replaceChildren(canvas);
          told.current.onDrawn?.(shown);
        } catch {
          /* cancelled, or a page that won't draw: it stays as it was */
        }
      },
      canvasHost.current?.childElementCount ? 60 : 0,
    );
    return () => {
      off = true;
      window.clearTimeout(wait);
      task?.cancel();
    };
  }, [near, shown, zoom, view.turn]);

  // Its text. Its size follows ``--total-scale-factor``.
  useEffect(() => {
    const host = textHost.current;
    if (!near || !shown || !host) return;
    let off = false;
    let builder: InstanceType<Awaited<ReturnType<typeof loadPdfViewer>>["viewer"]["TextLayerBuilder"]> | null = null;
    void (async () => {
      const { viewer } = await loadPdfViewer();
      if (off) return;
      const map: TextMap = { divs: [], items: [] };
      const highlighter = {
        setTextMapping: (divs: HTMLElement[], items: string[]) => Object.assign(map, { divs, items }),
        enable: () => {},
        disable: () => {},
      };
      builder = new viewer.TextLayerBuilder({ pdfPage: shown, highlighter } as unknown as ConstructorParameters<typeof viewer.TextLayerBuilder>[0]);
      builder.div.tabIndex = -1;
      host.replaceChildren(builder.div);
      try {
        await builder.render({ viewport: shown.getViewport({ scale: 1, rotation: view.turn }) } as Parameters<typeof builder.render>[0]);
        if (!off) told.current.onText?.(map);
      } catch {
        /* cancelled */
      }
    })();
    return () => {
      off = true;
      builder?.cancel();
      host.replaceChildren();
      told.current.onText?.(null);
    };
  }, [near, shown, view.turn]);

  // Its links and the fields to fill in.
  useEffect(() => {
    const host = formHost.current;
    if (!near || !own || !doc || !linkService || !host) return;
    let off = false;
    void (async () => {
      const { pdfjs } = await loadPdfViewer();
      const [all, fieldObjects] = await Promise.all([own.getAnnotations({ intent: "display" }), doc.getFieldObjects().catch(() => null)]);
      const annotations = all.filter((a) => a.annotationType === pdfjs.AnnotationType.LINK || a.annotationType === pdfjs.AnnotationType.WIDGET);
      if (off || !annotations.length) return;
      const div = document.createElement("div");
      div.className = "annotationLayer";
      const viewport = own.getViewport({ scale: 1, rotation: view.turn }).clone({ dontFlip: true });
      const layer = new pdfjs.AnnotationLayer({ div, page: own, viewport, linkService, annotationStorage: doc.annotationStorage } as unknown as ConstructorParameters<typeof pdfjs.AnnotationLayer>[0]);
      await layer.render({ annotations, viewport, renderForms: true, enableScripting: false, hasJSActions: false, fieldObjects } as unknown as Parameters<typeof layer.render>[0]);
      if (!off) host.replaceChildren(div);
    })();
    return () => {
      off = true;
      host.replaceChildren();
    };
  }, [near, own, doc, linkService, view.turn]);

  useLayoutEffect(() => {
    root.current?.style.setProperty("--scale-factor", String(scale));
  }, [scale]);

  return (
    <div
      ref={root}
      className="page pdf-sheet"
      data-page-number={number}
      data-target={target ? "" : undefined}
      role="region"
      aria-label={`Page ${number}`}
      style={{ width: view.w * scale, height: view.h * scale }}
    >
      <div ref={canvasHost} className="pdf-picture" aria-hidden />
      {!shown && !blank && <div className="pdf-waiting" aria-hidden />}
      <div ref={textHost} className="absolute inset-0" />
      <div ref={formHost} className="absolute inset-0 pointer-events-none" />
      {near && children}
    </div>
  );
});
