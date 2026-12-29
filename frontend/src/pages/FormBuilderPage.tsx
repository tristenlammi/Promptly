import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Award,
  Check,
  ChevronRight,
  CloudOff,
  Copy,
  Download,
  Eye,
  LayoutTemplate,
  Loader2,
  Palette,
  Share2,
  Star,
  Trash2,
  Undo2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";

import { useAskPage } from "@/components/ask/context";
import { filesApi, type FileItem } from "@/api/files";
import { formsApi, type FormDefinition, type FormView } from "@/api/forms";
import { officeApi, officeEditorPath, type OfficeEditorInfo } from "@/api/office";
import { FormRenderer } from "@/components/forms/FormRenderer";
import { itemPoints, keySet } from "@/components/forms/builder/AnswerKey";
import { LookPanel } from "@/components/forms/builder/LookPanel";
import { PreviewPane } from "@/components/forms/builder/PreviewPane";
import { QuestionsTab } from "@/components/forms/builder/QuestionsTab";
import { ResponsesTab } from "@/components/forms/responses/ResponsesTab";
import { SendDialog } from "@/components/forms/builder/SendDialog";
import { SettingsTab } from "@/components/forms/builder/SettingsTab";
import { Switch } from "@/components/forms/builder/ui";
import { useDockAside } from "@/components/frame/dockState";
import { useFormDoc, type FormDoc, type SaveStatus } from "@/components/forms/builder/useFormDoc";
import { downloadAuthed, extractError } from "@/components/files/helpers";
import { ShareGrantsModal } from "@/components/files/ShareGrantsModal";
import { TopNav } from "@/components/layout/TopNav";
import { Button } from "@/components/shared/Button";
import { ErrorState } from "@/components/shared/Callout";
import { IconButton } from "@/components/shared/IconButton";
import { MenuButton } from "@/components/shared/Menu";
import { Segmented } from "@/components/shared/Segmented";
import { invalidateFileQueries } from "@/hooks/useFiles";
import { useIsMobile } from "@/hooks/useIsMobile";
import { Sheet } from "@/items/ui/Sheet";
import { toast } from "@/store/toastStore";
import { cn } from "@/utils/cn";

/**
 * The form builder, ``/files/form/:id`` (Forms WP-F1.2). The office
 * editors' header — where it lives, its name, star, Share and "…" (Make a
 * copy, Save as template, Download, Move to trash) — over three tabs,
 * Questions, Responses (WP-F1.4) and Settings, with Preview, the look and
 * the "Taking answers" switch. Everything saves as you go. Someone who can
 * only see the form gets Questions (read-only) and Responses.
 */
export function FormBuilderPage() {
  // Its own bar to add a question is at the bottom of a phone.
  useDockAside(useIsMobile());
  const { fileId = "" } = useParams<{ fileId: string }>();
  const { data: view, error, isLoading } = useQuery({
    queryKey: ["form", fileId],
    queryFn: () => formsApi.get(fileId),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: (count, err) => {
      const status = (err as { response?: { status?: number } })?.response?.status;
      return status !== 404 && count < 3;
    },
  });
  // Where it lives (breadcrumb) and "opened" for Recent.
  const { data: info } = useQuery({
    queryKey: ["office-info", fileId],
    queryFn: () => officeApi.info(fileId),
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });

  if (isLoading) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-[var(--text-muted)]">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Opening the form…
      </div>
    );
  }
  if (error || !view) {
    return (
      <>
        <TopNav title="Not available" />
        <div className="mx-auto w-full max-w-xl px-4 py-10">
          <ErrorState>
            This form isn&apos;t available. It may have been deleted, moved to the Trash, or it&apos;s no longer shared with
            you.{" "}
            <Link to="/forms" className="font-medium underline">
              Back to Forms
            </Link>
          </ErrorState>
        </div>
      </>
    );
  }
  return <Builder key={fileId} fileId={fileId} initial={view} info={info ?? null} />;
}

