import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FileText,
  LayoutGrid,
  Link2,
  Link2Off,
  Loader2,
  type LucideIcon,
  MessageSquare,
  Pencil,
  Plus,
  Shapes,
  Table2,
  Wand2,
} from "lucide-react";
import {
  convertToExcalidrawElements,
  Excalidraw,
  exportToBlob,
  sceneCoordsToViewportCoords,
  viewportCoordsToSceneCoords,
} from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { CanvasComments } from "./CanvasComments";

import { canvasApi } from "@/api/canvas";
import { officeApi } from "@/api/office";
import { useCanvasThemeStore } from "@/store/canvasThemeStore";
import { useThemeStore } from "@/store/themeStore";
// Re-points Excalidraw's indigo accent at the app's terracotta (scoped to
// the .promptly-canvas wrapper below).
import "@/styles/excalidraw.css";
import type { WorkspaceItemNode } from "@/api/workspaces";
import {
  buildWikiHref,
  parseWikiHref,
} from "@/components/files/documents/WikiLinkExtension";
import { ErrorState } from "@/components/shared/Callout";
import { useWorkspaceTree } from "@/hooks/useWorkspaces";
import { useItemPreview } from "./itemPreviewContext";
import { ItemPaneHeader } from "./ItemPaneHeader";
import { PresenceChips, usePresencePeers } from "./PresenceChips";
import { WorkspaceItemPicker } from "./WorkspaceItemPicker";
import { useCanvasCollabProvider } from "./useCanvasCollabProvider";
import { useExcalidrawCanvas } from "./useExcalidrawCanvas";
import { buildBundledLibraryItems } from "./canvas/libraries";
import { removeImageBackground } from "./canvas/backgroundRemoval";
import { canvasSceneToText } from "./canvas/sceneText";
import { SLIDE_H, SLIDE_W, deckMap, isDeck, notesMap } from "./slides/deck";
import { SlidesPanel } from "./slides/SlidesPanel";

// The onChange element list type, derived from the component so we don't
// reach into Excalidraw's internal element type-paths.
type OnChange = NonNullable<
  React.ComponentProps<typeof Excalidraw>["onChange"]
>;
type ChangeElements = Parameters<OnChange>[0];

// The currently-selected single image + where to float its action button
// (container-relative px). null when the selection isn't one ready image.
interface ImageSelection {
  elementId: string;
  fileId: string;
  left: number;
  top: number;
}
type BgState = "idle" | "working" | "error";

// A single selected linkable element + where to float the "Link" button,
// plus whether it already carries a workspace-item link.
interface LinkSelection {
  elementId: string;
  left: number;
  top: number;
  linked: boolean;
  /** Parsed from the element's wiki-link href, when it points at an item. */
  itemId: string | null;
  kind: string | null;
  refId: string | null;
}

/** Per-kind glyph for the linked-item pill (mirrors the chat item pills). */
const LINK_PILL_ICON: Record<string, LucideIcon> = {
  note: FileText,
  board: LayoutGrid,
  sheet: Table2,
  canvas: Shapes,
  chat: MessageSquare,
};

/**
 * Live, multiplayer Excalidraw board for a workspace canvas item.
 *
 * Mirrors the document collab path: a Hocuspocus provider feeds a shared
 * ``Y.Doc``; ``useExcalidrawCanvas`` binds the Excalidraw scene to it
 * (elements + image files + presence). The board's flattened text is
 * pushed back to the backend on a 1.5s debounce so workspace RAG stays
 * grounded in what's on the canvas.
 *
 * The container is ``h-full`` + ``relative`` because Excalidraw fills its
 * positioned parent — without an explicitly sized parent it collapses to
 * zero height.
 */
const TEXT_DEBOUNCE_MS = 1500;
// The Drive grid thumbnail (WP-3.4) is re-rendered this long after the
// last change — it's a picture of the board, not a live view.
const THUMB_DEBOUNCE_MS = 8000;

