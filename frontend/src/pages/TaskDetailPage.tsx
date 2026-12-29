import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  Check,
  Copy,
  FileDown,
  Loader2,
  Pencil,
  Play,
  Workflow,
} from "lucide-react";

import { IconButton } from "@/components/shared/IconButton";
import { MenuButton } from "@/components/shared/Menu";
import { PageHeader } from "@/components/shared/PageHeader";
import { lazyWithRetry } from "@/utils/lazyWithRetry";
import { useIsMobile } from "@/hooks/useIsMobile";

import {
  usePromoteTask,
  useRunTask,
  useTask,
  useTaskRun,
  useTaskRuns,
} from "@/hooks/useTasks";
import { tasksApi } from "@/api/tasks";
import { TaskFormModal } from "@/components/tasks/TaskFormModal";
import { TaskRunDocument } from "@/components/tasks/TaskRunDocument";
import { RunStatusChip } from "@/components/tasks/RunStatusChip";
import { RunModal } from "@/components/tasks/RunModal";
import { Button } from "@/components/shared/Button";
import { cn } from "@/utils/cn";
import { confirm as confirmDialog } from "@/components/shared/ConfirmDialog";
import { SkeletonRows } from "@/components/shared/Skeleton";

// React Flow is a heavy chunk — only load it when the Flow view is opened.
const TaskFlowEditor = lazyWithRetry(
  () =>
    import("@/components/tasks/TaskFlowEditor").then((m) => ({
      default: m.TaskFlowEditor,
    })),
  "TaskFlowEditor"
);

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function TaskDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const [searchParams] = useSearchParams();
  const { data: task } = useTask(id);
  const runTask = useRunTask();
  const promote = usePromoteTask(id ?? "");
  const [editOpen, setEditOpen] = useState(false);
  const [showFlow, setShowFlow] = useState(false);
  const [flowDirty, setFlowDirty] = useState(false);
  const flowOpened = useRef(false);
  if (showFlow) flowOpened.current = true;
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);

  // Advanced automations open straight into the flow editor (once, on load);
  // a ?flow=1 param (set right after an advanced create) does the same.
  const flowInit = useRef(false);
  useEffect(() => {
    if (flowInit.current || !task) return;
    flowInit.current = true;
    // Not on a phone: the canvas needs a bigger screen, and opening on it
    // hid the runs — the one thing a phone can use (R-154).
    if (!isMobile && (task.is_advanced || searchParams.get("flow") === "1")) setShowFlow(true);
  }, [task, searchParams, isMobile]);

  // Workspace-homed automations live in their workspace — bounce there
  // with the automation pre-selected (its synthesised tree node id is the
  // task id) if someone lands on the standalone page.
  // On a phone, stay here: the workspace shows automations as "best on
  // desktop", so a failure push led nowhere — this page's runs, report,
  // pause and Run now work on a phone (R-154).
  useEffect(() => {
    if (task?.workspace_id && !isMobile) {
      navigate(`/workspaces/${task.workspace_id}?item=${task.id}`, {
        replace: true,
      });
    }
  }, [task?.workspace_id, task?.id, navigate, isMobile]);

  const isAdvanced = task?.is_advanced ?? false;
  const onConvertToFlow = async () => {
    await promote.mutateAsync();
    setShowFlow(true);
  };
  // In the flow view, clicking a run opens a steps drawer (per-node outputs)
  // beside the canvas; the drawer can jump to the full classic report.
  const [flowRunOpen, setFlowRunOpen] = useState(false);
  const openRunSteps = (runId: string) => {
    setSelectedRunId(runId);
    setFlowRunOpen(true);
  };

  const { data: runs } = useTaskRuns(id, true);
  const runsPolling = useMemo(
    () => (runs ?? []).some((r) => r.status === "pending" || r.status === "running"),
    [runs]
  );
  // ``useTaskRuns`` already polls; we keep the call above stable and rely
  // on the 4s interval. Select the newest run by default.
  useEffect(() => {
    if (!selectedRunId && runs && runs.length > 0) {
      setSelectedRunId(runs[0].id);
    }
  }, [runs, selectedRunId]);

  const selectedSummary = (runs ?? []).find((r) => r.id === selectedRunId);
  const selectedPolling =
    selectedSummary?.status === "pending" ||
    selectedSummary?.status === "running";
  const { data: run } = useTaskRun(id, selectedRunId ?? undefined, selectedPolling);

  const onRunNow = async () => {
    if (flowDirty) {
      const ok = await confirmDialog({
        title: "Run the saved version?",
        message:
          "The flow has changes you haven't saved. Save first to include them.",
        confirmLabel: "Run saved version",
      });
      if (!ok) return;
    }
    if (!id) return;
    const created = await runTask.mutateAsync(id);
    setSelectedRunId(created.id);
  };

  const [copied, setCopied] = useState(false);
  const [actionBusy, setActionBusy] = useState<"pdf" | "chat" | null>(null);

  const downloadBlob = (blob: Blob, name: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  };

  const safeName = (task?.title ?? "report").replace(/[^a-z0-9 \-_]/gi, "_");

  const onCopy = async () => {
    if (!run?.output_markdown) return;
    await navigator.clipboard.writeText(run.output_markdown);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const onDownloadMd = () => {
    if (!run?.output_markdown) return;
    downloadBlob(
      new Blob([run.output_markdown], { type: "text/markdown" }),
      `${safeName}.md`
    );
  };

  const onDownloadPdf = async () => {
    if (!id || !run) return;
    setActionBusy("pdf");
    try {
      const blob = await tasksApi.downloadPdf(id, run.id);
      downloadBlob(blob, `${safeName}.pdf`);
    } finally {
      setActionBusy(null);
    }
  };

  const onFollowUp = async () => {
    if (!id || !run) return;
    setActionBusy("chat");
    try {
      const { conversation_id } = await tasksApi.toChat(id, run.id);
      navigate(`/chat/${conversation_id}`);
    } finally {
      setActionBusy(null);
    }
  };

  const when = task ? `${task.schedule_label}${!task.enabled ? ", paused" : ""}` : undefined;

  return (
    <>
      <PageHeader<"runs" | "flow">
        title={task?.title ?? "AI task"}
        onBack={() => navigate("/tasks")}
        backLabel="Back to AI tasks"
        aside={when}
        sections={isAdvanced ? [{ value: "runs", label: "Runs" }, { value: "flow", label: "Flow" }] : undefined}
        section={showFlow ? "flow" : "runs"}
        onSection={(v) => setShowFlow(v === "flow")}
        more={[
          // A flow's steps and trigger live in the flow editor; the form
          // would only rewrite columns the flow ignores.
          { label: "Edit", icon: Pencil, onSelect: () => (isAdvanced ? setShowFlow(true) : setEditOpen(true)) },
          !isAdvanced && { label: "Make it a flow of steps", icon: Workflow, disabled: promote.isPending, onSelect: () => void onConvertToFlow() },
        ]}
        action={{ label: "Run now", icon: Play, busy: runTask.isPending, onClick: () => void onRunNow(), stays: true }}
      />
      {when && <p className="px-4 pb-1 text-sm text-[var(--text-muted)] md:hidden">{when}</p>}

      {/* Stays mounted once opened — switching to Runs used to unmount the
          editor and throw away unsaved changes (R-149). */}
      {flowOpened.current && id && (
        <div className={cn("flex min-h-0 flex-1", !showFlow && "hidden")}>
          {/* Runs rail (left) — n8n-style history; click a run to read its
              report. Per-node run outputs come with the durable runner. */}
          {(runs ?? []).length > 0 && (
            <aside className="hidden w-52 shrink-0 flex-col overflow-y-auto border-r border-[var(--border)] bg-[var(--bg)] md:flex">
              <div className="px-3 py-2 text-xs font-semibold text-[var(--text-muted)]">
                Runs
              </div>
              {(runs ?? []).map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => openRunSteps(r.id)}
                  className={cn(
                    "flex items-center gap-2 px-3 py-2 text-left text-xs transition hover:bg-[var(--hover)]",
                    flowRunOpen && r.id === selectedRunId && "bg-[var(--hover)]"
                  )}
                  title="Inspect this run's per-node outputs"
                >
                  <RunStatusChip status={r.status} />
                  <span className="truncate text-[var(--text-muted)]">
                    {r.title || fmtDate(r.created_at)}
                  </span>
                </button>
              ))}
            </aside>
          )}
          <div className="min-w-0 flex-1">
            <Suspense
              fallback={
                <div className="flex h-full items-center justify-center text-sm text-[var(--text-muted)]">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Loading flow…
                </div>
              }
            >
              {isMobile ? (
                // The node graph needs a pointer and room to pan; on a
                // phone it's unusable rather than merely cramped. The
                // rest of this page — runs, reports, pause/resume —
                // works fine, so only the canvas is withheld.
                <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
                  <p className="text-sm font-medium text-[var(--text)]">
                    The flow editor needs a bigger screen
                  </p>
                  <p className="max-w-xs text-xs text-[var(--text-muted)]">
                    Open this on a computer to change its steps.
                    What it wrote can be read here.
                  </p>
                </div>
              ) : (
                <TaskFlowEditor
                  taskId={id}
                  onDirtyChange={setFlowDirty}
                  activeRun={flowRunOpen ? run ?? null : null}
                />
              )}
            </Suspense>
          </div>
          <RunModal
            run={run}
            open={flowRunOpen}
            onClose={() => setFlowRunOpen(false)}
            onOpenRuns={() => {
              setFlowRunOpen(false);
              setShowFlow(false);
            }}
          />
        </div>
      )}

      <div
        className={cn(
          "mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col gap-3 px-4 py-4 md:flex-row md:gap-4",
          showFlow && "hidden"
        )}
      >
        {/* Mobile run selector — a horizontal strip so the report gets
            the full width instead of a cramped 224px side rail. */}
        {(runs ?? []).length > 0 && (
          <div className="shrink-0 md:hidden">
            <div className="promptly-scroll flex gap-1.5 overflow-x-auto pb-1">
              {(runs ?? []).map((r) => (
                <button
                  key={r.id}
                  onClick={() => setSelectedRunId(r.id)}
                  className="ui-chip ui-reach"
                  data-on={r.id === selectedRunId || undefined}
                >
                  <RunStatusChip status={r.status} />
                  <span>{fmtDate(r.created_at)}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Run history rail — desktop only; mobile uses the strip above. */}
        <aside className="promptly-scroll hidden w-56 shrink-0 ui-card overflow-y-auto !p-2 md:block">
          <div className="px-2 py-1 text-xs font-semibold text-[var(--text-muted)]">
            Runs {runsPolling && "(live)"}
          </div>
          {(runs ?? []).length === 0 ? (
            <p className="px-2 py-3 text-xs text-[var(--text-muted)]">
              It hasn't run yet. Run now to try it.
            </p>
          ) : (
            <ul className="mt-1 space-y-0.5">
              {(runs ?? []).map((r) => (
                <li key={r.id}>
                  <button
                    onClick={() => setSelectedRunId(r.id)}
                    className={cn(
                      "flex w-full flex-col items-start gap-1 rounded-md px-2 py-2 text-left text-sm transition",
                      r.id === selectedRunId
                        ? "bg-[var(--active)]"
                        : "hover:bg-[var(--hover)]"
                    )}
                  >
                    <span className="line-clamp-2 font-medium text-[var(--text)]">
                      {r.title ||
                        (r.status === "failed"
                          ? "Run failed"
                          : r.status === "success"
                            ? "Untitled report"
                            : "In progress…")}
                    </span>
                    <span className="flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
                      <RunStatusChip status={r.status} />
                      <span>{fmtDate(r.created_at)}</span>
                      {r.trigger === "manual" && (
                        <span className="text-xs">manual</span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>

        {/* Report viewer */}
        <section className="promptly-scroll min-w-0 flex-1 overflow-y-auto ui-card p-4 md:p-6">
          {!selectedRunId ? (
            <div className="flex h-full items-center justify-center text-sm text-[var(--text-muted)]">
              Choose a run to read what it wrote.
            </div>
          ) : run ? (
            <>
              <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2">
                <div className="flex items-center gap-3 text-xs text-[var(--text-muted)]">
                  <RunStatusChip status={run.status} />
                  {run.finished_at && <span>{fmtDate(run.finished_at)}</span>}
                  {run.cost_usd != null && run.cost_usd > 0 && (
                    <span>${run.cost_usd.toFixed(4)}</span>
                  )}
                  {run.completion_tokens != null && (
                    <span>{run.completion_tokens} tok</span>
                  )}
                </div>
                {(run.status === "success" || run.status === "warning") && run.output_markdown && (
                  <div className="ml-auto flex items-center gap-1">
                    <Button size="sm" loading={actionBusy === "chat"} onClick={() => void onFollowUp()}>
                      Talk about it
                    </Button>
                    <IconButton label={copied ? "Copied" : "Copy"} icon={copied ? Check : Copy} onClick={() => void onCopy()} />
                    <MenuButton
                      label="Download"
                      items={[
                        { label: "As a PDF", disabled: actionBusy === "pdf", onSelect: () => void onDownloadPdf() },
                        { label: "As text (Markdown)", onSelect: onDownloadMd },
                      ]}
                    >
                      <FileDown className="h-5 w-5" aria-hidden />
                      <span className="sr-only">Download</span>
                    </MenuButton>
                  </div>
                )}
              </div>
              <TaskRunDocument run={run} />
            </>
          ) : (
            <SkeletonRows count={3} label="Loading" />
          )}
        </section>
      </div>

      {task && (
        <TaskFormModal
          open={editOpen}
          onClose={() => setEditOpen(false)}
          task={task}
        />
      )}
    </>
  );
}
