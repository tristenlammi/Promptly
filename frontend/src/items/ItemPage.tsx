import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AppWindow,
  ExternalLink,
  CloudOff,
  Download,
  History,
  MessagesSquare,
  Pencil,
  Share2,
  Sparkles,
  Star,
  TriangleAlert,
  Undo2,
} from "lucide-react";
import { isValidElement, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type CSSProperties } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";

import { filesApi } from "@/api/files";
import { downloadAuthed, extractError } from "@/components/files/helpers";
import { ShareGrantsModal } from "@/components/files/ShareGrantsModal";
import { VersionHistoryPanel } from "@/components/files/VersionHistoryPanel";
import { useAskPage } from "@/components/ask/context";
import { ask as askPanel, onAskChanged, useAsk } from "@/components/ask/state";
import { ErrorState } from "@/components/shared/Callout";
import { useIsMobile } from "@/hooks/useIsMobile";
import { shortName } from "@/components/frame/dockParts";
import { useInFrame, useIsApp } from "@/components/frame/dockState";
import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { Field, TextInput } from "@/components/shared/Field";
import { IconButton } from "@/components/shared/IconButton";
import { PageHeader } from "@/components/shared/PageHeader";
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
import { useMainAction } from "./main";
import { loadModule } from "./registry";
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
export function ItemPage({ standalone = false, fileId: own }: { standalone?: boolean; fileId?: string } = {}) {
  const params = useParams<{ fileId: string }>();
  const fileId = own ?? params.fileId ?? "";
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
        <ErrorState>This couldn't be opened. {extractError(error)}</ErrorState>
      </div>
    );
  }
  if (isLoading || !doc || module === undefined) {
    return (
      <div className="h-full bg-[var(--bg)]">
        <div className="h-[var(--h-head)]" />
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
  const [share, setShare] = useState(false);
  const [history, setHistory] = useState(false);
  const [oldOnes, setOldOnes] = useState(false);
  const hasOld = useOldQuestions(doc.file_id, true).length > 0;
  const [starred, setStarred] = useState(doc.starred);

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
  const onboarding = !!module?.needsOnboarding?.(item.data) && !!module.Onboarding && item.canEdit;
  const active = tabs.find((t) => t.id === tab) ?? tabs[0];
  const nav = { goTo: setTab, ask, tab: active?.id ?? "" };
  // What the open part says is its main thing, else what the app says.
  const said = useMainAction((s) => s.main);
  const byApp = module?.primaryAction?.(item, nav) ?? null;
  const primary = onboarding ? null : said !== undefined ? said && { label: said.label, icon: said.icon, onClick: said.run } : isPhone ? null : byApp;

  // A view with its own top gets what this header would have had.
  const bare = !!module?.bare;
  const named = title.trim() || doc.title;
  // Its own name if it was given one, else what the dock calls it.
  const app = spec && named === spec.name ? shortName({ id: doc.kind, name: named }) : named;
  // Parts in the switch at the top; the rest (Settings) is in the menu.
  const inSwitch = tabs.filter((t) => !t.inMenu);
  const own = bare || onboarding ? [] : [...(module?.more?.(item, nav) ?? []), ...tabs.filter((t) => t.inMenu).map((t): MenuRow => ({ icon: t.icon, label: t.label, onSelect: () => setTab(t.id) }))];
  const shell = useMemo(() => {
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
      !bare && {
        icon: Download,
        label: "Download a copy",
        onSelect: () => void downloadAuthed({ id: doc.file_id, filename: `${doc.title}${spec?.suffix ?? ""}.json` }),
      },
    ];
    if (own.length) menu.unshift(...own, { type: "divider" });
    return { menu, asking, toggleAsk: () => (asking ? useAsk.getState().setOpen(false) : askPanel()) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bare, item, doc, starred, named, standalone, asking, hasOld, tab, module, onboarding]);

  const viewProps = useMemo(
    () => ({ item, isPhone, ask, goTo: setTab, doc: named === doc.title ? doc : { ...doc, title: named }, shell: bare ? shell : undefined }),
    [item, isPhone, ask, setTab, doc, named, shell, bare],
  );

  const body = !module ? (
    <div className="p-6">
      <ErrorState tone="warning">
        {spec?.name ?? "This item"} can't be shown here: this server doesn't have the app for it. What's in it is
        safe: you can download it from the menu at the top.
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
  const phoneBar = isPhone && !bare && !inFrame && !onboarding && inSwitch.length > 1;
  const fromFiles = window.location.pathname.startsWith("/files/");
  // Toasts sit above the phone tab bar, not on top of it.
  useBottomBarInset(64, phoneBar);
  // Promptly's frame has the page's <main> already.
  const Main = inFrame ? "div" : "main";

  return (
    <div style={style} className="flex h-full min-h-0 flex-col bg-[var(--bg)]">
      {!bare && (
        <PageHeader
          title={app}
          // As its own app there's nowhere to go back to.
          onBack={!standalone && fromFiles ? () => navigate(-1) : undefined}
          sections={!phoneBar && !onboarding && inSwitch.length > 1 ? inSwitch.map((t) => ({ value: t.id, label: t.label })) : undefined}
          section={shown ?? ""}
          onSection={setTab}
          end={
            <>
              <SaveState item={item} />
              {spec && <IconButton label="Ask" icon={Sparkles} active={asking} onClick={shell.toggleAsk} />}
            </>
          }
          more={shell.menu}
          action={primary ? { label: primary.label, icon: iconOf(primary.icon), onClick: primary.onClick } : undefined}
        />
      )}

      <FileBanners doc={doc} item={item} filled={module?.filled} />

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
          className="fixed inset-x-0 bottom-0 z-40 flex border-t border-[var(--border)] bg-[var(--bg)] pb-safe"
        >
          {inSwitch.map((t) => {
            const on = t.id === shown;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                aria-current={on ? "page" : undefined}
                className={cn(
                  "flex h-16 flex-1 flex-col items-center justify-center gap-1 text-xs font-medium transition",
                  on ? "text-[var(--text)]" : "text-[var(--text-muted)]",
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
      toast.success("The older things are in a file next to this one.");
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
            {doc.can_archive ? "Put older things away to keep it quick." : "Start a new one soon."}
          </span>
          {doc.can_archive && (
            <Button size="sm" onClick={() => setOpen(true)}>
              Put older things away
            </Button>
          )}
        </div>
      )}
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Put older things away"
        description="Everything before this day moves to a file of its own next to this one. It stays yours, and search and your chats still find it."
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={busy} disabled={!before} onClick={() => void run()}>
              Put away
            </Button>
          </>
        }
      >
        <Field label="Everything before">
          <TextInput type="date" value={before} onChange={(e) => setBefore(e.target.value)} />
        </Field>
      </Dialog>
    </>
  );
}

/** An icon as a component; a drawn one (an app not rebuilt yet) becomes the plus. */
const iconOf = (icon: unknown) => (isValidElement(icon) ? undefined : (icon as ComponentType<{ className?: string }> | undefined));

/** Only what needs knowing: that it saved is not news. (Offline has its own line under the top.) */
function SaveState({ item }: { item: ItemHandle<unknown> }) {
  const said = item.status === "error" ? "Not saved" : item.status === "readonly" ? "View only" : "";
  return (
    <span role="status" className={said ? cn("mr-1 flex items-center gap-1 whitespace-nowrap ui-small", item.status === "error" && "!text-[var(--warning)]") : "sr-only"}>
      {item.status === "error" && <TriangleAlert className="h-3.5 w-3.5" aria-hidden />}
      {said}
    </span>
  );
}
