import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AppWindow,
  ArrowLeft,
  ExternalLink,
  Check,
  CloudOff,
  Download,
  History,
  Loader2,
  MessagesSquare,
  MoreHorizontal,
  Pencil,
  Share2,
  Sparkles,
  Star,
  TriangleAlert,
  Undo2,
} from "lucide-react";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";

import { filesApi } from "@/api/files";
import { downloadAuthed, extractError } from "@/components/files/helpers";
import { ShareGrantsModal } from "@/components/files/ShareGrantsModal";
import { VersionHistoryPanel } from "@/components/files/VersionHistoryPanel";
import { useAskPage } from "@/components/ask/context";
import { ask as askPanel, onAskChanged, useAsk } from "@/components/ask/state";
import { ErrorState } from "@/components/shared/Callout";
import { useIsMobile } from "@/hooks/useIsMobile";
import { usePopoverDismiss } from "@/hooks/usePopoverDismiss";
import { BoardButton } from "@/components/frame/BoardButton";
import { useInFrame, useIsApp } from "@/components/frame/dockState";
import { Button } from "@/components/shared/Button";
import { IconButton } from "@/components/shared/IconButton";
import { useBottomBarInset } from "@/components/shared/ToastViewport";
import { useSaysOffline } from "@/components/layout/offlineSaid";
import { toast } from "@/store/toastStore";
import { SkeletonRows } from "@/components/shared/Skeleton";
import type { MenuItem as MenuRow } from "@/components/shared/Menu";
import { promptText } from "@/components/shared/PromptDialog";
import { cn } from "@/utils/cn";

import { itemsApi, loadItemDoc, type ItemDoc } from "./api";
import { isOffline } from "./offlineStore";
import { askItem } from "./ask";
import { OldQuestions, useOldQuestions } from "./OldQuestions";
import { itemIcon, loadModule } from "./registry";
import type { ItemModule } from "./types";
import { useItem, type ItemHandle } from "./useItem";
import { setItemTimeZone } from "./ui/format";
import { useAuthStore } from "@/store/authStore";
import { useRecordOpen } from "@/hooks/useRecordOpen";
import "./ui/items.css";

/**
 * ``/files/item/:fileId`` — an app's file opened as its app.
 *
 * The shell is the same for every kind: header (back, icon, name you can
 * rename, save state, the kind's quick action, Ask, ⋯ for share / history /
 * download / undo) and the kind's **tabs**. Ask is Promptly's one panel
 * (``components/ask``), which this page tells what is open. The kind module
 * supplies only its tab views.
 */
export function ItemPage({ standalone = false }: { standalone?: boolean } = {}) {
  const { fileId = "" } = useParams<{ fileId: string }>();
  const { data: doc, error, isLoading } = useQuery({
    queryKey: ["item", fileId],
    queryFn: () => loadItemDoc(fileId),
    retry: (n, e) => n < 2 && !isOffline(e),
    staleTime: Infinity,
    gcTime: 0,
  });
  // Today's "Recent" strip (filed as the app's file server-side).
  useRecordOpen("file", doc ? fileId : null);
  const [module, setModule] = useState<ItemModule | null | undefined>(undefined);

  useEffect(() => {
    if (!doc) return;
    let live = true;
    loadModule(doc.kind)
      .then((m) => live && setModule(m))
      .catch(() => live && setModule(null));
    return () => {
      live = false;
    };
  }, [doc]);

  if (error) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <ErrorState>This item couldn't be opened — {extractError(error)}</ErrorState>
      </div>
    );
  }
  if (isLoading || !doc || module === undefined) {
    return (
      <div className="h-full bg-[var(--bg)]">
        <div className="h-14 border-b border-[var(--border)]" />
        <SkeletonRows count={7} label="Opening…" className="mx-auto w-full max-w-2xl px-2 pt-6" />
      </div>
    );
  }
  return <ItemShell key={doc.file_id} doc={doc} module={module} standalone={standalone} />;
}