function Builder({ fileId, initial, info }: { fileId: string; initial: FormView; info: OfficeEditorInfo | null }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const isPhone = useIsMobile();
  const [params, setParams] = useSearchParams();
  const [view, setView] = useState<FormView>(initial);
  const [file, setFile] = useState<FileItem>(initial.file);
  const canEdit = view.access === "edit";
  const doc = useFormDoc(fileId, initial, {
    readOnly: !canEdit,
    onFile: (f) => {
      setFile(f);
      invalidateFileQueries(qc);
    },
    onRemote: (v) => setView((cur) => ({ ...v, form: { ...v.form, definition: cur.form.definition } })),
  });
  const tabs: Tab[] = canEdit ? ["questions", "responses", "settings"] : ["questions", "responses"];
  const asked = params.get("tab");
  const tab: Tab = tabs.includes(asked as Tab) ? (asked as Tab) : "questions";
  const setTab = (t: Tab) => {
    const next = new URLSearchParams(params);
    if (t !== "questions") next.set("tab", t);
    else next.delete("tab");
    setParams(next, { replace: true });
  };
  const [answerCount, setAnswerCount] = useState(initial.form.response_count);
  const [previewOpen, setPreviewOpen] = useState(() => !isPhone && window.innerWidth >= 1280);
  const [lookOpen, setLookOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [sendOpen, setSendOpen] = useState(false);

  useEffect(() => {
    document.title = `${doc.def.title || "Untitled form"}, Forms`;
  }, [doc.def.title]);
  useAskPage({
    app: "forms",
    open: { name: doc.def.title || "Untitled form", ref: { kind: "form", id: file.id } },
    ideas: answerCount ? ["What do the answers say?", "Did anyone write something unusual?"] : ["Is anything missing in these questions?"],
  });

  const setAccepting = async (on: boolean) => {
    const before = view;
    setView({ ...view, form: { ...view.form, settings: { ...view.form.settings, accepting: on } } });
    try {
      setView(await formsApi.updateSettings(fileId, { accepting: on }));
      qc.invalidateQueries({ queryKey: ["forms-home"] });
    } catch (e) {
      setView(before);
      toast.error(extractError(e));
    }
  };

  const viewForPanels: FormView = { ...view, form: { ...view.form, definition: doc.def } };
  const accepting = view.form.settings.accepting;
  const closedBy =
    accepting && view.form.settings.close_at && new Date(view.form.settings.close_at).getTime() <= Date.now()
      ? "Closed: past its closing time"
      : accepting && view.form.settings.max_responses !== null && view.form.response_count >= view.form.settings.max_responses
        ? "Closed: it has all its answers"
        : null;

  const preview = previewOpen && (
    <PreviewPane
      definition={doc.def}
      assetUrls={doc.assetUrls}
      settings={view.form.settings}
      variant={isPhone ? "full" : "side"}
      onClose={() => setPreviewOpen(false)}
    />
  );

  return (
    <>
      <TopNav
        title={<BuilderTitle info={info} file={file} doc={doc} canEdit={canEdit} />}
        actions={
          <BuilderActions
            fileId={fileId}
            file={file}
            isOwner={view.is_owner}
            canEdit={canEdit}
            doc={doc}
            isPhone={isPhone}
            previewOpen={previewOpen}
            onPreview={() => setPreviewOpen((o) => !o)}
            onLook={() => setLookOpen(true)}
            onShare={() => setShareOpen(true)}
            onSend={() => setSendOpen(true)}
            onFile={(f) => {
              setFile(f);
              invalidateFileQueries(qc);
            }}
            onTrashed={() => navigate("/forms")}
            navigateTo={(p) => navigate(p)}
          />
        }
      />
      <div className="flex shrink-0 items-center gap-2 px-3 pb-2 sm:px-4">
        <Segmented<Tab>
          tabs
          label="Form"
          value={tab}
          onChange={setTab}
          options={tabs.map((t) => ({
            value: t,
            label: t === "questions" ? "Questions" : t === "settings" ? "Settings" : "Responses",
            count: t === "responses" ? answerCount || null : null,
          }))}
        />
        {!canEdit && (
          <p className="hidden py-2.5 text-xs text-[var(--text-muted)] md:block">
            You can see this form and its answers. Ask its owner if you need to change it, or make a copy.
          </p>
        )}
        <span className="flex-1" />
        {view.form.settings.quiz && <QuizBadge def={doc.def} />}
        {canEdit && (
          <div className="flex items-center gap-2 py-1">
            {closedBy && <span className="hidden text-xs text-[var(--warning-ink)] sm:inline">{closedBy}</span>}
            <Switch checked={accepting} onChange={(v) => void setAccepting(v)} label={accepting ? "Taking answers" : "Closed"} className="items-center" />
          </div>
        )}
      </div>
      <SaveBanner status={doc.status} onRetry={() => void doc.saveNow()} />
      {tab === "responses" ? (
        <div id="form-panel-responses" role="tabpanel" aria-label="Responses" className="flex min-h-0 flex-1 flex-col">
          <ResponsesTab
            fileId={fileId}
            canEdit={canEdit}
            onSend={() => setSendOpen(true)}
            onCount={setAnswerCount}
            formTitle={doc.def.title}
            openAnswer={Number(params.get("answer")) || null}
            openFile={params.get("file")}
          />
        </div>
      ) : tab === "questions" ? (
        <div id="form-panel-questions" role="tabpanel" aria-label="Questions" className="flex min-h-0 flex-1 flex-col">
          {canEdit ? (
            <QuestionsTab
              doc={doc}
              fileId={fileId}
              readOnly={!canEdit}
              onOpenLook={() => setLookOpen(true)}
              aside={!isPhone ? preview : undefined}
              quiz={!!view.form.settings.quiz}
            />
          ) : (
            <div className="promptly-scroll min-h-0 flex-1 overflow-y-auto">
              <FormRenderer
                definition={doc.def}
                assetUrls={doc.assetUrls}
                mode="preview"
                showRemaining={view.form.settings.show_remaining}
                notice="This is a preview: answers aren't saved"
                onSubmit={() => {
                  toast.info("This is a preview, so nothing was sent.");
                }}
              />
            </div>
          )}
        </div>
      ) : (
        <div id="form-panel-settings" role="tabpanel" aria-label="Settings" className="flex min-h-0 flex-1 flex-col">
          <SettingsTab view={viewForPanels} onView={(v) => setView({ ...v, form: { ...v.form, definition: doc.def } })} doc={doc} fileId={fileId} />
        </div>
      )}
      {isPhone && preview}
      <Sheet open={lookOpen} onClose={() => setLookOpen(false)} title="Look" size="lg">
        <LookPanel doc={doc} fileId={fileId} />
      </Sheet>
      {canEdit && (
        <SendDialog
          open={sendOpen}
          onClose={() => setSendOpen(false)}
          fileId={fileId}
          view={viewForPanels}
          onView={(v) => setView({ ...v, form: { ...v.form, definition: doc.def } })}
          isOwner={view.is_owner}
          onAccepting={setAccepting}
          onOpenSettings={() => {
            setSendOpen(false);
            setTab("settings");
          }}
          onShare={() => {
            setSendOpen(false);
            setShareOpen(true);
          }}
        />
      )}
      {view.is_owner && (
        <ShareGrantsModal
          open={shareOpen}
          resource={{
            type: "file",
            id: file.id,
            name: doc.def.title || "Untitled form",
            supports_edit: true,
            roles: ["view", "edit"],
            links: false,
          }}
          onClose={() => setShareOpen(false)}
          onChanged={() => undefined}
        />
      )}
    </>
  );
}

type Tab = "questions" | "responses" | "settings";

/** "Quiz · 10 points" beside the tabs. */
function QuizBadge({ def }: { def: FormDefinition }) {
  const total = def.items.filter((i) => !i.deleted && keySet(i)).reduce((n, i) => n + itemPoints(i), 0);
  return (
    <span className="hidden shrink-0 items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--text)_7%,transparent)] px-2.5 py-1 text-xs font-medium text-[var(--text)] sm:inline-flex" data-testid="quiz-badge">
      <Award className="h-3.5 w-3.5" aria-hidden="true" /> Quiz, {total} {total === 1 ? "point" : "points"}
    </span>
  );
}

function statusWords(s: SaveStatus): { text: string; tone: "ok" | "busy" | "bad" } {
  switch (s.kind) {
    case "saved":
      return { text: "Saved", tone: "ok" };
    case "saving":
    case "pending":
      return { text: "Saving…", tone: "busy" };
    case "offline":
      return { text: "Not saved: you're offline", tone: "bad" };
    case "invalid":
      return { text: "Not saved", tone: "bad" };
    case "error":
      return { text: "Not saved", tone: "bad" };
    case "gone":
      return { text: "Not saved", tone: "bad" };
  }
}

function SaveBanner({ status, onRetry }: { status: SaveStatus; onRetry: () => void }) {
  if (status.kind !== "offline" && status.kind !== "error" && status.kind !== "gone") return null;
  return (
    <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-sm text-[var(--text)]">
      {status.kind === "offline" ? <CloudOff className="h-4 w-4 shrink-0" /> : <AlertTriangle className="h-4 w-4 shrink-0" />}
      <span className="min-w-0 flex-1">
        {status.kind === "offline"
          ? "Not saved: you're offline. Your changes are kept on this device and save when you're back."
          : status.kind === "gone"
            ? "This form was moved to the Trash or is no longer shared with you, so changes can't be saved."
            : `Not saved: ${status.message} Your changes are kept on this device.`}
      </span>
      {status.kind !== "gone" ? (
        <button type="button" onClick={onRetry} className="shrink-0 rounded-md px-2 py-1 font-medium text-[var(--text)] hover:bg-[var(--hover)]">
          Try again
        </button>
      ) : (
        <Link to="/forms" className="shrink-0 rounded-md px-2 py-1 font-medium text-[var(--text)] hover:bg-[var(--hover)]">
          Back to Forms
        </Link>
      )}
    </div>
  );
}

function BuilderTitle({ info, file, doc, canEdit }: { info: OfficeEditorInfo | null; file: FileItem; doc: FormDoc; canEdit: boolean }) {
  const crumb = "truncate text-[var(--text-muted)] hover:text-[var(--text)] hover:underline";
  const words = statusWords(doc.status);
  const isOwner = info?.is_owner ?? true;
  return (
    <span className="flex min-w-0 items-center gap-1 text-sm">
      <Link to="/forms" className={cn(crumb, "hidden sm:inline")}>
        Forms
      </Link>
      {/* The folder it's in (not the Forms folder: "Forms" already leads home). */}
      {isOwner && info?.path?.length && !(info.path.length === 1 && info.path[0].name === "Forms") ? (
        <span className="hidden min-w-0 items-center gap-1 md:flex">
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          <Link to={`/files/folder/${info.path[info.path.length - 1].id}`} className={cn(crumb, "max-w-[10rem]")}>
            {info.path[info.path.length - 1].name}
          </Link>
        </span>
      ) : !isOwner ? (
        <span className="hidden min-w-0 items-center gap-1 md:flex">
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          <Link to="/files/shared" className={crumb}>
            Shared with me
          </Link>
        </span>
      ) : null}
      <ChevronRight className="hidden h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] sm:block" />
      {canEdit ? (
        <input
          aria-label="Form name"
          value={doc.def.title}
          maxLength={300}
          onChange={(e) => doc.update((d) => ({ ...d, title: e.target.value }), { coalesce: "form:title" })}
          onBlur={() => {
            if (!doc.def.title.trim()) doc.update((d) => ({ ...d, title: "Untitled form" }));
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === "Escape") (e.target as HTMLInputElement).blur();
          }}
          className="min-w-0 max-w-[16rem] flex-1 truncate rounded bg-transparent px-1 py-0.5 font-semibold text-[var(--text)] outline-none hover:bg-[var(--hover)] focus:bg-[var(--hover)] focus:ring-1 focus:ring-[var(--ring)]"
        />
      ) : (
        <span className="truncate font-semibold text-[var(--text)]">{file.filename.replace(/\.form$/i, "")}</span>
      )}
      {canEdit && (
        <span
          className={cn(
            "ml-1 inline-flex shrink-0 items-center gap-1 text-xs",
            words.tone === "bad" ? "text-[var(--warning-ink)]" : "text-[var(--text-muted)]"
          )}
          role="status"
          aria-live="polite"
          data-save-status={doc.status.kind}
          title={doc.status.kind === "invalid" ? doc.status.message : undefined}
        >
          {words.tone === "ok" ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : words.tone === "busy" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />}
          <span className={cn(words.tone !== "bad" && "hidden sm:inline")}>{words.text}</span>
        </span>
      )}
    </span>
  );
}