// The canvas background, matched to the app's rail (--bg light, #FAF9F7).
// IMPORTANT: this is a SINGLE value for BOTH themes on purpose. Excalidraw's
// dark theme runs the whole <canvas> through its own internal
// `invert(93%) hue-rotate(180deg)` filter, which turns this warm off-white
// into a warm near-black (~#181715) — almost exactly the app's dark rail
// (#1C1917). So one light value reads as the rail in BOTH themes; Excalidraw's
// filter does the dark conversion for us. (Setting a *dark* value here would
// get inverted to light in dark mode — which is exactly the bug this fixes.)
const CANVAS_BG = "#FAF9F7";
// Both themes resolve to the same source colour — see above.
const bgForTheme = (_t: "light" | "dark"): string => CANVAS_BG;

export function WorkspaceCanvasPane({
  canvasId,
  readOnly = false,
  header,
  workspaceId,
  onOpenItem,
  fileId,
  openCommentId,
  deckTitle,
  startDeck = false,
}: {
  canvasId: string;
  /** The file's name — what an exported deck is called (Stage 12). */
  deckTitle?: string;
  /** A new presentation: turn slide mode on, with a first slide. */
  startDeck?: boolean;
  /** The board's file — turns on comments (WP-6.1). */
  fileId?: string;
  /** Open the comments on this thread (a notification's link). */
  openCommentId?: string | null;
  /** Viewer-role access → board opens read-only. */
  readOnly?: boolean;
  /** Enables cross-item linking: a selected shape can be linked to a
   *  workspace item, and clicking that link opens the item inline. */
  workspaceId?: string;
  onOpenItem?: (node: WorkspaceItemNode) => void;
  /** When set, renders the unified ItemPaneHeader (title / ⚡ / sync
   *  status) above the canvas — the pane had zero chrome before. */
  header?: { workspaceId: string; node: WorkspaceItemNode };
}) {
  const { ydoc, provider, user, error, status } =
    useCanvasCollabProvider(canvasId);
  const presencePeers = usePresencePeers(provider);
  const [excalidrawAPI, setExcalidrawAPI] =
    useState<ExcalidrawImperativeAPI | null>(null);

  // The board follows the app theme by default; a manual flip of Excalidraw's
  // own toggle sticks (see canvasThemeStore). ``resolved()`` collapses the
  // app's light/dark/system into a concrete value.
  const appTheme = useThemeStore((s) => s.resolved());

  // The theme we last applied to / observed from Excalidraw. Lets ``handleChange``
  // tell a genuine user toggle apart from the echo of our own programmatic
  // ``updateScene`` when the app theme changes.
  const expectedThemeRef = useRef<"light" | "dark">(
    useCanvasThemeStore.getState().overridden
      ? useCanvasThemeStore.getState().theme
      : useThemeStore.getState().resolved()
  );

  // Initial scene data, built once at mount. Seeded from the overridden canvas
  // theme if the user set one, otherwise from the current app theme. ``getState()``
  // (not the hook) reads the persisted value without making theme a reactive dep.
  const initialData = useMemo(
    () => ({
      libraryItems: buildBundledLibraryItems(),
      appState: {
        theme: expectedThemeRef.current,
        viewBackgroundColor: bgForTheme(expectedThemeRef.current),
        // Clean, mockup-matching defaults for anything drawn on a fresh
        // board: architect stroke (no sketchy roughness) + the app accent.
        currentItemRoughness: 0,
        currentItemStrokeColor: "#d97757",
      },
    }),
    []
  );

  // Follow the app theme: when it changes and the user hasn't overridden the
  // board, push the new theme into Excalidraw. We bump ``expectedThemeRef``
  // first so the resulting ``onChange`` echo isn't mistaken for a manual flip.
  // Also re-assert our app-matched background each mount so the canvas never
  // falls back to Excalidraw's white default (which the dark filter renders as
  // a cool #121212 that doesn't match the rest of the UI).
  useEffect(() => {
    if (!excalidrawAPI) return;
    const store = useCanvasThemeStore.getState();
    store.followApp(appTheme);
    const themeChanged =
      !store.overridden && appTheme !== expectedThemeRef.current;
    if (themeChanged) expectedThemeRef.current = appTheme;
    // Background follows the *effective* board theme (the override when the
    // user flipped Excalidraw's own toggle, else the app theme).
    const wantBg = bgForTheme(expectedThemeRef.current);
    const bgWrong =
      excalidrawAPI.getAppState().viewBackgroundColor !== wantBg;
    // Separate literals (not a Partial<AppState> var) so each satisfies
    // updateScene under exactOptionalPropertyTypes.
    if (themeChanged && bgWrong) {
      excalidrawAPI.updateScene({
        appState: { theme: appTheme, viewBackgroundColor: wantBg },
      });
    } else if (themeChanged) {
      excalidrawAPI.updateScene({ appState: { theme: appTheme } });
    } else if (bgWrong) {
      excalidrawAPI.updateScene({
        appState: { viewBackgroundColor: wantBg },
      });
    }
  }, [appTheme, excalidrawAPI]);

  const binding = useExcalidrawCanvas({
    excalidrawAPI,
    ydoc,
    provider,
    user,
    readOnly,
  });

  // Slides-lite (Stage 12): slide mode is part of the document itself.
  const [deckOn, setDeckOn] = useState(false);
  useEffect(() => {
    if (!ydoc) return;
    const deck = deckMap(ydoc);
    const sync = () => setDeckOn(isDeck(ydoc));
    sync();
    deck.observe(sync);
    return () => deck.unobserve(sync);
  }, [ydoc]);
  const persistScene = useCallback(() => {
    const api = excalidrawAPI;
    if (api) binding.onChange(api.getSceneElements(), api.getAppState(), api.getFiles());
  }, [excalidrawAPI, binding]);
  useEffect(() => {
    if (!startDeck || readOnly || !binding.ready || !ydoc || !excalidrawAPI || isDeck(ydoc)) return;
    const hasFrame = excalidrawAPI.getSceneElements().some((e) => e.type === "frame");
    if (!hasFrame) {
      // The frame, then a title placed in it (its frameId) — not the
      // skeleton's "children", which moves them.
      const frameId = `slide-${crypto.randomUUID().slice(0, 12)}`;
      const made = convertToExcalidrawElements([
        { type: "frame", id: frameId, children: [], name: "Slide 1", x: 0, y: 0, width: SLIDE_W, height: SLIDE_H },
        { type: "text", x: 120, y: 360, text: "Your title", fontSize: 96, strokeColor: "#1e1e1e", frameId },
      ], { regenerateIds: false });
      excalidrawAPI.updateScene({ elements: [...excalidrawAPI.getSceneElementsIncludingDeleted(), ...made] });
      persistScene();
      const frame = made.find((e) => e.type === "frame");
      ydoc.transact(() => deckMap(ydoc).set("order", frame ? [frame.id] : []));
      window.setTimeout(() => frame && excalidrawAPI.scrollToContent(frame, { fitToContent: true }), 50);
    }
    ydoc.transact(() => {
      deckMap(ydoc).set("mode", "slides");
      notesMap(ydoc);
    });
  }, [startDeck, readOnly, binding.ready, ydoc, excalidrawAPI, persistScene]);

  // "Remove background" tool — tracks a single selected image and where to
  // float its button. containerRef converts Excalidraw's window-relative
  // viewport coords into coords inside our overlay.
  const containerRef = useRef<HTMLDivElement>(null);
  const [imageSel, setImageSel] = useState<ImageSelection | null>(null);
  const [bgState, setBgState] = useState<BgState>("idle");
  // Item-link clicks open the shared preview modal when available (0148).
  const previewItem = useItemPreview();
  // Cross-item linking (Phase 8) — a single selected shape can be linked
  // to a workspace item. Only wired when the pane knows its workspace.
  const linkingEnabled = !readOnly && !!workspaceId && !!onOpenItem;
  const [linkSel, setLinkSel] = useState<LinkSelection | null>(null);
  // Resolve a linked shape's item id → title/kind so the overlay pill can
  // show the item's real name instead of the raw wiki-link URL.
  const { data: tree } = useWorkspaceTree(workspaceId);
  const itemsById = useMemo(() => {
    const map = new Map<
      string,
      { title: string; kind: string; ref_id: string | null }
    >();
    const walk = (nodes: WorkspaceItemNode[]) => {
      for (const n of nodes) {
        map.set(n.id, { title: n.title, kind: n.kind, ref_id: n.ref_id });
        if (n.children) walk(n.children);
      }
    };
    walk(tree ?? []);
    return map;
  }, [tree]);
  const [pickerOpen, setPickerOpen] = useState(false);
  // The picker serves two flows: "link" attaches the selected shape to an
  // item (Phase 8); "insert" drops a fresh styled node bound to an item (A2).
  const [pickerMode, setPickerMode] = useState<"link" | "insert">("link");
  const selIdRef = useRef<string | null>(null);

  // --- RAG text push (debounced) --------------------------------------
  const debounceRef = useRef<number | null>(null);
  // Keep the last text we pushed so cosmetic edits (moving a shape) don't
  // trigger no-op POSTs.
  const lastTextRef = useRef<string>("");

  const schedulePush = useCallback(
    (elements: ChangeElements) => {
      if (readOnly) return;
      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current);
      }
      debounceRef.current = window.setTimeout(() => {
        debounceRef.current = null;
        // Structured serialization (A3): labels + connection graph + linked
        // items, so workspace chats understand the board — not just a flat
        // bag of its text.
        const text = canvasSceneToText(elements).trim();
        if (text === lastTextRef.current) return;
        lastTextRef.current = text;
        void canvasApi.updateText(canvasId, text).catch(() => {
          // Best-effort; a failed RAG sync shouldn't disrupt drawing.
        });
      }, TEXT_DEBOUNCE_MS);
    },
    [canvasId, readOnly]
  );

  // --- Drive thumbnail push (debounced, editors only) ------------------
  // Every whiteboard is a file (WP-3.2); its grid tile shows this picture.
  const [thumbFileId, setThumbFileId] = useState<string | null>(null);
  useEffect(() => {
    if (readOnly) return;
    let cancelled = false;
    canvasApi
      .get(canvasId)
      .then((m) => {
        if (!cancelled) setThumbFileId(m.file_id ?? null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [canvasId, readOnly]);
  const thumbTimerRef = useRef<number | null>(null);
  const lastThumbSigRef = useRef("");
  const scheduleThumb = useCallback(
    (elements: ChangeElements) => {
      if (readOnly || !thumbFileId || !excalidrawAPI) return;
      const live = elements.filter((e) => !e.isDeleted);
      const sig = `${live.length}:${live.reduce((n, e) => n + e.version, 0)}`;
      if (sig === lastThumbSigRef.current) return;
      if (thumbTimerRef.current !== null) window.clearTimeout(thumbTimerRef.current);
      thumbTimerRef.current = window.setTimeout(() => {
        thumbTimerRef.current = null;
        lastThumbSigRef.current = sig;
        const scene = excalidrawAPI.getSceneElements();
        if (!scene.length) return;
        void exportToBlob({
          elements: scene,
          appState: {
            ...excalidrawAPI.getAppState(),
            exportBackground: true,
            exportWithDarkMode: false,
            viewBackgroundColor: "#ffffff",
          },
          files: excalidrawAPI.getFiles(),
          mimeType: "image/png",
          maxWidthOrHeight: 640,
        })
          .then((blob: Blob) => officeApi.pushThumbnail(thumbFileId, blob))
          .catch(() => {
            // Best-effort — the grid falls back to the whiteboard icon.
          });
      }, THUMB_DEBOUNCE_MS);
    },
    [excalidrawAPI, readOnly, thumbFileId]
  );
  useEffect(
    () => () => {
      if (thumbTimerRef.current !== null) window.clearTimeout(thumbTimerRef.current);
    },
    []
  );

  // One onChange feeds the collab binding, the RAG text push, and
  // persistence of the user's light/dark choice (Excalidraw owns the theme
  // toggle; we mirror it into the store so it sticks across sessions).
  const handleChange = useCallback<OnChange>(
    (elements, appState, files) => {
      binding.onChange(elements, appState, files);
      schedulePush(elements);
      scheduleThumb(elements);
      // A theme that differs from what we last applied means the user flipped
      // Excalidraw's own toggle. Record it as a sticky override (or clear the
      // override if they re-synced to the current app theme).
      const nextTheme = (appState as { theme?: "light" | "dark" }).theme;
      if (nextTheme && nextTheme !== expectedThemeRef.current) {
        expectedThemeRef.current = nextTheme;
        useCanvasThemeStore
          .getState()
          .setManual(nextTheme, useThemeStore.getState().resolved());
        // Keep the drawing surface matched to the freshly-flipped theme.
        const wantBg = bgForTheme(nextTheme);
        if (
          (appState as { viewBackgroundColor?: string }).viewBackgroundColor !==
          wantBg
        ) {
          excalidrawAPI?.updateScene({
            appState: { viewBackgroundColor: wantBg },
          });
        }
      }

      // Surface the "Remove background" button for a single selected image.
      const selectedIds = appState.selectedElementIds;
      const picked = Object.keys(selectedIds).filter((id) => selectedIds[id]);
      let next: ImageSelection | null = null;
      if (!readOnly && picked.length === 1) {
        const el = elements.find((e) => e.id === picked[0]);
        if (el && el.type === "image" && !el.isDeleted && el.fileId) {
          const p = sceneCoordsToViewportCoords(
            // Anchor at the image's bottom-centre so the button floats
            // below the image — keeps it clear of the rotation handle
            // that sits above the top edge.
            { sceneX: el.x + el.width / 2, sceneY: el.y + el.height },
            appState
          );
          const rect = containerRef.current?.getBoundingClientRect();
          next = {
            elementId: el.id,
            fileId: el.fileId,
            left: p.x - (rect?.left ?? 0),
            top: p.y - (rect?.top ?? 0),
          };
        }
      }
      // Reset the button state when the selected image changes.
      if ((next?.elementId ?? null) !== selIdRef.current) {
        selIdRef.current = next?.elementId ?? null;
        setBgState("idle");
      }
      setImageSel(next);

      // "Link to item" affordance for a single selected non-image shape.
      let linkNext: LinkSelection | null = null;
      if (linkingEnabled && picked.length === 1) {
        const el = elements.find((e) => e.id === picked[0]);
        if (el && el.type !== "image" && !el.isDeleted) {
          const p = sceneCoordsToViewportCoords(
            { sceneX: el.x + el.width, sceneY: el.y },
            appState
          );
          const rect = containerRef.current?.getBoundingClientRect();
          const parsed = parseWikiHref(el.link);
          linkNext = {
            elementId: el.id,
            left: p.x - (rect?.left ?? 0),
            top: p.y - (rect?.top ?? 0),
            linked: !!parsed,
            itemId: parsed?.item ?? null,
            kind: parsed?.kind ?? null,
            refId: parsed?.ref ?? null,
          };
        }
      }
      setLinkSel(linkNext);
    },
    [binding.onChange, schedulePush, scheduleThumb, readOnly, linkingEnabled]
  );

  const handleRemoveBackground = useCallback(async () => {
    const api = excalidrawAPI;
    const wsId = workspaceId ?? header?.workspaceId;
    if (!api || !imageSel || !wsId || bgState === "working") return;
    setBgState("working");
    try {
      await removeImageBackground(api, imageSel.elementId, imageSel.fileId, wsId);
      setBgState("idle");
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error("Background removal failed", err);
      setBgState("error");
      window.setTimeout(() => setBgState("idle"), 4000);
    }
  }, [excalidrawAPI, imageSel, bgState, workspaceId, header?.workspaceId]);

  // Set (or clear) an element's link to a workspace item. Stores the same
  // relative wiki-href notes use, so Excalidraw renders its link badge and
  // ``onLinkOpen`` below can route the click back into the app.
  const setElementLink = useCallback(
    (elementId: string, href: string | null) => {
      const api = excalidrawAPI;
      if (!api || !workspaceId) return;
      const elements = api.getSceneElements().map((el) =>
        el.id === elementId ? { ...el, link: href } : el
      );
      api.updateScene({ elements });
      // Push the change through the collab binding so peers + persistence
      // see it (updateScene alone doesn't fire our onChange for this path).
      binding.onChange(
        api.getSceneElements(),
        api.getAppState(),
        api.getFiles()
      );
    },
    [excalidrawAPI, workspaceId, binding]
  );

  const handleLinkPicked = useCallback(
    (node: WorkspaceItemNode) => {
      if (!linkSel || !workspaceId) return;
      const href = buildWikiHref({
        id: node.id,
        kind: node.kind,
        refId: node.ref_id,
        title: node.title,
        workspaceId,
      });
      setElementLink(linkSel.elementId, href);
      setPickerOpen(false);
    },
    [linkSel, workspaceId, setElementLink]
  );

  // A2 — drop a first-class "item node": a clean terracotta node labelled
  // with the item's title and bound to it, created at the current viewport
  // centre. Clicking it opens the item (preview modal), so the node *is* the
  // workspace item, not just an annotation.
  const handleInsertItemNode = useCallback(
    (node: WorkspaceItemNode) => {
      const api = excalidrawAPI;
      if (!api || !workspaceId) return;
      const href = buildWikiHref({
        id: node.id,
        kind: node.kind,
        refId: node.ref_id,
        title: node.title,
        workspaceId,
      });
      const rect = containerRef.current?.getBoundingClientRect();
      const centre = viewportCoordsToSceneCoords(
        {
          clientX: (rect?.left ?? 0) + (rect?.width ?? 800) / 2,
          clientY: (rect?.top ?? 0) + (rect?.height ?? 500) / 2,
        },
        api.getAppState()
      );
      const width = 200;
      const height = 64;
      const created = convertToExcalidrawElements([
        {
          type: "rectangle",
          x: centre.x - width / 2,
          y: centre.y - height / 2,
          width,
          height,
          strokeColor: "#d97757",
          backgroundColor: "transparent",
          strokeWidth: 2,
          roughness: 0,
          roundness: { type: 3 },
          link: href,
          label: {
            text: node.title || "Untitled",
            fontSize: 16,
            strokeColor: "#d97757",
          },
        },
      ] as Parameters<typeof convertToExcalidrawElements>[0]);
      api.updateScene({
        elements: [...api.getSceneElements(), ...created],
      });
      // Push through the collab binding so peers + persistence see the node
      // (updateScene alone doesn't fire our onChange for this path).
      binding.onChange(
        api.getSceneElements(),
        api.getAppState(),
        api.getFiles()
      );
      setPickerOpen(false);
    },
    [excalidrawAPI, workspaceId, binding]
  );

  // Route a click on an element's link: workspace-item hrefs open in the
  // preview modal (falling back to inline open when no preview handler is in
  // context); anything else falls through to Excalidraw's default (new tab).
  const handleLinkOpen = useCallback(
    (
      element: { link?: string | null },
      event: { preventDefault: () => void }
    ) => {
      const parsed = parseWikiHref(element.link);
      const open = previewItem ?? onOpenItem;
      if (!parsed || !open) return;
      event.preventDefault();
      open({
        id: parsed.item,
        kind: parsed.kind as WorkspaceItemNode["kind"],
        ref_id: parsed.ref,
        title: "",
        icon: null,
        position: 0,
        indexing_status: null,
        children: [],
      });
    },
    [onOpenItem, previewItem]
  );

  // Excalidraw's top-right custom UI. MUST be a stable reference — passing a
  // fresh inline function every render changes Excalidraw's props each cycle,
  // which loops against ``handleChange``'s setState (React error #185, "max
  // update depth"). Returns null when linking is off / read-only.
  const renderTopRightUI = useCallback(() => {
    if (!linkingEnabled || readOnly) return null;
    return (
      <button
        type="button"
        onClick={() => {
          setPickerMode("insert");
          setPickerOpen(true);
        }}
        title="Drop a workspace item onto the board as a linked node"
        className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--text)] transition hover:bg-[var(--surface-hover)]"
      >
        <Plus className="h-3.5 w-3.5" />
        Insert item
      </button>
    );
  }, [linkingEnabled, readOnly]);

  // Clear any pending debounce on unmount / canvas swap.
  useEffect(() => {
    return () => {
      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
      lastTextRef.current = "";
    };
  }, [canvasId]);

  if (error) {
    return <ErrorState>{error}</ErrorState>;
  }

  const canvasSurface = (
    <div
      ref={containerRef}
      className="promptly-canvas relative h-full min-h-0 w-full flex-1"
      // Stop publishing our cursor once the pointer leaves the board, so
      // peers don't see a stranded cursor sitting where we last were.
      onPointerLeave={binding.clearPointer}
    >
      {/* Gate interaction until the binding is live so early strokes can't
       *  land before the Yjs doc is wired (they'd be dropped). Excalidraw
       *  mounts underneath; remote content streams in once synced. */}
      {fileId && (
        <CanvasComments fileId={fileId} api={excalidrawAPI} provider={provider} openThreadId={openCommentId} />
      )}
      {!binding.ready && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-[color-mix(in_srgb,var(--bg)_60%,transparent)] text-sm text-[var(--text-muted)]">
          <span className="inline-flex items-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin" />
            Connecting canvas…
          </span>
        </div>
      )}
      {imageSel && (
        <div
          className="absolute z-20"
          style={{
            left: imageSel.left,
            top: imageSel.top,
            transform: "translate(-50%, 12px)",
          }}
        >
          <button
            type="button"
            onClick={handleRemoveBackground}
            disabled={bgState === "working"}
            title="Remove the background from this image"
            className="inline-flex items-center gap-2 whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium text-[var(--text)] shadow-md transition hover:bg-[var(--surface-hover)] disabled:opacity-70"
          >
            {bgState === "working" ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Removing background…
              </>
            ) : bgState === "error" ? (
              <>
                <Wand2 className="h-3.5 w-3.5 text-[var(--danger)]" />
                Failed — try again
              </>
            ) : (
              <>
                <Wand2 className="h-3.5 w-3.5" />
                Remove background
              </>
            )}
          </button>
        </div>
      )}
      {linkSel &&
        (() => {
          const info = linkSel.itemId ? itemsById.get(linkSel.itemId) : null;
          const title = info?.title || (linkSel.linked ? "Linked item" : "");
          const PillIcon =
            LINK_PILL_ICON[(info?.kind || linkSel.kind || "note") as string] ??
            FileText;
          return (
            <div
              className="absolute z-20 flex items-center gap-1"
              style={{
                left: linkSel.left,
                top: linkSel.top,
                transform: "translate(6px, -6px)",
              }}
            >
              {linkSel.linked ? (
                <>
                  {/* Terracotta name pill — click opens the linked item. */}
                  <button
                    type="button"
                    onClick={() => {
                      if (!linkSel.itemId) return;
                      const open = previewItem ?? onOpenItem;
                      open?.({
                        id: linkSel.itemId,
                        kind: (linkSel.kind ??
                          "note") as WorkspaceItemNode["kind"],
                        ref_id: info?.ref_id ?? linkSel.refId,
                        title,
                        icon: null,
                        position: 0,
                        indexing_status: null,
                        children: [],
                      });
                    }}
                    title={`Open “${title}”`}
                    className="inline-flex max-w-[14rem] items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--highlight)] bg-[var(--highlight-soft)] px-2.5 py-1 text-xs font-medium text-[var(--accent-text)] shadow-md transition hover:border-[var(--highlight)] hover:bg-[var(--highlight-soft)]"
                  >
                    <PillIcon className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{title}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPickerMode("link");
                      setPickerOpen(true);
                    }}
                    title="Change the linked item"
                    aria-label="Change linked item"
                    className="inline-flex items-center rounded-full border border-[var(--border)] bg-[var(--surface)] p-1 text-[var(--text-muted)] shadow-md transition hover:text-[var(--text)]"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setElementLink(linkSel.elementId, null)}
                    title="Remove the link"
                    aria-label="Remove link"
                    className="inline-flex items-center rounded-full border border-[var(--border)] bg-[var(--surface)] p-1 text-[var(--text-muted)] shadow-md transition hover:text-[var(--danger)]"
                  >
                    <Link2Off className="h-3.5 w-3.5" />
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setPickerMode("link");
                    setPickerOpen(true);
                  }}
                  title="Link this shape to a workspace item"
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs font-medium text-[var(--text)] shadow-md transition hover:bg-[var(--surface-hover)]"
                >
                  <Link2 className="h-3.5 w-3.5" />
                  Link to item
                </button>
              )}
            </div>
          );
        })()}
      <Excalidraw
        excalidrawAPI={setExcalidrawAPI}
        onChange={handleChange}
        onPointerUpdate={binding.onPointerUpdate}
        onLinkOpen={linkingEnabled ? handleLinkOpen : undefined}
        viewModeEnabled={readOnly}
        initialData={initialData}
        // Render "Insert item" *inside* Excalidraw's own top-right cluster
        // so it lays out beside the Library button instead of overlapping it.
        // Stable reference (see the useCallback above) — an inline function
        // here loops Excalidraw's update cycle.
        renderTopRightUI={renderTopRightUI}
      />
      {pickerOpen && workspaceId && (
        <WorkspaceItemPicker
          workspaceId={workspaceId}
          onPick={
            pickerMode === "insert" ? handleInsertItemNode : handleLinkPicked
          }
          onClose={() => setPickerOpen(false)}
        />
      )}
    </div>
  );

  if (deckOn && excalidrawAPI && ydoc) {
    return (
      <SlidesPanel api={excalidrawAPI} ydoc={ydoc} readOnly={readOnly} persist={persistScene} title={deckTitle ?? "Presentation"} fileId={fileId}>
        {canvasSurface}
      </SlidesPanel>
    );
  }
  if (!header) return canvasSurface;
  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col">
      <ItemPaneHeader
        workspaceId={header.workspaceId}
        itemId={header.node.id}
        kind="canvas"
        fallbackTitle={header.node.title}
        canEdit={!readOnly}
        status={
          <>
            <PresenceChips peers={presencePeers} />
            <CanvasSyncChip status={status} ready={binding.ready} />
          </>
        }
      />
      {canvasSurface}
    </div>
  );
}

/** Connected / Syncing / Offline chip for the canvas header — the board
 *  previously synced in total silence. */
function CanvasSyncChip({
  status,
  ready,
}: {
  status: "connecting" | "connected" | "disconnected";
  ready: boolean;
}) {
  if (status === "connected" && ready) {
    return (
      <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
        <span className="h-1.5 w-1.5 rounded-full bg-[var(--success)]" />
        Synced live
      </span>
    );
  }
  if (status === "disconnected") {
    return (
      <span
        className="inline-flex items-center gap-1.5 text-[11px] text-[var(--warning)]"
        title="Reconnecting — edits keep applying locally and sync when the connection returns"
      >
        <span className="h-1.5 w-1.5 rounded-full bg-[var(--warning)]" />
        Offline
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
      <Loader2 className="h-3 w-3 animate-spin" />
      Connecting…
    </span>
  );
}