function ItemShell({ doc, module, standalone }: { doc: ItemDoc<any>; module: ItemModule | null; standalone: boolean }) {
  const isPhone = useIsMobile();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const item = useItem<any>(doc);
  useIsApp(doc.kind);
  const spec = doc.spec;
  const tabs = module?.tabs ?? [];
  const tabParam = params.get("tab");
  const [tab, setTabState] = useState<string>(() => (tabParam && tabs.some((t) => t.id === tabParam) ? tabParam : tabs[0]?.id ?? ""));
  const [title, setTitle] = useState(doc.title);
  const [menu, setMenu] = useState(false);
  const [share, setShare] = useState(false);
  const [history, setHistory] = useState(false);
  const [oldOnes, setOldOnes] = useState(false);
  const hasOld = useOldQuestions(doc.file_id, menu || !!module?.bare).length > 0;
  const [starred, setStarred] = useState(doc.starred);
  const menuRef = useRef<HTMLDivElement>(null);
  usePopoverDismiss(menu, menuRef, () => setMenu(false));

  const setTab = useCallback(
    (id: string) => {
      setTabState(id);
      const p = new URLSearchParams(params);
      if (id === tabs[0]?.id) p.delete("tab");
      else p.set("tab", id);
      setParams(p, { replace: true });
    },
    [params, setParams, tabs],
  );

  // The kind module loads after the first render: honour ?tab= once its tabs exist.
  const tabsReady = tabs.length > 0;
  useEffect(() => {
    if (tabsReady && tabParam && tabs.some((t) => t.id === tabParam)) setTabState(tabParam);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabsReady]);

  // Ask is the same panel everywhere; it only needs to know what is open.
  useAskPage(askItem({ file_id: doc.file_id, kind: doc.kind, title }));
  const asking = useAsk((s) => s.open);
  const ask = useCallback((text: string, opts?: { send?: boolean }) => askPanel({ text, send: opts?.send !== false }), []);

  // Arrived by a link that wants to ask (the widget's "Log food"): the box
  // is there, ready to type in.
  useEffect(() => {
    if (tabParam !== "ask") return;
    askPanel({ send: false });
    const p = new URLSearchParams(params);
    p.delete("tab");
    setParams(p, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabParam]);

  // What Ask changed in this file is on screen at once.
  const refresh = useRef(item.refresh);
  refresh.current = item.refresh;
  useEffect(
    () =>
      onAskChanged((c) => {
        if (!c.item || c.item === doc.file_id) void refresh.current();
      }),
    [doc.file_id],
  );

  const rename = async (to = title) => {
    const next = to.trim();
    if (!next || next === doc.title) {
      setTitle(doc.title);
      return;
    }
    try {
      await filesApi.renameFile(doc.file_id, `${next}${spec?.suffix ?? ""}`);
      setTitle(next);
      qc.invalidateQueries({ queryKey: ["files"] });
    } catch (e) {
      toast.error(extractError(e));
      setTitle(doc.title);
    }
  };

  const toggleStar = async () => {
    try {
      await (starred ? filesApi.bulkUnstar : filesApi.bulkStar)({ file_ids: [doc.file_id], folder_ids: [] });
      setStarred(!starred);
    } catch (e) {
      toast.error(extractError(e));
    }
  };

  // The app's own colour is its mark only (the header icon). Buttons, tabs
  // and selection use Promptly's accent, like everywhere else in the suite.
  const accent = spec?.color ?? "#D97757";
  const ACTION = "var(--accent)";
  // Sheets and menus render in a portal, outside this tree: give the whole
  // page the accent while it's open.
  useEffect(() => {
    setItemTimeZone((useAuthStore.getState().user?.settings as { timezone?: string } | undefined)?.timezone);
    const root = document.documentElement;
    root.style.setProperty("--item-accent", ACTION);
    // Apps size their own touch targets; opt out of the global icon-button minimum.
    root.dataset.itemApp = "";
    return () => {
      root.style.removeProperty("--item-accent");
      delete root.dataset.itemApp;
    };
  }, []);
  const style = { "--item-accent": ACTION } as CSSProperties;
  const Icon = module?.icon ?? itemIcon(spec?.icon);
  const onboarding = !!module?.needsOnboarding?.(item.data) && !!module.Onboarding && item.canEdit;
  const active = tabs.find((t) => t.id === tab) ?? tabs[0];
  const primary = module?.primaryAction?.(item, { goTo: setTab, ask }) ?? null;

  // A view with its own top gets what this header would have had.
  const bare = !!module?.bare;
  const named = title.trim() || doc.title;
  const shell = useMemo(() => {
    if (!bare) return undefined;
    const menu: MenuRow[] = [
      item.canEdit && { icon: Undo2, label: "Undo my last change", disabled: !item.canUndo, onSelect: item.undo },
      doc.is_owner && { icon: Share2, label: "Share", onSelect: () => setShare(true) },
      doc.is_owner && { icon: Star, label: starred ? "Unstar" : "Star", onSelect: () => void toggleStar() },
      item.canEdit && doc.is_owner && {
        icon: Pencil,
        label: "Rename",
        onSelect: () => void promptText({ title: "Rename", initialValue: named, confirmLabel: "Rename" }).then((t) => void (t && rename(t))),
      },
      { icon: History, label: "Earlier versions", onSelect: () => setHistory(true) },
      hasOld && { icon: MessagesSquare, label: "Earlier questions", onSelect: () => setOldOnes(true) },
      standalone
        ? { icon: ExternalLink, label: "Open in Promptly", onSelect: () => void window.open(`/files/item/${doc.file_id}`, "_blank", "noopener") }
        : { icon: AppWindow, label: "Install as an app", onSelect: () => navigate(`/app/${doc.file_id}/`) },
    ];
    return { menu, asking, toggleAsk: () => (asking ? useAsk.getState().setOpen(false) : askPanel()) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bare, item, doc, starred, named, standalone, asking, hasOld]);

  const viewProps = useMemo(
    () => ({ item, isPhone, ask, goTo: setTab, doc: named === doc.title ? doc : { ...doc, title: named }, shell }),
    [item, isPhone, ask, setTab, doc, named, shell],
  );

  const body = !module ? (
    <div className="p-6">
      <ErrorState tone="warning">
        {spec?.name ?? "This item"} can't be shown here: this server doesn't have the app for this file. Its data is
        safe — you can download it from the ⋯ menu.
      </ErrorState>
    </div>
  ) : onboarding && module.Onboarding ? (
    <module.Onboarding {...viewProps} />
  ) : active ? (
    <Suspense
      fallback={
        <SkeletonRows count={7} label="Loading…" className="mx-auto w-full max-w-2xl px-2 pt-6" />
      }
    >
      <active.View {...viewProps} />
    </Suspense>
  ) : null;

  const shown = active?.id;

  // In a window of its own a phone has the parts as a bar at the bottom. In
  // Promptly Promptly's own bar is there, and they are under the head.
  const inFrame = useInFrame();
  const phoneBar = isPhone && !bare && !inFrame && !onboarding && tabs.length > 1;
  const fromFiles = window.location.pathname.startsWith("/files/");
  // Toasts sit above the phone tab bar, not on top of it.
  useBottomBarInset(64, phoneBar);
  // Promptly's frame has the page's <main> already.
  const Main = inFrame ? "div" : "main";

  return (
    <div style={style} className="flex h-full min-h-0 flex-col bg-[var(--bg)]">
      {/* Header */}
      {!bare && <header className="flex h-14 shrink-0 items-center gap-1.5 px-2 pt-safe pl-safe pr-safe md:gap-2 md:px-4">
        {/* As its own app there's nowhere to go back to. */}
        {!(isPhone && fromFiles) && <BoardButton />}
        {!standalone && fromFiles && (
          <button
            type="button"
            aria-label="Back"
            onClick={() => navigate(-1)}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] hover:bg-[var(--hover)]"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
        )}
        <span
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-white"
          style={{ background: accent }}
          aria-hidden
        >
          <Icon className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          {item.canEdit && doc.is_owner ? (
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onBlur={() => void rename()}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                if (e.key === "Escape") {
                  setTitle(doc.title);
                  (e.target as HTMLInputElement).blur();
                }
              }}
              aria-label="Name"
              className="w-full truncate rounded-lg bg-transparent px-1.5 py-1 text-[15px] font-semibold text-[var(--text)] outline-none hover:bg-[var(--hover)] focus:bg-[var(--surface)] focus:ring-2 focus:ring-[var(--ring)]"
            />
          ) : (
            <h1 className="truncate px-1.5 text-[15px] font-semibold text-[var(--text)]">{doc.title}</h1>
          )}
          <SaveState item={item} name={spec?.name ?? ""} title={title} />
        </div>
        {primary && !isPhone && (
          <button
            type="button"
            onClick={primary.onClick}
            className="hidden h-9 items-center gap-1.5 rounded-xl bg-[var(--item-accent-fill)] px-3 text-sm font-semibold text-white shadow-[var(--shadow-sm)] hover:brightness-95 md:inline-flex"
          >
            {primary.icon}
            {primary.label}
          </button>
        )}
        {spec && isPhone && <IconButton label="Ask" icon={Sparkles} active={asking} onClick={() => askPanel()} />}
        {spec && !isPhone && (
          <Button variant="ghost" leftIcon={<Sparkles className="h-4 w-4" />} aria-pressed={asking} onClick={() => (asking ? useAsk.getState().setOpen(false) : askPanel())}>
            Ask
          </Button>
        )}
        <div className="relative" ref={menuRef}>
          <button
            type="button"
            aria-label="More"
            aria-haspopup="menu"
            aria-expanded={menu}
            onClick={() => setMenu((m) => !m)}
            className="flex h-10 w-10 items-center justify-center rounded-xl text-[var(--text-muted)] hover:bg-[var(--hover)]"
          >
            <MoreHorizontal className="h-5 w-5" />
          </button>
          {menu && (
            <div role="menu" className="absolute right-0 top-11 z-50 w-56 overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] py-1 shadow-[var(--shadow-lg)]">
              {item.canEdit && (
                <MenuItem icon={Undo2} label="Undo my last change" disabled={!item.canUndo} onClick={() => { item.undo(); setMenu(false); }} />
              )}
              {doc.is_owner && <MenuItem icon={Share2} label="Share" onClick={() => { setShare(true); setMenu(false); }} />}
              {doc.is_owner && <MenuItem icon={Star} label={starred ? "Unstar" : "Star"} onClick={() => { void toggleStar(); setMenu(false); }} />}
              {hasOld && <MenuItem icon={MessagesSquare} label="Earlier questions" onClick={() => { setOldOnes(true); setMenu(false); }} />}
              <MenuItem icon={History} label="Version history" onClick={() => { setHistory(true); setMenu(false); }} />
              {standalone ? (
                <MenuItem
                  icon={ExternalLink}
                  label="Open in Promptly"
                  onClick={() => {
                    setMenu(false);
                    window.open(`/files/item/${doc.file_id}`, "_blank", "noopener");
                  }}
                />
              ) : (
                <MenuItem
                  icon={AppWindow}
                  label="Install as an app"
                  onClick={() => {
                    setMenu(false);
                    navigate(`/app/${doc.file_id}/`);
                  }}
                />
              )}
              <MenuItem
                icon={Download}
                label="Download (JSON)"
                onClick={() => {
                  setMenu(false);
                  void downloadAuthed({ id: doc.file_id, filename: `${doc.title}${spec?.suffix ?? ""}.json` });
                }}
              />
            </div>
          )}
        </div>
      </header>}

      <FileBanners doc={doc} item={item} filled={module?.filled} />

      {!bare && !phoneBar && tabs.length > 1 && !onboarding && (
        <nav aria-label={`${spec?.name ?? "Item"} sections`} className="flex shrink-0 gap-1 overflow-x-auto border-b border-[var(--border)] px-2 [scrollbar-width:none] md:px-4">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              aria-current={t.id === shown ? "page" : undefined}
              className={cn(
                "relative flex h-11 items-center gap-2 whitespace-nowrap px-3 text-sm font-medium transition",
                t.id === shown ? "text-[var(--text)]" : "text-[var(--text-muted)] hover:text-[var(--text)]",
              )}
            >
              <t.icon className="h-4 w-4" />
              {t.label}
              {t.id === shown && <span className="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-[var(--item-accent-fill)]" />}
            </button>
          ))}
        </nav>
      )}

      <div className="relative flex min-h-0 flex-1">
        <Main
          className={cn(
            "min-w-0 flex-1",
            bare ? "overflow-hidden" : "overflow-y-auto",
            phoneBar && "pb-[calc(64px+env(safe-area-inset-bottom,0px))]",
          )}
        >
          {body}
        </Main>
      </div>

      {/* Phone tab bar */}
      {phoneBar && (
        <nav
          aria-label={`${spec?.name ?? "Item"} sections`}
          className="fixed inset-x-0 bottom-0 z-40 flex border-t border-[var(--border)] bg-[color-mix(in_srgb,var(--bg)_92%,transparent)] pb-safe backdrop-blur"
        >
          {tabs.map((t) => {
            const on = t.id === shown;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                aria-current={on ? "page" : undefined}
                className={cn(
                  "flex h-16 flex-1 flex-col items-center justify-center gap-1 text-[11px] font-medium transition",
                  on ? "text-[var(--item-accent)]" : "text-[var(--text-muted)]",
                )}
              >
                <t.icon className={cn("h-[22px] w-[22px]", on && "item-pop")} />
                {t.label}
              </button>
            );
          })}
        </nav>
      )}

      <ShareGrantsModal
        open={share}
        resource={share ? { type: "file", id: doc.file_id, name: doc.filename, supports_edit: true } : null}
        onClose={() => setShare(false)}
      />
      <OldQuestions fileId={doc.file_id} name={spec?.name ?? doc.title} open={oldOnes} onClose={() => setOldOnes(false)} />
      {history && (
        <VersionHistoryPanel
          fileId={doc.file_id}
          onClose={() => setHistory(false)}
          onRestored={() => {
            setHistory(false);
            void item.refresh();
          }}
        />
      )}
    </div>
  );
}