function BuilderActions({
  fileId,
  file,
  isOwner,
  canEdit,
  doc,
  isPhone,
  previewOpen,
  onPreview,
  onLook,
  onShare,
  onSend,
  onFile,
  onTrashed,
  navigateTo,
}: {
  fileId: string;
  file: FileItem;
  isOwner: boolean;
  canEdit: boolean;
  doc: FormDoc;
  isPhone: boolean;
  previewOpen: boolean;
  onPreview: () => void;
  onLook: () => void;
  onShare: () => void;
  onSend: () => void;
  onFile: (f: FileItem) => void;
  onTrashed: () => void;
  navigateTo: (path: string) => void;
}) {
  const starred = !!file.starred_at;
  const toggleStar = async () => {
    try {
      onFile(starred ? await filesApi.unstarFile(file.id) : await filesApi.starFile(file.id));
    } catch (e) {
      toast.error(extractError(e));
    }
  };
  const makeCopy = async () => {
    try {
      await doc.saveNow();
      const { file: copy } = await filesApi.copyFileToMine(file.id);
      toast.success(`Made “${copy.filename.replace(/\.form$/i, "")}”`);
      const path = officeEditorPath(copy);
      if (path) navigateTo(path);
    } catch (e) {
      toast.error(extractError(e));
    }
  };
  const saveAsTemplate = async () => {
    try {
      await doc.saveNow();
      await officeApi.saveAsTemplate(file.id);
      toast.success("Saved to your Templates");
    } catch (e) {
      toast.error(extractError(e));
    }
  };
  const trash = async () => {
    try {
      await doc.saveNow();
      await filesApi.trashFile(fileId);
      toast.info("Form moved to the Trash. It stopped taking answers.", {
        action: {
          label: "Undo",
          onClick: () =>
            void filesApi
              .restoreFile(fileId)
              .then(() => {
                toast.success("Form restored. It's closed: switch on “Taking answers” to open it again.");
                navigateTo(`/files/form/${fileId}`);
              })
              .catch((e) => toast.error(extractError(e))),
        },
      });
      onTrashed();
    } catch (e) {
      toast.error(extractError(e));
    }
  };
  const download = () => void doc.saveNow().then(() => downloadAuthed(file)).catch((e) => toast.error(extractError(e)));

  return (
    <div className="flex shrink-0 items-center gap-0.5">
      {canEdit && !isPhone && <IconButton label="Undo" icon={Undo2} disabled={!doc.canUndo} onClick={doc.undo} shortcut="Ctrl+Z" />}
      {canEdit && !isPhone && <IconButton label="Look" icon={Palette} onClick={onLook} />}
      <IconButton label="Preview" icon={Eye} active={previewOpen && !isPhone} onClick={onPreview} />
      <MenuButton
        label="More"
        items={[
          isPhone && canEdit && { label: "Undo", icon: Undo2, disabled: !doc.canUndo, onSelect: doc.undo },
          isPhone && canEdit && { label: "Look", icon: Palette, onSelect: onLook },
          isOwner && { label: "Share", icon: Share2, onSelect: onShare },
          isOwner && { label: starred ? "Remove star" : "Star", icon: Star, onSelect: () => void toggleStar() },
          { label: "Make a copy", icon: Copy, onSelect: () => void makeCopy() },
          canEdit && { label: "Save as template", icon: LayoutTemplate, onSelect: () => void saveAsTemplate() },
          { label: "Download (.zip)", icon: Download, onSelect: download },
          isOwner && { type: "divider" },
          isOwner && { label: "Move to Trash", icon: Trash2, danger: true, onSelect: () => void trash() },
        ]}
      />
      {canEdit && (
        <Button variant="primary" onClick={onSend} className="ml-1">
          Send
        </Button>
      )}
    </div>
  );
}