/** "Offline — this device's copy" and "This file is 85% full — archive". */
function FileBanners({ doc, item, filled }: { doc: ItemDoc<any>; item: ItemHandle<any>; filled?: ItemModule["filled"] }) {
  const [size, setSize] = useState(doc.size_bytes ?? 0);
  const [open, setOpen] = useState(false);
  const yearAgo = (() => {
    const d = new Date();
    d.setFullYear(d.getFullYear() - 1);
    return d.toISOString().slice(0, 10);
  })();
  const [before, setBefore] = useState(yearAgo);
  const [busy, setBusy] = useState(false);
  const max = doc.max_bytes ?? 0;
  const pct = Math.min(100, Math.floor(Math.max(max ? size / max : 0, filled?.(item.data) ?? 0) * 100));
  const offline = !item.connected;
  useSaysOffline();

  const run = async () => {
    setBusy(true);
    try {
      const res = await itemsApi.archive(doc.file_id, before);
      item.accept(res);
      setSize(res.size_bytes);
      setOpen(false);
      toast.success("Older data moved to an archive file next to this one.");
    } catch (e) {
      toast.error(extractError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {offline && (
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border)] bg-[var(--warning-bg)] px-4 py-1.5 text-xs text-[var(--text)]" role="status">
          <CloudOff className="h-3.5 w-3.5 shrink-0 text-[var(--warning)]" />
          You're offline. What you do is kept on this device, and saves by itself later.
        </div>
      )}
      {pct >= 75 && item.canEdit && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-1.5 text-xs text-[var(--text)]" role="status">
          <TriangleAlert className="h-3.5 w-3.5 shrink-0 text-[var(--warning)]" />
          <span className="min-w-0 flex-1">
            This file is {pct}% full.{" "}
            {doc.can_archive ? "Archive older data to keep it fast." : "Start a new file for the next period soon."}
          </span>
          {doc.can_archive && (
            <button type="button" onClick={() => setOpen(true)} className="rounded-lg border border-[var(--border)] px-2 py-1 font-medium hover:bg-[var(--hover)]">
              Archive older data
            </button>
          )}
        </div>
      )}
      {open && (
        <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/40 md:items-center" role="dialog" aria-modal="true" aria-label="Archive older data">
          <div className="w-full max-w-md rounded-t-3xl bg-[var(--bg)] p-5 shadow-[var(--shadow-lg)] md:rounded-2xl">
            <h2 className="text-base font-semibold text-[var(--text)]">Archive older data</h2>
            <p className="mt-1 text-sm text-[var(--text-muted)]">
              Everything before this date moves to a new file next to this one — still yours, still searchable, and your
              chats can still read it. This file keeps the rest.
            </p>
            <label className="mt-4 flex flex-col gap-1 text-xs font-medium text-[var(--text-muted)]">
              Archive everything before
              <input
                type="date"
                value={before}
                onChange={(e) => setBefore(e.target.value)}
                className="h-11 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-base text-[var(--text)]"
              />
            </label>
            <div className="mt-5 flex gap-2">
              <button type="button" onClick={() => setOpen(false)} className="h-11 flex-1 rounded-xl border border-[var(--border)] text-sm">
                Cancel
              </button>
              <button
                type="button"
                disabled={busy || !before}
                onClick={() => void run()}
                className="h-11 flex-1 rounded-xl bg-[var(--item-accent-fill)] text-sm font-semibold text-white disabled:opacity-50"
              >
                {busy ? "Archiving…" : "Archive"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function SaveState({ item, name, title }: { item: ItemHandle<unknown>; name: string; title: string }) {
  // The app name under the title says what kind of thing this is; when the
  // title already is the app name, saying it twice is noise.
  const same = name.trim().toLowerCase() === title.trim().toLowerCase();
  const map = {
    saved: { icon: Check, text: "Saved", cls: "" },
    saving: { icon: Loader2, text: "Saving…", cls: "animate-spin" },
    offline: { icon: CloudOff, text: "Offline — will save when back", cls: "" },
    error: { icon: TriangleAlert, text: "Not saved", cls: "" },
    readonly: { icon: null, text: `View only · ${name}`, cls: "" },
  } as const;
  const s = map[item.status];
  return (
    <div className={cn("flex items-center gap-1 px-1.5 text-[11px] leading-tight", item.status === "offline" || item.status === "error" ? "text-[var(--warning)]" : "text-[var(--text-muted)]")} aria-live="polite">
      {s.icon && <s.icon className={cn("h-3 w-3", s.cls)} />}
      <span className="truncate">{item.status === "saved" && !same ? name : s.text}</span>
    </div>
  );
}

function MenuItem({
  icon: Icon,
  label,
  onClick,
  disabled,
}: {
  icon: typeof Share2;
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left text-sm text-[var(--text)] hover:bg-[var(--hover)] disabled:opacity-40"
    >
      <Icon className="h-4 w-4 text-[var(--text-muted)]" />
      {label}
    </button>
  );
}
